"""#17 陶仙居扫码点单智能体：实时读库推荐、防篡改整数分计价、售罄拦截、后厨出单格式化。"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from typing import Any


def list_menu(conn: sqlite3.Connection, include_sold_out: bool = True) -> list[dict[str, Any]]:
    sql = "SELECT * FROM menu_items"
    if not include_sold_out:
        sql += " WHERE sold_out = 0"
    sql += " ORDER BY id ASC"
    rows = conn.execute(sql).fetchall()
    result = []
    for r in rows:
        result.append({
            "id": r["id"],
            "code": r["code"],
            "title": r["title"],
            "subtitle": r["subtitle"],
            "category": r["category"],
            "spec": r["spec"],
            "price_cents": r["price_cents"],
            "price_yuan": round(r["price_cents"] / 100.0, 2),
            "spicy": r["spicy"],
            "tags": json.loads(r["tags_json"] or "[]"),
            "sold_out": bool(r["sold_out"]),
            "updated_at": r["updated_at"],
        })
    return result


def recommend_menu(conn: sqlite3.Connection, query: str) -> dict[str, Any]:
    """
    根据顾客自然语言提问（不吃辣/老人/素食/加量/几个人/推荐配汤）实时检索在售菜单并给朴实推荐。
    严禁极限词与功效类说法。
    """
    q = (query or "").strip()
    available = list_menu(conn, include_sold_out=False)
    sold_out_items = [m for m in list_menu(conn, include_sold_out=True) if m["sold_out"]]

    wants_mild = any(k in q for k in ("不辣", "清淡", "老人", "小孩", "孩子", "淡一点"))
    wants_veg = any(k in q for k in ("素", "不吃肉", "纯素"))
    wants_big = any(k in q for k in ("大碗", "加量", "饿", "多鱼籽", "双倍"))
    wants_drink = any(k in q for k in ("汤", "喝", "米酒", "饮"))
    two_people = any(k in q for k in ("两人", "两个人", "2人", "双人"))

    scored: list[tuple[int, dict[str, Any]]] = []
    for item in available:
        score = 10
        tags = set(item["tags"])
        if wants_veg:
            score += 30 if "素食" in tags else -15
        if wants_mild:
            score += 25 if item["spicy"] == 0 else -10
            if "老人友好" in tags:
                score += 15
        if wants_big and ("加量" in tags or "双倍" in item["title"]):
            score += 25
        if wants_drink and item["category"] == "汤饮配餐":
            score += 25
        if not any([wants_veg, wants_mild, wants_big, wants_drink]) and "招牌" in tags:
            score += 20
        scored.append((score, item))

    scored.sort(key=lambda x: x[0], reverse=True)
    picks = [x[1] for x in scored[: (3 if two_people else 2)]]

    # 若未包含配菜/热饮，补充一个温和配餐建议
    if not any(p["category"] == "汤饮配餐" for p in picks):
        drinks = [m for m in available if m["category"] == "汤饮配餐"]
        if drinks:
            picks.append(drinks[0])

    reason_parts = []
    if wants_veg:
        reason_parts.append("为您优先挑了不含肉类的素食面和小菜")
    elif wants_mild:
        reason_parts.append("按不辣清淡口味筛选，面条口感顺滑，老人小孩都好入口")
    elif wants_big:
        reason_parts.append("优先推荐加量鱼籽炸酱面，分量更足")
    elif two_people:
        reason_parts.append("按两位堂食用餐搭配了两款人气主食和热饮")
    else:
        reason_parts.append("为您推荐店里常点的现炒鱼籽炸酱面和清爽配餐")

    if sold_out_items:
        sold_names = "、".join(s["title"] for s in sold_out_items)
        reason_parts.append(f"（提示：{sold_names} 今日已售罄，已自动避开）")

    total_cents = sum(p["price_cents"] for p in picks)
    return {
        "query": q,
        "reply": "；".join(reason_parts) + "。点击下方菜品即可一键加入点菜单。",
        "recommended": picks,
        "suggested_bundle_yuan": round(total_cents / 100.0, 2),
    }


def create_order(
    conn: sqlite3.Connection,
    lines_input: list[dict[str, Any]],
    table_no: str = "堂食A01",
    dining_mode: str = "dine_in",
    taste_note: str = "",
    member_code: str | None = None,
    coupon_id: int | None = None,
) -> dict[str, Any]:
    """
    创建顾客订单：
    1. 严格查 SQLite 当前 price_cents 与 sold_out 状态（绝不信任前端金额）
    2. 若菜品已售罄抛出 ValueError('SOLD_OUT:...')
    3. 若带有效会员优惠券则原子核销并抵扣，下单完成后自动计会员积分
    """
    if not lines_input:
        raise ValueError("EMPTY_ORDER:点菜单不能为空")

    resolved_lines: list[dict[str, Any]] = []
    subtotal_cents = 0

    for entry in lines_input:
        qty = int(entry.get("qty", 1))
        if qty <= 0:
            raise ValueError("INVALID_QTY:菜品数量必须大于 0")
        item_id = entry.get("item_id")
        code = entry.get("code")
        if item_id is not None:
            row = conn.execute("SELECT * FROM menu_items WHERE id = ?", (int(item_id),)).fetchone()
        elif code:
            row = conn.execute("SELECT * FROM menu_items WHERE code = ?", (str(code),)).fetchone()
        else:
            raise ValueError("INVALID_ITEM:缺少菜品编号")

        if row is None:
            raise ValueError(f"NOT_FOUND:菜品不存在 ({item_id or code})")
        if int(row["sold_out"]) == 1:
            raise ValueError(f"SOLD_OUT:菜品「{row['title']}」已售罄，请更换其他菜品")

        line_cents = int(row["price_cents"]) * qty
        subtotal_cents += line_cents
        resolved_lines.append({
            "item_id": row["id"],
            "code": row["code"],
            "title": row["title"],
            "qty": qty,
            "price_cents": int(row["price_cents"]),
            "line_cents": line_cents,
        })

    discount_cents = 0
    applied_coupon_id = None
    now_iso = datetime.now().isoformat(timespec="seconds")

    # 校验并预扣优惠券
    if coupon_id is not None:
        c_row = conn.execute("SELECT * FROM coupons WHERE id = ?", (int(coupon_id),)).fetchone()
        if c_row is None:
            raise ValueError("COUPON_NOT_FOUND:优惠券不存在")
        if c_row["status"] != "active":
            raise ValueError("COUPON_USED:该优惠券已核销或失效，不可重复使用")
        if member_code and c_row["member_code"] != member_code:
            raise ValueError("COUPON_OWNER_MISMATCH:优惠券不属于当前会员")
        if subtotal_cents < int(c_row["min_spend_cents"]):
            raise ValueError(
                f"COUPON_MIN_SPEND:未达满减门槛（需满 {c_row['min_spend_cents']/100:.2f} 元）"
            )
        discount_cents = min(int(c_row["discount_cents"]), subtotal_cents)
        applied_coupon_id = int(c_row["id"])
        member_code = member_code or c_row["member_code"]

    total_cents = max(0, subtotal_cents - discount_cents)
    seq = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS n FROM orders").fetchone()["n"]
    order_no = f"TXJ{datetime.now().strftime('%Y%m%d')}{seq:04d}"

    cur = conn.execute(
        """
        INSERT INTO orders (order_no, table_no, dining_mode, member_code, lines_json, subtotal_cents, discount_cents, total_cents, coupon_id, taste_note, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
        """,
        (
            order_no,
            table_no,
            dining_mode,
            member_code,
            json.dumps(resolved_lines, ensure_ascii=False),
            subtotal_cents,
            discount_cents,
            total_cents,
            applied_coupon_id,
            taste_note,
            now_iso,
        ),
    )
    order_id = cur.lastrowid

    # 原子核销优惠券
    if applied_coupon_id is not None:
        conn.execute(
            "UPDATE coupons SET status = 'used', used_order_no = ?, used_at = ? WHERE id = ? AND status = 'active'",
            (order_no, now_iso, applied_coupon_id),
        )

    # 会员消费积分（每实付 1 元积 1 分）
    earned_points = 0
    if member_code:
        m_row = conn.execute("SELECT * FROM members WHERE member_code = ?", (member_code,)).fetchone()
        if m_row is not None:
            earned_points = total_cents // 100
            if earned_points > 0:
                conn.execute(
                    "UPDATE members SET points = points + ?, updated_at = ? WHERE member_code = ?",
                    (earned_points, now_iso, member_code),
                )
                conn.execute(
                    "INSERT INTO point_logs (member_code, delta, reason, created_at) VALUES (?, ?, ?, ?)",
                    (member_code, earned_points, f"订单 {order_no} 消费积分", now_iso),
                )

    conn.commit()
    return {
        "id": order_id,
        "order_no": order_no,
        "table_no": table_no,
        "dining_mode": dining_mode,
        "member_code": member_code,
        "lines": resolved_lines,
        "subtotal_cents": subtotal_cents,
        "discount_cents": discount_cents,
        "total_cents": total_cents,
        "total_yuan": round(total_cents / 100.0, 2),
        "coupon_id": applied_coupon_id,
        "earned_points": earned_points,
        "taste_note": taste_note,
        "status": "pending",
        "created_at": now_iso,
        "kitchen_ticket": format_kitchen_ticket(order_no, table_no, dining_mode, resolved_lines, taste_note, total_cents, now_iso),
    }


def format_kitchen_ticket(
    order_no: str,
    table_no: str,
    dining_mode: str,
    lines: list[dict[str, Any]],
    taste_note: str,
    total_cents: int,
    created_at: str,
) -> str:
    table_label = table_no.removeprefix("堂食").strip(" ·")
    mode_label = "打包带走" if dining_mode == "takeout" else f"堂食 · {table_label}"
    body = "\n".join(f"  {l['title']}  ×{l['qty']}  (¥{l['line_cents']/100:.2f})" for l in lines)
    note_line = f"\n口味备注：{taste_note}" if taste_note else ""
    return (
        f"===== 陶仙居后厨出单 =====\n"
        f"单号：{order_no}  [{mode_label}]\n"
        f"时间：{created_at}\n"
        f"--------------------------\n"
        f"{body}{note_line}\n"
        f"--------------------------\n"
        f"实付合计：¥{total_cents/100:.2f}\n"
        f"=========================="
    )

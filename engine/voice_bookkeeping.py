"""店主语音记账中文口语解析器 + 日报周报聚合 + 天气/星期/BOM 备料建议与红黄绿灯库存联动引擎。"""

from __future__ import annotations

import re
import sqlite3
from datetime import date, datetime, timedelta
from typing import Any

CN_DIGIT = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "俩": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
CN_UNIT = {"十": 10, "百": 100, "千": 1000, "万": 10000}

MENU_ALIAS_PRICES: list[tuple[list[str], str, float, str]] = [
    (["双倍鱼籽炸酱面", "双倍鱼籽面", "大碗鱼籽面", "加量鱼籽面"], "双倍鱼籽炸酱面", 24.0, "碗"),
    (["家常素炸酱面", "素炸酱面", "素面"], "家常素炸酱面", 14.0, "碗"),
    (["招牌鱼籽炸酱面", "鱼籽炸酱面", "鱼籽面", "炸酱面"], "招牌鱼籽炸酱面", 18.0, "碗"),
    (["牛肉热干拌面", "牛肉热干面", "牛肉面", "热干面"], "牛肉热干拌面", 22.0, "碗"),
    (["老卤五香卤蛋", "五香卤蛋", "卤蛋", "茶叶蛋"], "老卤五香卤蛋", 3.0, "颗"),
    (["手切卤干子拼海带", "卤干子", "海带", "小菜"], "手切卤干子拼海带", 8.0, "份"),
    (["桂花糊米酒", "糊米酒", "米酒"], "桂花糊米酒", 6.0, "杯"),
    (["紫菜蛋花鲜汤", "紫菜蛋花汤", "蛋花汤", "紫菜汤"], "紫菜蛋花鲜汤", 5.0, "碗"),
]

EXPENSE_KEYWORDS = (
    "进了", "进货", "买了", "买菜", "采购", "补货", "花了", "支出", "开销",
    "付了", "交房租", "交了", "房租", "水电", "电费", "水费", "燃气", "煤气", "物业",
    "包装盒", "打包盒", "一次性筷子", "筷子", "餐具", "原料", "食材",
)
INGREDIENT_EXPENSE_NOUNS = (
    "淡水鱼籽", "鱼籽", "五花肉", "面粉", "手工面", "手工碱面", "碱面",
    "黄瓜", "豆芽", "香菇", "豆干", "葱", "姜", "蒜", "芝麻酱", "调料", "菜油", "食用油", "鲜鸡蛋", "鸡蛋",
)
EXPLICIT_INCOME_KEYWORDS = ("卖了", "卖出", "实收", "收款", "收了", "营业收入", "营业额", "营收", "入账", "结账", "买单", "客人买", "顾客买")
INCOME_KEYWORDS = EXPLICIT_INCOME_KEYWORDS + ("堂食", "外卖", "营业", "收入", "点单")

DISH_BOM: dict[str, dict[str, float]] = {
    "招牌鱼籽炸酱面": {"手工碱面(斤)": 0.28, "淡水鱼籽(斤)": 0.08, "五花肉末(斤)": 0.11, "黄瓜与豆芽(斤)": 0.09},
    "双倍鱼籽炸酱面": {"手工碱面(斤)": 0.32, "淡水鱼籽(斤)": 0.14, "五花肉末(斤)": 0.12, "黄瓜与豆芽(斤)": 0.10},
    "家常素炸酱面": {"手工碱面(斤)": 0.28, "香菇豆干丁(斤)": 0.12, "黄瓜与豆芽(斤)": 0.10},
    "牛肉热干拌面": {"手工碱面(斤)": 0.28, "老卤牛肉(斤)": 0.10, "芝麻酱(斤)": 0.06},
    "老卤五香卤蛋": {"鲜鸡蛋(颗)": 1.0},
    "桂花糊米酒": {"酒酿米酒(斤)": 0.25},
}

# 门店晚间收工后冰柜典型剩余余料比例（相对平日日均用量），用于生成红黄绿灯补货预警
SIMULATED_STOCK_RATIOS: dict[str, float] = {
    "淡水鱼籽": 0.28,
    "手工碱面": 0.35,
    "五花肉末": 0.42,
    "黄瓜与豆芽": 0.52,
    "老卤牛肉": 0.68,
    "鲜鸡蛋": 0.92,
    "酒酿米酒": 0.95,
    "香菇豆干丁": 0.88,
    "芝麻酱": 1.15,
}

WEATHER_FACTORS: dict[str, tuple[float, str]] = {
    "晴": (1.00, "晴天客流平稳，按平时销量备料"),
    "多云": (1.02, "多云体感舒适，堂食略增 +2%"),
    "降温": (1.12, "降温天气热面与热米酒需求上升，上调 +12%"),
    "小雨": (0.90, "小雨街区堂食客流略降，下调 -10% 防损耗"),
    "大雨": (0.78, "大雨到店减少、以外卖为主，下调 -22%"),
    "高温": (0.92, "高温时段热面偏慢，整体下调 -8%"),
}


def parse_chinese_number(token: str) -> float | None:
    s = (token or "").strip()
    if not s:
        return None
    if s == "半":
        return 0.5
    m_k = re.fullmatch(r"(\d+)[块元](\d)", s)
    if m_k:
        return float(f"{m_k.group(1)}.{m_k.group(2)}")
    try:
        return float(s)
    except ValueError:
        pass

    if "块" in s or "元" in s:
        parts = re.split(r"[块元]", s, maxsplit=1)
        left = parse_chinese_number(parts[0])
        right = parse_chinese_number(parts[1]) if len(parts) > 1 and parts[1] else 0.0
        if left is not None and right is not None:
            return left + (right / 10.0 if right < 10 else right / 100.0)

    m_short = re.fullmatch(r"([一二两三四五六七八九])([百千万])([一二三四五六七八九])", s)
    if m_short:
        d1 = CN_DIGIT[m_short.group(1)]
        u = CN_UNIT[m_short.group(2)]
        d2 = CN_DIGIT[m_short.group(3)]
        return float(d1 * u + d2 * (u // 10))

    total = 0
    section = 0
    num = 0
    matched_any = False
    for ch in s:
        if ch in CN_DIGIT:
            num = CN_DIGIT[ch]
            matched_any = True
        elif ch in CN_UNIT:
            u = CN_UNIT[ch]
            matched_any = True
            if u == 10000:
                section = (section + num) * u
                total += section
                section = 0
            else:
                if num == 0 and u == 10 and section == 0:
                    num = 1
                section += num * u
            num = 0
        else:
            return None
    if not matched_any:
        return None
    return float(total + section + num)


def _extract_money_yuan(clause: str) -> float | None:
    patterns = [
        r"(?:花了|用了|付了|交了|共|共计|合计|实收|收款|收了|收入|卖了|进了|买|进货|采购|支出|金额|价格|一共)?\s*([0-9]+[块元][0-9]|[一二两三四五六七八九十百千万〇零]+[块元][一二三四五六七八九])",
        r"(?:花了|用了|付了|交了|共|共计|合计|实收|收款|收了|收入|卖了|进了|买|进货|采购|支出|金额|价格|一共)?\s*([0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十百千万〇零]+)\s*(?:块钱|块|元|RMB)",
        r"(?:花了|用了|付了|交房租|交了|实收|收款|收了|支出|共计|一共|营业收入|营业额|收入|入账)\s*([0-9]+(?:\.[0-9]+)?|[一二两三四五六七八九十百千万〇零]+)",
    ]
    for pat in patterns:
        m = re.search(pat, clause)
        if m:
            val = parse_chinese_number(m.group(1))
            if val is not None and val > 0:
                return round(val, 2)
    return None


def _extract_qty_unit(clause: str) -> tuple[float, str]:
    m = re.search(
        r"([0-9]+(?:\.[0-9]+)?|[一二两俩三四五六七八九十百千万半]+)\s*(碗|份|杯|颗|个|斤|公斤|千克|箱|袋|瓶|包|把|条|捆|套|次)",
        clause,
    )
    if m:
        q = parse_chinese_number(m.group(1))
        if q is not None and q > 0:
            return q, m.group(2)
    return 1.0, "笔"


def _match_menu_item(clause: str) -> tuple[str, float, str] | None:
    for aliases, std_name, price, unit in MENU_ALIAS_PRICES:
        for a in aliases:
            if a in clause:
                return std_name, price, unit
    return None


def _extract_expense_category_and_item(clause: str) -> tuple[str, str, list[str]]:
    if any(k in clause for k in ("房租", "水电", "燃气", "煤气", "电费", "水费", "物业")):
        category = "门店杂费"
        m_fee = re.search(r"(房租|水电费?|燃气费?|煤气费?|电费|水费|物业费?)", clause)
        item_name = m_fee.group(1) if m_fee else "水电杂费"
        return category, item_name, [item_name]
    if any(k in clause for k in ("打包盒", "包装", "筷子", "餐具", "袋子")):
        category = "包材耗材"
        m_pkg = re.search(r"(打包盒|包装盒|一次性筷子|筷子|包装袋|餐具)", clause)
        item_name = m_pkg.group(1) if m_pkg else "打包耗材"
        return category, item_name, [item_name]
    category = "原料进货"
    cleaned = re.sub(
        r"(?:花了|用了|付了|交房租|交了|共计|一共|总共|合计)\s*(?:[0-9]+(?:\.[0-9]+)?|[一二两俩三四五六七八九十百千万〇零半]+)\s*(?:块钱|块|元|RMB)?"
        r"|(?:今天|今日|早上|上午|中午|下午|晚上|刚刚|刚才|进货|采购|补货|支出|开销|买了|买菜|买|进了|花了|用了|付了|一共|总共|共计|合计)"
        r"|[0-9]+(?:\.[0-9]+)?\s*(?:斤|公斤|千克|箱|袋|瓶|包|颗|个|把|条|捆|套|次|块钱|块|元|RMB)?"
        r"|[一二两俩三四五六七八九十百千万〇零半]+\s*(?:斤|公斤|千克|箱|袋|瓶|包|颗|个|把|条|捆|套|次|块钱|块|元|RMB)"
        r"|(?:块钱|块|元|RMB)",
        " ",
        clause,
    )
    tokens = [t.strip(" ：:·-+、") for t in re.split(r"\s+", cleaned) if len(t.strip(" ：:·-+、")) >= 1]
    item_name = tokens[0][:14] if tokens else "食材原料"
    return category, item_name, tokens


def parse_voice_utterance(text: str, entry_date: str | None = None, weather: str = "晴") -> list[dict[str, Any]]:
    ds = entry_date or date.today().isoformat()
    raw = (text or "").strip()
    if not raw:
        return []

    split_re = re.compile(r"([，,。；;、\n]|以及|另外|还有|然后|和(?=[0-9一二两俩三四五六七八九十百千万半]))")
    raw_parts = split_re.split(raw)
    clause_pairs: list[tuple[str, str]] = []
    idx = 0
    while idx < len(raw_parts):
        c_txt = (raw_parts[idx] or "").strip()
        sep_txt = (raw_parts[idx + 1] if idx + 1 < len(raw_parts) else "").strip()
        if c_txt:
            clause_pairs.append((c_txt, sep_txt))
        elif clause_pairs and sep_txt:
            prev_c, prev_s = clause_pairs[-1]
            clause_pairs[-1] = (prev_c, sep_txt if sep_txt in ('另外','还有','然后','以及') else prev_s or sep_txt)
        idx += 2

    entries: list[dict[str, Any]] = []
    # A comma may separate a sale from its explicit total. Do not post both
    # the price-list estimate and the following receipt as separate income.
    parts: list[tuple[str, str]] = []
    for part, sep in clause_pairs:
        if parts and parts[-1][1] in ('，', ',') and re.fullmatch(
            r'(?:收入|实收|收了|收款|共计|合计|共|一共|总共)\s*[0-9.一二两三四五六七八九十百千万〇零块元钱\s]+', part
        ):
            previous = parts[-1][0]
            if (_match_menu_item(previous) and _extract_money_yuan(previous) is None
                    and not any(word in previous for word in EXPENSE_KEYWORDS)
                    and _extract_money_yuan(part) is not None):
                parts[-1] = (previous + '，' + part, sep)
                continue
        parts.append((part, sep))
    clause_pairs = parts
    inherited_type: str | None = None
    pending_exp: list[dict[str, Any]] = []

    for clause, next_sep in clause_pairs:
        qty, unit = _extract_qty_unit(clause)
        menu_hit = _match_menu_item(clause)
        has_procurement_kw = bool(
            re.search(
                r"进货|采购|补货|进了|买菜|原料|食材|斤|公斤|千克|箱|袋|打包盒|包装盒|一次性筷子|餐具|房租|水电|燃气|煤气|电费|水费|物业",
                clause,
            )
        )
        is_finished_dish_order = (
            menu_hit is not None
            and unit in ("碗", "份", "杯")
            and not has_procurement_kw
        )
        is_customer_buy_dish = (
            menu_hit is not None
            and not has_procurement_kw
            and (bool(re.search(r"客人|顾客|桌|外卖|堂食", clause)) or is_finished_dish_order)
        )
        has_buy_verb = bool(re.search(r"买(?!单)", clause)) and not is_customer_buy_dish
        has_explicit_exp = has_buy_verb or any(
            k in clause
            for k in EXPENSE_KEYWORDS
            if not (is_customer_buy_dish and k in ("买了", "花了", "付了"))
        )
        has_explicit_inc = is_customer_buy_dish or any(k in clause for k in EXPLICIT_INCOME_KEYWORDS)
        has_any_inc = has_explicit_inc or any(k in clause for k in INCOME_KEYWORDS)
        has_ing_noun = (menu_hit is None) and any(k in clause for k in INGREDIENT_EXPENSE_NOUNS)
        is_exp = has_explicit_exp or (has_ing_noun and not has_any_inc)
        is_inc = has_any_inc

        if is_exp and not is_inc:
            etype = "expense"
        elif is_inc and not is_exp:
            etype = "income"
        elif is_exp and is_inc:
            if has_explicit_exp and not has_explicit_inc:
                etype = "expense"
            elif has_explicit_inc and not has_explicit_exp:
                etype = "income"
            else:
                etype = (
                    "expense"
                    if (
                        has_buy_verb
                        or any(k in clause for k in ("花了", "进货", "买了", "采购", "支出", "交房租", "房租", "水电", "燃气", "原料"))
                    )
                    else "income"
                )
        else:
            etype = inherited_type or "income"
        inherited_type = etype

        money = _extract_money_yuan(clause)
        src_text = clause

        if etype == "income":
            pending_exp.clear()
            if menu_hit:
                std_name, unit_price, std_unit = menu_hit
                if unit == "笔":
                    unit = std_unit
                if money is None:
                    money = round(qty * unit_price, 2)
                category = "堂食外卖营收"
                item_name = std_name
            else:
                if money is None:
                    continue
                category = "外卖平台营收" if "外卖" in clause else "堂食外卖营收"
                item_name = "外卖汇总营收" if "外卖" in clause else ("堂食汇总营收" if "堂食" in clause else "日常营业收入")
        else:
            category, single_item, raw_tokens = _extract_expense_category_and_item(clause)
            if money is None:
                if raw_tokens and (next_sep in ("、", "和", "及", "与") or pending_exp):
                    pending_exp.append({
                        "category": category,
                        "item": single_item,
                        "qty": qty,
                        "unit": unit,
                        "clause": clause,
                        "sep": next_sep,
                    })
                continue
            if pending_exp:
                merged_items = [p["item"] for p in pending_exp] + ([single_item] if raw_tokens else [])
                unique_items = list(dict.fromkeys(it for it in merged_items if it))
                item_name = "+".join(unique_items)[:24] if unique_items else single_item
                category = pending_exp[0]["category"]
                src_text = "".join(p["clause"] + (p["sep"] or "、") for p in pending_exp) + clause
                all_units = [p["unit"] for p in pending_exp] + ([unit] if raw_tokens else [])
                if all(u != "笔" and u == all_units[0] for u in all_units):
                    qty = round(sum(float(p["qty"]) for p in pending_exp) + (qty if raw_tokens else 0.0), 2)
                    unit = all_units[0]
                pending_exp.clear()
            else:
                item_name = single_item

        entries.append({
            "entry_date": ds,
            "entry_type": etype,
            "category": category,
            "item_name": item_name,
            "quantity": qty,
            "unit": unit,
            "amount_yuan": round(money, 2),
            "signed_amount_yuan": round(-money if etype == "expense" else money, 2),
            "amount_cents": int(round(money * 100)),
            "source_text": src_text,
            "weather": weather,
        })

    return entries


def save_ledger_entries(conn: sqlite3.Connection, owner_id: int, entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    now_iso = datetime.now().isoformat(timespec="seconds")
    saved = []
    for e in entries:
        cur = conn.execute(
            """
            INSERT INTO ledger_entries (owner_id, entry_date, entry_type, category, item_name, quantity, unit, amount_cents, source_text, weather, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                owner_id,
                e["entry_date"],
                e["entry_type"],
                e["category"],
                e["item_name"],
                float(e["quantity"]),
                e["unit"],
                int(e["amount_cents"]),
                e.get("source_text", ""),
                e.get("weather", "晴"),
                now_iso,
            ),
        )
        saved.append({**e, "id": cur.lastrowid, "owner_id": owner_id, "created_at": now_iso})
    conn.commit()
    return saved


def delete_ledger_entry(conn: sqlite3.Connection, owner_id: int, entry_id: int) -> bool:
    cur = conn.execute(
        "DELETE FROM ledger_entries WHERE id = ? AND owner_id = ?",
        (int(entry_id), int(owner_id)),
    )
    conn.commit()
    return cur.rowcount > 0


def build_daily_weekly_reports(conn: sqlite3.Connection, owner_id: int, target_date: str | None = None) -> dict[str, Any]:
    if not target_date:
        r = conn.execute(
            "SELECT MAX(entry_date) AS d FROM ledger_entries WHERE owner_id = ?",
            (owner_id,),
        ).fetchone()
        target_date = r["d"] if (r and r["d"]) else date.today().isoformat()

    d_obj = date.fromisoformat(target_date)
    week_start = (d_obj - timedelta(days=6)).isoformat()

    day_rows = conn.execute(
        "SELECT * FROM ledger_entries WHERE owner_id = ? AND entry_date = ? ORDER BY id DESC",
        (owner_id, target_date),
    ).fetchall()
    day_income = sum(r["amount_cents"] for r in day_rows if r["entry_type"] == "income")
    day_expense = sum(r["amount_cents"] for r in day_rows if r["entry_type"] == "expense")

    week_rows = conn.execute(
        """
        SELECT entry_date, entry_type, SUM(amount_cents) AS total_cents
        FROM ledger_entries
        WHERE owner_id = ? AND entry_date BETWEEN ? AND ?
        GROUP BY entry_date, entry_type
        ORDER BY entry_date ASC
        """,
        (owner_id, week_start, target_date),
    ).fetchall()

    by_day: dict[str, dict[str, int]] = {}
    for offset in range(6, -1, -1):
        ds = (d_obj - timedelta(days=offset)).isoformat()
        by_day[ds] = {"income_cents": 0, "expense_cents": 0}
    for r in week_rows:
        if r["entry_date"] in by_day:
            if r["entry_type"] == "income":
                by_day[r["entry_date"]]["income_cents"] = int(r["total_cents"])
            else:
                by_day[r["entry_date"]]["expense_cents"] = int(r["total_cents"])

    daily_series = []
    week_income = 0
    week_expense = 0
    for ds, vals in by_day.items():
        inc = vals["income_cents"]
        exp = vals["expense_cents"]
        week_income += inc
        week_expense += exp
        daily_series.append({
            "date": ds,
            "income_yuan": round(inc / 100.0, 2),
            "expense_yuan": round(exp / 100.0, 2),
            "net_yuan": round((inc - exp) / 100.0, 2),
        })

    cat_rows = conn.execute(
        """
        SELECT category, SUM(amount_cents) AS total_cents
        FROM ledger_entries
        WHERE owner_id = ? AND entry_type = 'expense' AND entry_date BETWEEN ? AND ?
        GROUP BY category
        ORDER BY total_cents DESC
        """,
        (owner_id, week_start, target_date),
    ).fetchall()

    return {
        "owner_id": owner_id,
        "daily": {
            "date": target_date,
            "income_cents": day_income,
            "expense_cents": day_expense,
            "net_cents": day_income - day_expense,
            "income_yuan": round(day_income / 100.0, 2),
            "expense_yuan": round(day_expense / 100.0, 2),
            "net_yuan": round((day_income - day_expense) / 100.0, 2),
            "entry_count": len(day_rows),
            "entries": [dict(r) for r in day_rows],
        },
        "weekly": {
            "start_date": week_start,
            "end_date": target_date,
            "income_cents": week_income,
            "expense_cents": week_expense,
            "net_cents": week_income - week_expense,
            "income_yuan": round(week_income / 100.0, 2),
            "expense_yuan": round(week_expense / 100.0, 2),
            "net_yuan": round((week_income - week_expense) / 100.0, 2),
            "daily_series": daily_series,
            "expense_categories": [
                {"category": r["category"], "amount_yuan": round(int(r["total_cents"]) / 100.0, 2)}
                for r in cat_rows
            ],
        },
    }


def generate_prep_suggestions(
    conn: sqlite3.Connection,
    owner_id: int,
    tomorrow_weather: str = "晴",
    tomorrow_is_weekend: bool = False,
) -> dict[str, Any]:
    weather_factor, weather_reason = WEATHER_FACTORS.get(tomorrow_weather, (1.0, "常规天气按平时销量备料"))
    weekend_factor = 1.18 if tomorrow_is_weekend else 1.00
    safety_buffer = 1.05

    rows = conn.execute(
        """
        SELECT item_name, COUNT(DISTINCT entry_date) AS days, SUM(quantity) AS total_qty
        FROM ledger_entries
        WHERE owner_id = ? AND entry_type = 'income'
        GROUP BY item_name
        """,
        (owner_id,),
    ).fetchall()

    dish_avgs: dict[str, float] = {}
    for r in rows:
        if r["item_name"] in DISH_BOM and r["days"] > 0:
            dish_avgs[r["item_name"]] = float(r["total_qty"]) / float(r["days"])

    ing_base: dict[str, float] = {}
    ing_sources: dict[str, list[str]] = {}
    for dish, avg_qty in dish_avgs.items():
        for ing_label, per_serving in DISH_BOM[dish].items():
            ing_base[ing_label] = ing_base.get(ing_label, 0.0) + avg_qty * per_serving
            ing_sources.setdefault(ing_label, []).append(f"{dish}日均{avg_qty:.0f}份")

    suggestions = []
    shopping_lines = [f"【陶仙居明日菜场采购单】天气：{tomorrow_weather}{' · 周末' if tomorrow_is_weekend else ' · 工作日'}"]
    combined = weather_factor * weekend_factor * safety_buffer
    for ing_label, base_val in sorted(ing_base.items(), key=lambda x: x[1], reverse=True):
        m = re.match(r"(.+)\((.+)\)", ing_label)
        name = m.group(1) if m else ing_label
        unit = m.group(2) if m else "斤"
        recommended = round(base_val * combined, 1) if unit != "颗" else int(round(base_val * combined))
        stock_ratio = SIMULATED_STOCK_RATIOS.get(name, 0.55)
        current_stock = round(base_val * stock_ratio, 1) if unit != "颗" else int(round(base_val * stock_ratio))
        shortage = max(0, round(recommended - current_stock, 1) if unit != "颗" else int(recommended - current_stock))

        coverage = (current_stock / recommended) if recommended > 0 else 1.0
        if coverage < 0.45:
            traffic_light = "red"
            light_label = "急需补货"
        elif coverage < 0.85:
            traffic_light = "amber"
            light_label = "建议顺补"
        else:
            traffic_light = "green"
            light_label = "库存充足"

        if shortage > 0:
            shopping_lines.append(f"- {name}：需补 {shortage}{unit}（明日总需 {recommended}{unit}，冰柜余 {current_stock}{unit}）")

        reason = (
            f"近30天{'、'.join(ing_sources[ing_label][:2])}平均需 {base_val:.1f}{unit}；"
            f"{weather_reason}"
            + ("；明日为周末客流高峰再加 +18%" if tomorrow_is_weekend else "")
            + "；含 5% 备货余量。"
        )
        suggestions.append({
            "ingredient": name,
            "unit": unit,
            "base_daily_qty": round(base_val, 1),
            "recommended_qty": recommended,
            "current_stock_qty": current_stock,
            "shortage_qty": shortage,
            "traffic_light": traffic_light,
            "light_label": light_label,
            "weather_factor": weather_factor,
            "weekend_factor": weekend_factor,
            "reason": reason,
        })

    return {
        "tomorrow_weather": tomorrow_weather,
        "tomorrow_is_weekend": tomorrow_is_weekend,
        "weather_factor": weather_factor,
        "weekend_factor": weekend_factor,
        "weather_reason": weather_reason,
        "shopping_list_text": "\n".join(shopping_lines),
        "suggestions": suggestions,
    }

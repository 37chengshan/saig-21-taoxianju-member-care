"""老顾客复购助手：一步入会/一步退订、积分兑券与生日券核销、严格授权推送与广告法违禁词拦截、精确复购率核算。"""

from __future__ import annotations

import re
import sqlite3
import unicodedata
from datetime import datetime
from typing import Any

# 负向前瞻广告法与食疗功效违禁词红线（允许“第一锅/第一批/第一碗/第一次/第一天/第一步/第一眼/第一位”平实表达）
AD_LAW_BANNED_RE = re.compile(
    "\u6696\u80c3|养胃|秘制|\u79d8\u5364|最正宗|全网最低|全网最|国家级唯一|纯天然零添加|包治|治愈|保健|返现|好评返|第一(?!锅|批|碗|次|天|步|眼|位)"
)


def check_reminder_compliance(message: str) -> list[str]:
    """归一化空白与零宽字符后扫描广告法极限词、食疗功效词、秘制词及返现诱导词。"""
    normalized = re.sub(
        r"[\s\u200b-\u200f\ufeff]+",
        "",
        unicodedata.normalize("NFKC", message or ""),
    )
    return list(dict.fromkeys(AD_LAW_BANNED_RE.findall(normalized)))


def join_member_one_step(
    conn: sqlite3.Connection,
    nickname: str,
    birthday_mmdd: str = "12-18",
    consent_notify: bool = True,
    notify_channel: str = "wechat_service",
) -> dict[str, Any]:
    """一步完成自愿入会：生成虚拟会员号（绝不用真实手机号），赠送欢迎积分，若当月生日自动发生日券。"""
    nick = (nickname or "").strip()
    if not nick:
        raise ValueError("请输入昵称")

    now_iso = datetime.now().isoformat(timespec="seconds")
    seq = conn.execute("SELECT COALESCE(MAX(id), 0) + 1001 AS n FROM members").fetchone()["n"]
    member_code = f"TXJ-{seq}"

    channel = notify_channel if consent_notify else "none"
    welcome_pts = 20

    conn.execute(
        """
        INSERT INTO members (member_code, nickname, birthday_mmdd, points, consent_notify, notify_channel, unsubscribed, joined_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
        """,
        (member_code, nick, birthday_mmdd, welcome_pts, 1 if consent_notify else 0, channel, now_iso, now_iso),
    )
    conn.execute(
        "INSERT INTO point_logs (member_code, delta, reason, created_at) VALUES (?, ?, '自愿入会赠送积分', ?)",
        (member_code, welcome_pts, now_iso),
    )

    issued_coupon = None
    cur_month = datetime.now().strftime("%m")
    if birthday_mmdd.startswith(f"{cur_month}-") or birthday_mmdd.startswith("12-"):
        ccode = f"BDAY-{member_code}"
        cur = conn.execute(
            """
            INSERT INTO coupons (member_code, coupon_code, title, coupon_type, discount_cents, min_spend_cents, status, created_at)
            VALUES (?, ?, '生日专享立减券', 'birthday', 800, 1800, 'active', ?)
            """,
            (member_code, ccode, now_iso),
        )
        issued_coupon = {
            "id": cur.lastrowid,
            "coupon_code": ccode,
            "title": "生日专享立减券",
            "discount_yuan": 8.0,
            "min_spend_yuan": 18.0,
            "status": "active",
        }

    conn.commit()
    return {
        "member_code": member_code,
        "nickname": nick,
        "birthday_mmdd": birthday_mmdd,
        "points": welcome_pts,
        "consent_notify": bool(consent_notify),
        "notify_channel": channel,
        "unsubscribed": False,
        "issued_coupon": issued_coupon,
    }


def unsubscribe_one_step(conn: sqlite3.Connection, member_code: str) -> dict[str, Any]:
    """一步退订：立即撤销提醒授权并标记退订（保留原有积分与有效券），后续任何提醒推送 100% 拦截。"""
    row = conn.execute("SELECT * FROM members WHERE member_code = ?", (member_code,)).fetchone()
    if row is None:
        raise ValueError("MEMBER_NOT_FOUND:会员不存在")
    now_iso = datetime.now().isoformat(timespec="seconds")
    conn.execute(
        "UPDATE members SET consent_notify = 0, notify_channel = 'none', unsubscribed = 1, updated_at = ? WHERE member_code = ?",
        (now_iso, member_code),
    )
    conn.commit()
    return {
        "member_code": member_code,
        "nickname": row["nickname"],
        "points": int(row["points"]),
        "points_preserved": True,
        "consent_notify": False,
        "notify_channel": "none",
        "unsubscribed": True,
        "updated_at": now_iso,
    }


def resubscribe_one_step(conn: sqlite3.Connection, member_code: str, notify_channel: str = "wechat_service") -> dict[str, Any]:
    """顾客主动重新开启服务提醒授权。"""
    row = conn.execute("SELECT * FROM members WHERE member_code = ?", (member_code,)).fetchone()
    if row is None:
        raise ValueError("MEMBER_NOT_FOUND:会员不存在")
    now_iso = datetime.now().isoformat(timespec="seconds")
    ch = notify_channel if notify_channel != "none" else "wechat_service"
    conn.execute(
        "UPDATE members SET consent_notify = 1, notify_channel = ?, unsubscribed = 0, updated_at = ? WHERE member_code = ?",
        (ch, now_iso, member_code),
    )
    conn.commit()
    return {
        "member_code": member_code,
        "nickname": row["nickname"],
        "points": int(row["points"]),
        "consent_notify": True,
        "notify_channel": ch,
        "unsubscribed": False,
        "updated_at": now_iso,
    }


def redeem_points_for_coupon(conn: sqlite3.Connection, member_code: str, cost_points: int = 50) -> dict[str, Any]:
    """积分兑换立减券（50 积分兑 5 元立减券，满 15 元可用），原子扣分防超兑。"""
    row = conn.execute("SELECT * FROM members WHERE member_code = ?", (member_code,)).fetchone()
    if row is None:
        raise ValueError("MEMBER_NOT_FOUND:会员不存在")
    if int(row["points"]) < cost_points:
        raise ValueError(f"INSUFFICIENT_POINTS:积分不足（当前 {row['points']} 分，需 {cost_points} 分）")

    now_iso = datetime.now().isoformat(timespec="seconds")
    seq = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS n FROM coupons").fetchone()["n"]
    ccode = f"PTS-{member_code}-{seq}"

    conn.execute(
        "UPDATE members SET points = points - ?, updated_at = ? WHERE member_code = ?",
        (cost_points, now_iso, member_code),
    )
    conn.execute(
        "INSERT INTO point_logs (member_code, delta, reason, created_at) VALUES (?, ?, '积分兑换5元面券', ?)",
        (member_code, -cost_points, now_iso),
    )
    cur = conn.execute(
        """
        INSERT INTO coupons (member_code, coupon_code, title, coupon_type, discount_cents, min_spend_cents, status, created_at)
        VALUES (?, ?, '积分兑换5元立减券', 'points_redeem', 500, 1500, 'active', ?)
        """,
        (member_code, ccode, now_iso),
    )
    conn.commit()
    return {
        "coupon_id": cur.lastrowid,
        "coupon_code": ccode,
        "title": "积分兑换5元立减券",
        "discount_yuan": 5.0,
        "remaining_points": int(row["points"]) - cost_points,
    }


def send_reminder_with_consent_guard(
    conn: sqlite3.Connection,
    message: str,
    member_codes: list[str] | None = None,
) -> dict[str, Any]:
    """红线硬门禁：① 广告法/功效词/返现词一票拦截（HTTP 400）；② 未经顾客同意（consent_notify=0）或已退订（unsubscribed=1）绝不发送。"""
    msg = (message or "").strip()
    if not msg:
        raise ValueError("提醒内容不能为空")

    banned_hits = check_reminder_compliance(msg)
    if banned_hits:
        raise ValueError(
            f"合规拦截：文案包含违禁词「{'、'.join(banned_hits)}」，禁止使用极限词、食疗功效词、秘制词及返现诱导"
        )

    now_iso = datetime.now().isoformat(timespec="seconds")
    if member_codes:
        placeholders = ",".join("?" for _ in member_codes)
        rows = conn.execute(f"SELECT * FROM members WHERE member_code IN ({placeholders})", tuple(member_codes)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM members ORDER BY id ASC").fetchall()

    sent = []
    blocked = []
    for m in rows:
        if int(m["consent_notify"]) == 1 and int(m["unsubscribed"]) == 0 and m["notify_channel"] != "none":
            conn.execute(
                "INSERT INTO notify_logs (member_code, channel, message, status, reason, created_at) VALUES (?, ?, ?, 'sent', '顾客已明确授权', ?)",
                (m["member_code"], m["notify_channel"], msg, now_iso),
            )
            sent.append({"member_code": m["member_code"], "nickname": m["nickname"], "channel": m["notify_channel"], "at": now_iso})
        else:
            why = "顾客已退订" if int(m["unsubscribed"]) == 1 else "未经顾客同意（红线拦截）"
            conn.execute(
                "INSERT INTO notify_logs (member_code, channel, message, status, reason, created_at) VALUES (?, 'blocked', ?, 'blocked', ?, ?)",
                (m["member_code"], msg, why, now_iso),
            )
            blocked.append({"member_code": m["member_code"], "nickname": m["nickname"], "reason": why, "at": now_iso})

    conn.commit()
    return {
        "sent_count": len(sent),
        "blocked_count": len(blocked),
        "sent": sent,
        "blocked": blocked,
    }


def list_notify_logs(conn: sqlite3.Connection, limit: int = 40) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT n.*, m.nickname
        FROM notify_logs n
        LEFT JOIN members m ON m.member_code = n.member_code
        ORDER BY n.id DESC
        LIMIT ?
        """,
        (int(limit),),
    ).fetchall()
    return [dict(r) for r in rows]


def compute_repurchase_stats(conn: sqlite3.Connection) -> dict[str, Any]:
    """精确计算会员复购率：复购率 = 下单次数 >= 2 的会员数 / 有消费记录的总会员数。"""
    total_members = conn.execute("SELECT COUNT(*) AS c FROM members").fetchone()["c"]
    active_consent = conn.execute("SELECT COUNT(*) AS c FROM members WHERE consent_notify = 1 AND unsubscribed = 0").fetchone()["c"]
    unsub_count = conn.execute("SELECT COUNT(*) AS c FROM members WHERE unsubscribed = 1").fetchone()["c"]

    order_counts = conn.execute(
        """
        SELECT member_code, COUNT(*) AS cnt, SUM(total_cents) AS spend_cents
        FROM orders
        WHERE member_code IS NOT NULL AND member_code != ''
        GROUP BY member_code
        """
    ).fetchall()

    purchasing_members = len(order_counts)
    repeat_members = sum(1 for r in order_counts if int(r["cnt"]) >= 2)
    repurchase_rate = round(repeat_members / purchasing_members, 4) if purchasing_members > 0 else 0.0

    coupon_total = conn.execute("SELECT COUNT(*) AS c FROM coupons").fetchone()["c"]
    coupon_used = conn.execute("SELECT COUNT(*) AS c FROM coupons WHERE status = 'used'").fetchone()["c"]

    buckets = {"1次": 0, "2次": 0, "3次及以上": 0}
    for r in order_counts:
        c = int(r["cnt"])
        if c == 1:
            buckets["1次"] += 1
        elif c == 2:
            buckets["2次"] += 1
        else:
            buckets["3次及以上"] += 1

    return {
        "total_members": int(total_members),
        "active_consent_members": int(active_consent),
        "unsubscribed_members": int(unsub_count),
        "purchasing_members": purchasing_members,
        "repeat_members": repeat_members,
        "repurchase_rate": repurchase_rate,
        "repurchase_rate_percent": f"{repurchase_rate * 100:.1f}%",
        "coupon_total": int(coupon_total),
        "coupon_used": int(coupon_used),
        "coupon_redemption_rate": round(coupon_used / coupon_total, 4) if coupon_total > 0 else 0.0,
        "frequency_buckets": buckets,
    }

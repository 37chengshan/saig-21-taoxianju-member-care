"""SQLite WAL 数据层 + 30 天模拟流水 + 24 位模拟会员确定性种子（与 saig-fullstack-kit 字段语义对齐）。"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SCHEMA_JSON = ROOT / "shared" / "taoxianju.schema.json"
DEFAULT_DB_PATH = ROOT / "data" / "taoxianju.db"

# 本地会话签名密钥（仅进程内存级，不硬编码真实凭证）
_TOKEN_SECRET = secrets.token_hex(32)


def hash_password(raw: str) -> str:
    return hashlib.sha256(f"txj_salt::{raw}".encode("utf-8")).hexdigest()


def make_owner_token(owner_id: int, username: str) -> str:
    payload = f"{owner_id}:{username}"
    sig = hmac.new(_TOKEN_SECRET.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()[:24]
    return f"{payload}:{sig}"


def verify_owner_token(token: str | None) -> tuple[int, str] | None:
    if not token or token.count(":") != 2:
        return None
    oid_s, uname, sig = token.split(":", 2)
    if not oid_s.isdigit():
        return None
    expected = hmac.new(_TOKEN_SECRET.encode("utf-8"), f"{oid_s}:{uname}".encode("utf-8"), hashlib.sha256).hexdigest()[:24]
    if not hmac.compare_digest(sig, expected):
        return None
    return int(oid_s), uname


def get_conn(db_path: str | Path = DEFAULT_DB_PATH) -> sqlite3.Connection:
    p = Path(db_path)
    p.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(p), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db(db_path: str | Path = DEFAULT_DB_PATH, reset: bool = False) -> sqlite3.Connection:
    p = Path(db_path)
    if reset and p.exists():
        p.unlink()
        for suf in ("-wal", "-shm"):
            sp = Path(str(p) + suf)
            if sp.exists():
                sp.unlink()

    conn = get_conn(p)
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS owners (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS menu_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            subtitle TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '主食面类',
            spec TEXT NOT NULL DEFAULT '常规碗',
            price_cents INTEGER NOT NULL,
            spicy INTEGER NOT NULL DEFAULT 0,
            tags_json TEXT NOT NULL DEFAULT '[]',
            sold_out INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_no TEXT NOT NULL UNIQUE,
            table_no TEXT NOT NULL DEFAULT '堂食A01',
            dining_mode TEXT NOT NULL DEFAULT 'dine_in',
            member_code TEXT,
            lines_json TEXT NOT NULL,
            subtotal_cents INTEGER NOT NULL,
            discount_cents INTEGER NOT NULL DEFAULT 0,
            total_cents INTEGER NOT NULL,
            coupon_id INTEGER,
            taste_note TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ledger_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_id INTEGER NOT NULL REFERENCES owners(id),
            entry_date TEXT NOT NULL,
            entry_type TEXT NOT NULL CHECK(entry_type IN ('income', 'expense')),
            category TEXT NOT NULL,
            item_name TEXT NOT NULL,
            quantity REAL NOT NULL DEFAULT 1,
            unit TEXT NOT NULL DEFAULT '份',
            amount_cents INTEGER NOT NULL,
            source_text TEXT NOT NULL DEFAULT '',
            weather TEXT NOT NULL DEFAULT '晴',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS members (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            member_code TEXT NOT NULL UNIQUE,
            nickname TEXT NOT NULL,
            birthday_mmdd TEXT NOT NULL DEFAULT '12-18',
            points INTEGER NOT NULL DEFAULT 0,
            consent_notify INTEGER NOT NULL DEFAULT 0,
            notify_channel TEXT NOT NULL DEFAULT 'none',
            unsubscribed INTEGER NOT NULL DEFAULT 0,
            joined_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS coupons (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            member_code TEXT NOT NULL REFERENCES members(member_code),
            coupon_code TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            coupon_type TEXT NOT NULL DEFAULT 'birthday',
            discount_cents INTEGER NOT NULL,
            min_spend_cents INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',
            used_order_no TEXT,
            created_at TEXT NOT NULL,
            used_at TEXT
        );

        CREATE TABLE IF NOT EXISTS point_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            member_code TEXT NOT NULL REFERENCES members(member_code),
            delta INTEGER NOT NULL,
            reason TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS notify_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            member_code TEXT NOT NULL REFERENCES members(member_code),
            channel TEXT NOT NULL,
            message TEXT NOT NULL,
            status TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        """
    )

    cur = conn.execute("SELECT COUNT(*) AS c FROM owners")
    if cur.fetchone()["c"] == 0:
        _seed_all(conn)
    else:
        _sync_menu_copy(conn)
        _sync_legacy_copy(conn)
        _heal_misclassified_ledger_entries(conn)

    conn.commit()
    return conn


def _sync_legacy_copy(conn: sqlite3.Connection) -> None:
    """幂等同步旧账本中的展示文案。"""
    conn.execute(
        "UPDATE owners SET display_name = ? WHERE username = 'owner_other' AND display_name = ?",
        ("陶仙居备用账本", "演示隔离账户"),
    )
    conn.execute(
        "UPDATE ledger_entries SET source_text = ? WHERE source_text = ?",
        ("近30天日结流水", "模拟30天日结流水"),
    )
    conn.execute(
        "UPDATE ledger_entries SET source_text = ? WHERE source_text = ?",
        ("近30天进货记录", "模拟30天进货记录"),
    )
    conn.execute(
        "UPDATE point_logs SET reason = ? WHERE reason = ?",
        ("历史消费累计积分", "历史模拟消费累计积分"),
    )


def _heal_misclassified_ledger_entries(conn: sqlite3.Connection) -> None:
    """幂等修正历史误标为日常营业收入的买菜/原料采购分录（如 '买鱼籽 180 元'）。"""
    from engine.voice_bookkeeping import parse_voice_utterance

    rows = conn.execute(
        "SELECT id, entry_date, entry_type, category, item_name, source_text FROM ledger_entries WHERE source_text != ''"
    ).fetchall()
    for r in rows:
        src = (r["source_text"] or "").strip()
        if not src or src.startswith(("模拟30天", "近30天")):
            continue
        reparsed = parse_voice_utterance(src, entry_date=r["entry_date"])
        if len(reparsed) != 1:
            continue
        p = reparsed[0]
        if r["entry_type"] != p["entry_type"] or (
            p["entry_type"] == "expense" and r["item_name"].startswith("买") and not p["item_name"].startswith("买")
        ):
            conn.execute(
                "UPDATE ledger_entries SET entry_type = ?, category = ?, item_name = ? WHERE id = ?",
                (p["entry_type"], p["category"], p["item_name"], int(r["id"])),
            )


def _sync_menu_copy(conn: sqlite3.Connection) -> None:
    """幂等同步菜单标准文案（统一老卤牛肉与清爽适口描述）。"""
    schema = json.loads(SCHEMA_JSON.read_text(encoding="utf-8"))
    for it in schema["seedItems"]:
        conn.execute(
            "UPDATE menu_items SET subtitle = ?, tags_json = ? WHERE code = ?",
            (it["subtitle"], json.dumps(it.get("tags", []), ensure_ascii=False), it["code"]),
        )


def _seed_all(conn: sqlite3.Connection) -> None:
    now_iso = datetime.now().isoformat(timespec="seconds")

    # 1. 两个店主账户（主店主 + 隔离测试店主，用于验证账目只归属本人账户）
    conn.execute(
        "INSERT INTO owners (username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)",
        ("owner_tao", "陶老板（陶仙居店主）", hash_password("taoxianju2026"), now_iso),
    )
    conn.execute(
        "INSERT INTO owners (username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)",
        ("owner_other", "陶仙居备用账本", hash_password("other2026"), now_iso),
    )

    # 2. 菜品菜单（来自统一真源 taoxianju.schema.json）
    schema = json.loads(SCHEMA_JSON.read_text(encoding="utf-8"))
    for it in schema["seedItems"]:
        conn.execute(
            """
            INSERT INTO menu_items (code, title, subtitle, category, spec, price_cents, spicy, tags_json, sold_out, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                it["code"],
                it["title"],
                it["subtitle"],
                it["category"],
                it["spec"],
                int(it["priceCents"]),
                int(it.get("spicy", 0)),
                json.dumps(it.get("tags", []), ensure_ascii=False),
                1 if it.get("soldOut") else 0,
                now_iso,
            ),
        )

    # 3. 30 天确定性模拟营业与进货流水（归属 owner_id = 1）
    today = date(2026, 12, 18)
    weathers = ["晴", "多云", "晴", "小雨", "晴", "降温", "晴"]
    for offset in range(30, 0, -1):
        d = today - timedelta(days=offset)
        ds = d.isoformat()
        wd = d.weekday()  # 5,6 为周末
        weather = weathers[(offset + wd) % len(weathers)]

        mult = 1.0
        if wd in (5, 6):
            mult *= 1.22
        if weather == "小雨":
            mult *= 0.90
        elif weather == "降温":
            mult *= 1.10

        q_sig = int(round(58 * mult))
        q_dbl = int(round(20 * mult))
        q_veg = int(round(24 * mult))
        q_beef = int(round(18 * mult))
        q_egg = int(round(46 * mult))
        q_drink = int(round(28 * mult))

        day_incomes = [
            ("招牌鱼籽炸酱面", q_sig, "碗", q_sig * 1800),
            ("双倍鱼籽炸酱面", q_dbl, "碗", q_dbl * 2400),
            ("家常素炸酱面", q_veg, "碗", q_veg * 1400),
            ("牛肉热干拌面", q_beef, "碗", q_beef * 2200),
            ("老卤五香卤蛋", q_egg, "颗", q_egg * 300),
            ("桂花糊米酒", q_drink, "杯", q_drink * 600),
        ]
        for name, qty, unit, amt in day_incomes:
            conn.execute(
                """
                INSERT INTO ledger_entries (owner_id, entry_date, entry_type, category, item_name, quantity, unit, amount_cents, source_text, weather, created_at)
                VALUES (1, ?, 'income', '堂食外卖营收', ?, ?, ?, ?, '近30天日结流水', ?, ?)
                """,
                (ds, name, qty, unit, amt, weather, f"{ds}T21:00:00"),
            )

        noodle_jin = round((q_sig + q_dbl + q_veg + q_beef) * 0.28, 1)
        roe_jin = round((q_sig * 0.08 + q_dbl * 0.14), 1)
        pork_jin = round((q_sig + q_dbl) * 0.11, 1)
        expenses = [
            ("原料进货", "手工碱面", noodle_jin, "斤", int(round(noodle_jin * 550))),
            ("原料进货", "淡水鱼籽", roe_jin, "斤", int(round(roe_jin * 3200))),
            ("原料进货", "五花肉末", pork_jin, "斤", int(round(pork_jin * 1800))),
            ("辅料蔬菜", "黄瓜与绿豆芽", round(mult * 14, 1), "斤", int(round(mult * 5600))),
        ]
        for cat, name, qty, unit, amt in expenses:
            conn.execute(
                """
                INSERT INTO ledger_entries (owner_id, entry_date, entry_type, category, item_name, quantity, unit, amount_cents, source_text, weather, created_at)
                VALUES (1, ?, 'expense', ?, ?, ?, ?, ?, '近30天进货记录', ?, ?)
                """,
                (ds, cat, name, qty, unit, amt, weather, f"{ds}T06:30:00"),
            )

    # 4. 24 位虚拟老顾客会员（严禁真实手机号，全部使用虚拟编号 TXJ-1001..TXJ-1024）
    nicknames = [
        "街坊陈阿姨", "黎黄陂路张叔", "爱吃面的林同学", "江滩晨跑老周",
        "书店小吴", "咖啡馆阿敏", "写字楼王先生", "退休教师李奶奶",
        "设计工作室阿杰", "老汉口刘师傅", "邻居家赵姐", "大学生小孙",
        "摄影爱好者阿凯", "文创店小郑", "早班公交钱师傅", "画室周老师",
        "社区志愿者冯姐", "跑步群老马", "路过游客小朱", "夜班护士何姑娘",
        "新街坊小沈", "面食控小韩", "隔壁花店杨姐", "午休常客老唐",
    ]
    channels = ["wechat_service", "in_app", "sms_sim", "none"]
    order_seq = 1
    for i, nick in enumerate(nicknames, start=1):
        mcode = f"TXJ-{1000 + i}"
        consent = 1 if i <= 16 else 0
        unsub = 1 if i >= 21 else 0
        channel = channels[(i - 1) % 3] if (consent and not unsub) else "none"
        bday = "12-18" if i % 4 == 1 else f"{(i % 12) + 1:02d}-{(i % 20) + 5:02d}"
        joined = (today - timedelta(days=35 - i)).isoformat() + "T10:00:00"

        if i <= 12:
            order_count = 3 if i <= 4 else 2
        elif i <= 20:
            order_count = 1
        else:
            order_count = 0

        pts = order_count * 22
        conn.execute(
            """
            INSERT INTO members (member_code, nickname, birthday_mmdd, points, consent_notify, notify_channel, unsubscribed, joined_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (mcode, nick, bday, pts, consent, channel, unsub, joined, now_iso),
        )
        if pts > 0:
            conn.execute(
                "INSERT INTO point_logs (member_code, delta, reason, created_at) VALUES (?, ?, ?, ?)",
                (mcode, pts, "历史消费累计积分", joined),
            )

        if bday.startswith("12-"):
            conn.execute(
                """
                INSERT INTO coupons (member_code, coupon_code, title, coupon_type, discount_cents, min_spend_cents, status, created_at)
                VALUES (?, ?, '生日专享立减券', 'birthday', 800, 1800, 'active', ?)
                """,
                (mcode, f"BDAY-{mcode}", joined),
            )

        for k in range(order_count):
            ono = f"TXJ202612{order_seq:04d}"
            order_seq += 1
            od = (today - timedelta(days=2 + k * 5 + (i % 4))).isoformat() + "T12:15:00"
            lines = [{"code": "TXJ-01", "title": "招牌鱼籽炸酱面", "qty": 1, "price_cents": 1800, "line_cents": 1800}]
            conn.execute(
                """
                INSERT INTO orders (order_no, table_no, dining_mode, member_code, lines_json, subtotal_cents, discount_cents, total_cents, taste_note, status, created_at)
                VALUES (?, ?, 'dine_in', ?, ?, 1800, 0, 1800, '少辣', 'completed', ?)
                """,
                (ono, f"A{(i % 8) + 1:02d}", mcode, json.dumps(lines, ensure_ascii=False), od),
            )

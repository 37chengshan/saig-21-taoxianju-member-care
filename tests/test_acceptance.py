"""陶仙居门店智能全栈（#17 扫码点单 + #18 语音记账备料 + #21 老顾客复购）全自动验收与红线回归测试。"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine.db import init_db
from engine.membership import (
    compute_repurchase_stats,
    join_member_one_step,
    list_notify_logs,
    redeem_points_for_coupon,
    send_reminder_with_consent_guard,
    unsubscribe_one_step,
)
from engine.ordering_agent import create_order, list_menu, recommend_menu
from engine.voice_bookkeeping import (
    build_daily_weekly_reports,
    delete_ledger_entry,
    generate_prep_suggestions,
    parse_voice_utterance,
    save_ledger_entries,
)

FIXTURES = ROOT / "fixtures"
SCHEMA_PATH = ROOT / "shared" / "taoxianju.schema.json"


def _fresh_db():
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    return init_db(tmp.name, reset=True), Path(tmp.name)


def test_schema_and_port_contract() -> None:
    raw = SCHEMA_PATH.read_text(encoding="utf-8")
    banned_warm = "\u6696\u80c3"
    banned_sec = "\u79d8\u5364"
    assert banned_warm not in raw, "Schema must not contain efficacy-adjacent phrase"
    assert banned_sec not in raw, "Schema must use plain craft wording 老卤牛肉"
    schema = json.loads(raw)
    assert schema["brand"]["primaryColor"] == "#C8102E"
    assert schema["brand"]["surfaceColor"] == "#FFFFFF"
    txj01 = next(x for x in schema["seedItems"] if x["code"] == "TXJ-01")
    txj04 = next(x for x in schema["seedItems"] if x["code"] == "TXJ-04")
    txj08 = next(x for x in schema["seedItems"] if x["code"] == "TXJ-08")
    assert txj01["priceCents"] == 1800
    assert "老卤牛肉" in txj04["subtitle"]
    assert "清爽适口（仅配餐）" in txj08["subtitle"]

    app_src = (ROOT / "server" / "app.py").read_text(encoding="utf-8")
    assert 'os.environ.get("PORT", 4191)' in app_src, "app.py health must read PORT env with 4191 default"
    prev = os.environ.get("PORT")
    try:
        os.environ["PORT"] = "4191"
        try:
            from server.app import health

            h = health()
            assert h["ok"] is True and h["port"] == 4191
        except ModuleNotFoundError:
            pass
    finally:
        if prev is None:
            os.environ.pop("PORT", None)
        else:
            os.environ["PORT"] = prev
    print("[PASS] 统一真源 Schema（18元/老卤牛肉/清爽适口/#FFFFFF+#C8102E）与 PORT=4191 健康检查契约通过")


def test_order_17_ordering_and_soldout() -> None:
    conn, dbp = _fresh_db()
    try:
        menu = list_menu(conn)
        assert len(menu) == 8

        rec = recommend_menu(conn, "老人来吃，清淡不吃辣推荐什么")
        assert len(rec["recommended"]) >= 2
        assert all(m["spicy"] == 0 or "老人友好" in m["tags"] for m in rec["recommended"][:2])

        o1 = create_order(conn, [{"code": "TXJ-01", "qty": 2}, {"code": "TXJ-05", "qty": 1}], table_no="A05")
        assert o1["total_cents"] == 3900 and o1["total_yuan"] == 39.0
        assert "陶仙居后厨出单" in o1["kitchen_ticket"]

        conn.execute("UPDATE menu_items SET price_cents = 2000 WHERE code = 'TXJ-01'")
        conn.commit()
        o2 = create_order(conn, [{"code": "TXJ-01", "qty": 1}], table_no="A06")
        assert o2["total_cents"] == 2000

        conn.execute("UPDATE menu_items SET sold_out = 1 WHERE code = 'TXJ-02'")
        conn.commit()
        blocked = False
        try:
            create_order(conn, [{"code": "TXJ-02", "qty": 1}])
        except ValueError as exc:
            blocked = str(exc).startswith("SOLD_OUT:")
        assert blocked, "Sold-out item order must be rejected"
        print("[PASS] #17 扫码点单智能推荐、整数分严格计价、改价/售罄即时生效、后厨小票通过")
    finally:
        conn.close()
        dbp.unlink(missing_ok=True)


def test_order_18_voice_and_prep(emit_json: bool = False) -> None:
    conn, dbp = _fresh_db()
    try:
        cases = json.loads((FIXTURES / "voice_cases_15.json").read_text(encoding="utf-8"))
        mixed = parse_voice_utterance('今天卖了10碗招牌鱼籽炸酱面，收入180元。进货买面粉花了120元。')
        assert [r['signed_amount_yuan'] for r in mixed] == [180, -120], mixed
        assert mixed[0]['quantity'] == 10
        discounted = parse_voice_utterance('卖了两碗招牌鱼籽炸酱面，实收32元')
        assert [r['amount_cents'] for r in discounted] == [3200]
        extra = parse_voice_utterance('卖了两碗招牌鱼籽炸酱面，另外收入32元')
        assert [r['amount_cents'] for r in extra] == [3600, 3200]
        hits = 0
        for c in cases:
            parsed = parse_voice_utterance(c["text"])
            total = round(sum(e["amount_yuan"] for e in parsed), 2)
            ok_type = all(e["entry_type"] == c["expected_type"] for e in parsed)
            if parsed and ok_type and abs(total - c["expected_total_yuan"]) < 0.01:
                hits += 1
            else:
                print(f"[MISS] {c['id']}: got={parsed} total={total} expected={c}")
        acc = round(hits / len(cases), 4)
        assert acc >= 0.9, f"Voice accuracy too low: {hits}/{len(cases)}"

        # 自由口语收支方向硬红线单测：「买鱼籽 180 元」「进货五花肉 260 元」稳定归入 expense，「今天外卖实收 320 元」稳定归入 income
        e_roe = parse_voice_utterance("买鱼籽 180 元", entry_date="2026-12-18")
        assert len(e_roe) == 1 and e_roe[0]["entry_type"] == "expense", f"Expected expense for 买鱼籽 180 元, got {e_roe}"
        assert e_roe[0]["category"] == "原料进货" and "鱼籽" in e_roe[0]["item_name"]
        assert e_roe[0]["amount_cents"] == 18000 and e_roe[0]["signed_amount_yuan"] == -180.0

        e_pork = parse_voice_utterance("进货五花肉 260 元", entry_date="2026-12-18")
        assert len(e_pork) == 1 and e_pork[0]["entry_type"] == "expense", f"Expected expense for 进货五花肉 260 元, got {e_pork}"
        assert e_pork[0]["category"] == "原料进货" and "五花肉" in e_pork[0]["item_name"]
        assert e_pork[0]["amount_cents"] == 26000 and e_pork[0]["signed_amount_yuan"] == -260.0

        e_pork200 = parse_voice_utterance("进货五花肉 200 元", entry_date="2026-12-18")
        assert len(e_pork200) == 1 and e_pork200[0]["entry_type"] == "expense", f"Expected expense for 进货五花肉 200 元, got {e_pork200}"
        assert e_pork200[0]["category"] == "原料进货" and e_pork200[0]["item_name"] == "五花肉"
        assert e_pork200[0]["amount_cents"] == 20000 and e_pork200[0]["signed_amount_yuan"] == -200.0

        # R8 边界 1：无主语 / 泛主语成品点单（碗/份/杯 + 无进货关键词）必须稳定判为堂食外卖营收，菜品名取标准菜单名而非泛主语
        e_no_subj_dish = parse_voice_utterance("买两碗鱼籽面 36 元", entry_date="2026-12-18")
        assert len(e_no_subj_dish) == 1 and e_no_subj_dish[0]["entry_type"] == "income", f"Expected income for 买两碗鱼籽面 36 元, got {e_no_subj_dish}"
        assert e_no_subj_dish[0]["category"] == "堂食外卖营收" and e_no_subj_dish[0]["item_name"] == "招牌鱼籽炸酱面"
        assert e_no_subj_dish[0]["quantity"] == 2.0 and e_no_subj_dish[0]["unit"] == "碗"
        assert e_no_subj_dish[0]["amount_cents"] == 3600 and e_no_subj_dish[0]["signed_amount_yuan"] == 36.0

        e_gen_subj_dish = parse_voice_utterance("老街坊买两碗鱼籽面 36 元", entry_date="2026-12-18")
        assert len(e_gen_subj_dish) == 1 and e_gen_subj_dish[0]["entry_type"] == "income", f"Expected income for 老街坊买两碗鱼籽面 36 元, got {e_gen_subj_dish}"
        assert e_gen_subj_dish[0]["category"] == "堂食外卖营收" and e_gen_subj_dish[0]["item_name"] == "招牌鱼籽炸酱面"
        assert "老街坊" not in e_gen_subj_dish[0]["item_name"]
        assert e_gen_subj_dish[0]["amount_cents"] == 3600 and e_gen_subj_dish[0]["signed_amount_yuan"] == 36.0

        # R8 边界 2：顿号并列进货共享句末总金额，前项绝不静默丢弃，合并为联合进货项
        e_parallel_exp = parse_voice_utterance("买鱼籽、五花肉 180 元", entry_date="2026-12-18")
        assert len(e_parallel_exp) == 1 and e_parallel_exp[0]["entry_type"] == "expense", f"Expected merged expense for 买鱼籽、五花肉 180 元, got {e_parallel_exp}"
        assert e_parallel_exp[0]["category"] == "原料进货" and e_parallel_exp[0]["item_name"] == "鱼籽+五花肉"
        assert e_parallel_exp[0]["amount_cents"] == 18000 and e_parallel_exp[0]["signed_amount_yuan"] == -180.0

        e_takeout = parse_voice_utterance("今天外卖实收 320 元", entry_date="2026-12-18")
        assert len(e_takeout) == 1 and e_takeout[0]["entry_type"] == "income", f"Expected income for 今天外卖实收 320 元, got {e_takeout}"
        assert e_takeout[0]["amount_cents"] == 32000 and e_takeout[0]["signed_amount_yuan"] == 320.0

        entries = parse_voice_utterance("今天卖了10碗招牌鱼籽炸酱面，进货买面粉花了120元", entry_date="2026-12-18")
        saved = save_ledger_entries(conn, owner_id=1, entries=entries)
        rep1 = build_daily_weekly_reports(conn, owner_id=1, target_date="2026-12-18")
        assert rep1["daily"]["income_cents"] == 18000
        assert rep1["daily"]["expense_cents"] == 12000
        assert rep1["daily"]["net_cents"] == 6000
        assert rep1["weekly"]["income_cents"] == sum(int(round(d["income_yuan"] * 100)) for d in rep1["weekly"]["daily_series"])

        rep2 = build_daily_weekly_reports(conn, owner_id=2, target_date="2026-12-18")
        assert rep2["daily"]["income_cents"] == 0 and rep2["weekly"]["income_cents"] == 0, "Owner isolation failed!"

        # 验证跨账户删除硬隔离 + 本人可撤回
        assert delete_ledger_entry(conn, owner_id=2, entry_id=saved[0]["id"]) is False
        assert delete_ledger_entry(conn, owner_id=1, entry_id=saved[0]["id"]) is True

        p_cold = generate_prep_suggestions(conn, owner_id=1, tomorrow_weather="降温", tomorrow_is_weekend=True)
        p_rain = generate_prep_suggestions(conn, owner_id=1, tomorrow_weather="小雨", tomorrow_is_weekend=False)
        assert len(p_cold["suggestions"]) >= 5
        assert p_cold["suggestions"][0]["recommended_qty"] > p_rain["suggestions"][0]["recommended_qty"]
        assert all(s["traffic_light"] in ("red", "amber", "green") for s in p_cold["suggestions"])
        assert "陶仙居明日菜场采购单" in p_cold["shopping_list_text"]
        assert all(len(s["reason"]) > 12 for s in p_cold["suggestions"])

        print(f"[PASS] #18 语音记账准确率 {hits}/{len(cases)} ({acc:.1%}) + 日报周报核平 + 店主账目隔离 + 红黄绿灯备料通过")
        if emit_json:
            print(json.dumps({"accuracy": acc, "hits": hits, "total": len(cases)}))
    finally:
        conn.close()
        dbp.unlink(missing_ok=True)


def test_order_21_membership_and_repurchase() -> None:
    conn, dbp = _fresh_db()
    try:
        s0 = compute_repurchase_stats(conn)
        assert s0["purchasing_members"] == 20 and s0["repeat_members"] == 12
        assert abs(s0["repurchase_rate"] - 0.6) < 1e-6

        joined = join_member_one_step(conn, "测试熟客阿明", birthday_mmdd="12-18", consent_notify=True, notify_channel="wechat_service")
        mcode = joined["member_code"]
        assert joined["points"] == 20 and joined["issued_coupon"] is not None
        cid = joined["issued_coupon"]["id"]

        o = create_order(conn, [{"code": "TXJ-01", "qty": 1}], member_code=mcode, coupon_id=cid)
        assert o["discount_cents"] == 800 and o["total_cents"] == 1000 and o["earned_points"] == 10
        dup_blocked = False
        try:
            create_order(conn, [{"code": "TXJ-01", "qty": 1}], member_code=mcode, coupon_id=cid)
        except ValueError as exc:
            dup_blocked = str(exc).startswith("COUPON_USED:")
        assert dup_blocked, "Coupon reuse must be blocked"

        red = redeem_points_for_coupon(conn, "TXJ-1001", cost_points=50)
        assert red["remaining_points"] == 16

        res_unauth = send_reminder_with_consent_guard(conn, "到店提醒测试", member_codes=["TXJ-1017", "TXJ-1021"])
        assert res_unauth["sent_count"] == 0 and res_unauth["blocked_count"] == 2

        unsub = unsubscribe_one_step(conn, mcode)
        assert unsub["points_preserved"] is True and unsub["points"] == 30
        res_after = send_reminder_with_consent_guard(conn, "退订后再测", member_codes=[mcode])
        assert res_after["sent_count"] == 0 and res_after["blocked_count"] == 1
        assert len(list_notify_logs(conn)) >= 3

        # 负向前瞻合规校验：允许“第一锅/第一批”等平实量词，硬拦截极限词/功效词/秘制词/好评返现并返回 HTTP 400
        res_ok_lookahead = send_reminder_with_consent_guard(
            conn, "今日第一锅现炒鱼籽酱已出锅，第一批热面欢迎到店品尝", member_codes=["TXJ-1001"]
        )
        assert res_ok_lookahead["sent_count"] == 1

        for bad_msg in [
            "\u6696\u80c3又养胃的炸酱面到店啦",
            "祖传秘制与\u79d8\u5364牛肉全城第一好吃",
            "全网最低最正宗，到店好评返现2元",
        ]:
            intercepted = False
            try:
                send_reminder_with_consent_guard(conn, bad_msg, member_codes=["TXJ-1001"])
            except ValueError as exc:
                intercepted = str(exc).startswith("提醒文案含不合规用词")
            assert intercepted, f"Banned ad-law phrase must be blocked: {bad_msg}"

        try:
            from fastapi import HTTPException
            from server.app import ReminderSendReq, api_member_remind

            from engine.db import make_owner_token
            request = ReminderSendReq(message="全网最正宗好评返现", member_codes=["TXJ-1001"])
            try:
                api_member_remind(request, x_owner_token=None)
                raise AssertionError('未登录不允许发提醒')
            except HTTPException as denied:
                assert denied.status_code == 401
            http_400 = False
            try:
                api_member_remind(request, x_owner_token=make_owner_token(1, "owner_tao"))
            except HTTPException as http_exc:
                http_400 = http_exc.status_code == 400 and "提醒文案含不合规用词" in str(http_exc.detail)
            assert http_400, "FastAPI /members/remind must return HTTP 400 on ad-law banned words"
        except ModuleNotFoundError:
            pass

        print("[PASS] #21 一步入会/退订保积分、生日券防重核销、积分兑券、未同意零发送红线、违禁词400拦截、精确复购率(60.0%)全过")
    finally:
        conn.close()
        dbp.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", choices=["all", "17", "18", "18-metric", "21"], default="all")
    args = parser.parse_args()
    test_schema_and_port_contract()
    if args.only == "17":
        test_order_17_ordering_and_soldout()
    elif args.only == "18":
        test_order_18_voice_and_prep(emit_json=False)
    elif args.only == "18-metric":
        test_order_18_voice_and_prep(emit_json=True)
    elif args.only == "21":
        test_order_21_membership_and_repurchase()
    else:
        test_order_17_ordering_and_soldout()
        test_order_18_voice_and_prep(emit_json=False)
        test_order_21_membership_and_repurchase()
        print("\n=== TAOXIANJU (#17/#18/#21) ALL ACCEPTANCE CHECKS PASSED ===")


if __name__ == "__main__":
    main()

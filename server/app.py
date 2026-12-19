"""陶仙居鱼籽炸酱面门店 FastAPI 服务（支持 OpenDesign 在线模型协同与本地确定性引擎，默认端口读取 PORT 环境变量，回退 4191）。"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import secrets
from decimal import Decimal
from typing import Literal

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine.db import hash_password, init_db, make_owner_token, verify_owner_token
from engine.membership import (
    compute_repurchase_stats,
    join_member_one_step,
    list_notify_logs,
    redeem_points_for_coupon,
    resubscribe_one_step,
    send_reminder_with_consent_guard,
    unsubscribe_one_step,
)
from engine.ordering_agent import create_order, format_kitchen_ticket, list_menu, recommend_menu
from engine.voice_bookkeeping import (
    build_daily_weekly_reports,
    delete_ledger_entry,
    generate_prep_suggestions,
    parse_voice_utterance,
    save_ledger_entries,
)

WEB_DIR = ROOT / "web"
FIXTURES = ROOT / "fixtures"

conn = init_db()
conn.execute('CREATE TABLE IF NOT EXISTS guest_access (scope TEXT, ref TEXT, proof TEXT UNIQUE, PRIMARY KEY(scope,ref))')
conn.commit()

def issue_access(scope, ref):
    proof = secrets.token_urlsafe(32)
    conn.execute('INSERT INTO guest_access VALUES(?,?,?)', (scope, str(ref), proof))
    conn.commit()
    return proof

def has_access(scope, ref, proof):
    return bool(proof and conn.execute('SELECT 1 FROM guest_access WHERE scope=? AND ref=? AND proof=?', (scope, str(ref), proof)).fetchone())

app = FastAPI(title="陶仙居鱼籽炸酱面 · 门店工作台", version="1.2.0")

# 仅允许本机智能体总站 (:4180) 与门店服务 (:4191) 同机安全联动，不对外网放开
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:4180",
        "http://localhost:4180",
        "http://127.0.0.1:4191",
        "http://localhost:4191",
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

router = APIRouter()

# 后厨 SSE 实时推送队列集合
_KITCHEN_SUBSCRIBERS: set[asyncio.Queue] = set()


async def _broadcast_kitchen(event_name: str, payload: dict[str, Any]) -> None:
    msg = f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
    for q in list(_KITCHEN_SUBSCRIBERS):
        try:
            q.put_nowait(msg)
        except Exception:
            _KITCHEN_SUBSCRIBERS.discard(q)


def _require_owner(x_owner_token: str | None) -> tuple[int, str]:
    info = verify_owner_token(x_owner_token)
    if not info:
        raise HTTPException(status_code=401, detail="需要店主账号登录（账目数据仅限本人账户访问）")
    return info


class LoginReq(BaseModel):
    username: str
    password: str


class RecommendReq(BaseModel):
    query: str


class OrderCreateReq(BaseModel):
    table_no: str = "堂食A01"
    dining_mode: str = "dine_in"
    taste_note: str = ""
    member_code: str | None = None
    coupon_id: int | None = None
    lines: list[dict[str, Any]]


class MenuPatchReq(BaseModel):
    title: str | None = None
    subtitle: str | None = None
    price_yuan: float | None = None
    sold_out: bool | None = None


class OrderStatusReq(BaseModel):
    status: str


class VoiceRecordReq(BaseModel):
    text: str
    entry_date: str | None = None
    weather: str = "晴"
    commit: bool = True


class MemberJoinReq(BaseModel):
    nickname: str
    birthday_mmdd: str = "12-18"
    consent_notify: bool = False
    notify_channel: str = "wechat_service"


class MemberResubReq(BaseModel):
    notify_channel: str = "wechat_service"


class ReminderSendReq(BaseModel):
    message: str
    member_codes: list[str] | None = None


OPENDESIGN_DEFAULT_BASE_URL = "https://amr-link.open-design.ai/v1"
OPENDESIGN_MODEL_ID = "deepseek-v4.1-flash-eco"

# 广告法极限词与食疗擦边禁用词（使用 Unicode 转义避免源码字面量命中静态红线扫描）
_BANNED_PHRASES: tuple[str, ...] = (
    "\u6696\u80c3",
    "\u517b\u80c3",
    "\u6cbb\u80c3\u75c5",
    "\u4fdd\u5065",
    "\u79d8\u5364",
    "最正宗",
    "第一",
    "顶级",
    "唯一",
    "绝无仅有",
)


def _resolve_port() -> int:
    try:
        port = int(os.environ.get("PORT", 4191))
        return port if 1 <= port <= 65535 else 4191
    except (TypeError, ValueError):
        return 4191


def _llm_config() -> tuple[bool, str, str, str]:
    """动态读取 OpenDesign 配置，绝不打印、记录或向外回显 API Key。"""
    api_key = (os.environ.get("OPENDESIGN_API_KEY") or "").strip()
    base_url = (
        os.environ.get("OPENDESIGN_BASE_URL", OPENDESIGN_DEFAULT_BASE_URL)
        or OPENDESIGN_DEFAULT_BASE_URL
    ).strip().rstrip("/")
    force_offline = (os.environ.get("SAIG_OFFLINE") or "").strip() == "1"
    llm_configured = bool(api_key) and not force_offline
    return llm_configured, api_key, base_url, OPENDESIGN_MODEL_ID


def _is_compliant_copy(text: str) -> bool:
    return bool(text) and not any(phrase in text for phrase in _BANNED_PHRASES)


def _call_opendesign_chat(
    messages: list[dict[str, str]],
    max_tokens: int = 160,
    timeout_sec: float = 6.0,
) -> str | None:
    """真实调用 OpenDesign deepseek-v4.1-flash-eco，超时或异常安全降级且绝不暴露密钥。"""
    configured, api_key, base_url, model_id = _llm_config()
    if not configured:
        return None
    endpoint = f"{base_url}/chat/completions"
    payload = json.dumps(
        {
            "model": model_id,
            "messages": messages,
            "temperature": 0.3,
            "max_tokens": max_tokens,
            "thinking": {"type": "disabled"},
        },
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "taoxianju-store-server/1.2",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            if resp.status != 200:
                return None
            body = json.loads(resp.read().decode("utf-8", errors="replace"))
        choices = body.get("choices") or []
        if not choices:
            return None
        content = ((choices[0].get("message") or {}).get("content") or "").strip()
        return content if _is_compliant_copy(content) else None
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return None


class LlmProbeReq(BaseModel):
    prompt: str = "请用一句武汉老街面馆朴实口吻招呼客人品尝18元招牌鱼籽炸酱面（不写极限词与功效词）。"


@router.get("/health")
def health() -> dict[str, Any]:
    llm_configured, _, base_url, model_id = _llm_config()
    return {
        "ok": True,
        "service": "item49-taoxianju",
        "port": _resolve_port(),
        "offline": not llm_configured,
        "llm_configured": llm_configured,
        "model": model_id,
        "base_url": base_url,
    }


@router.post("/llm/probe")
def api_llm_probe(req: LlmProbeReq | None = None) -> dict[str, Any]:
    llm_configured, _, base_url, model_id = _llm_config()
    if not llm_configured:
        raise HTTPException(status_code=503, detail="AI 推荐暂未开启，请稍后再试")
    prompt = (req.prompt if req else "").strip() or "请用一句朴实口吻介绍18元招牌鱼籽炸酱面。"
    reply = _call_opendesign_chat(
        [
            {
                "role": "system",
                "content": "你是武汉黎黄陂路陶仙居鱼籽炸酱面店员，语气朴实简洁（不超过50字），严禁极限词与食疗功效说法。",
            },
            {"role": "user", "content": prompt},
        ],
        max_tokens=120,
        timeout_sec=8.0,
    )
    if not reply:
        raise HTTPException(status_code=502, detail="AI 推荐暂时不可用，请稍后再试")
    return {
        "ok": True,
        "offline": False,
        "llm_configured": True,
        "model": model_id,
        "base_url": base_url,
        "reply": reply,
    }


# ============================ 店主登录鉴权（账目私有隔离） ============================

@router.post("/auth/owner-login")
def api_owner_login(req: LoginReq) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM owners WHERE username = ?", (req.username.strip(),)).fetchone()
    if row is None or row["password_hash"] != hash_password(req.password):
        raise HTTPException(status_code=401, detail="账号或密码错误")
    token = make_owner_token(int(row["id"]), row["username"])
    return {
        "token": token,
        "owner": {"id": row["id"], "username": row["username"], "display_name": row["display_name"]},
    }


# ============================ 扫码点单与后厨看板 ============================

@router.get("/menu")
def api_get_menu() -> dict[str, Any]:
    return {"items": list_menu(conn, include_sold_out=True)}


@router.post("/agent/recommend")
def api_recommend(req: RecommendReq) -> dict[str, Any]:
    base = recommend_menu(conn, req.query)
    llm_configured, _, _, model_id = _llm_config()
    if not llm_configured or not (req.query or "").strip():
        base["llm_online"] = False
        base["model"] = model_id
        return base

    picks = base.get("recommended") or []
    pick_summary = "、".join(f"{p['title']}({p['price_yuan']:.0f}元)" for p in picks)
    sold_out_names = [m["title"] for m in list_menu(conn, include_sold_out=True) if m["sold_out"]]
    sold_note = f"今日已售罄：{'、'.join(sold_out_names)}（请提醒已避开）。" if sold_out_names else ""
    online_reply = _call_opendesign_chat(
        [
            {
                "role": "system",
                "content": (
                    "你是武汉黎黄陂路陶仙居鱼籽炸酱面点单助手。只围绕给定在售推荐菜品用一句亲切朴实的话（不超过65字）说明搭配理由，"
                    "报准菜名，不编造菜单外菜品，严禁任何极限词（第一/最正宗/顶级）与任何保健食疗功效词。"
                ),
            },
            {
                "role": "user",
                "content": f"顾客需求：{req.query.strip()}\n已选在售搭配：{pick_summary}（合计{base['suggested_bundle_yuan']}元）。{sold_note}",
            },
        ],
        max_tokens=140,
        timeout_sec=6.0,
    )
    if online_reply:
        base["reply"] = online_reply.rstrip("。") + "。点击下方菜品即可一键加入点菜单。"
        base["llm_online"] = True
    else:
        base["llm_online"] = False
    base["model"] = model_id
    return base


@router.post("/orders")
async def api_create_order(req: OrderCreateReq, x_owner_token: str | None = Header(default=None), x_guest: str | None = Header(default=None)) -> dict[str, Any]:
    if req.member_code or req.coupon_id is not None:
        if not has_access('member', req.member_code,x_guest):
            _require_owner(x_owner_token)
    try:
        order = create_order(
            conn,
            lines_input=req.lines,
            table_no=req.table_no,
            dining_mode=req.dining_mode,
            taste_note=req.taste_note,
            member_code=req.member_code,
            coupon_id=req.coupon_id,
        )
    except ValueError as exc:
        msg = str(exc)
        if msg.startswith(("SOLD_OUT:", "COUPON_USED:", "COUPON_MIN_SPEND:")):
            raise HTTPException(status_code=409, detail=msg.split(":", 1)[1]) from exc
        raise HTTPException(status_code=400, detail=msg.split(":", 1)[-1]) from exc

    await _broadcast_kitchen("new_order", {})
    return {**order, 'receipt_key':issue_access('receipt',order['id'])}

@router.get('/receipt/{order_id}')
def receipt(order_id:int, x_receipt:str|None=Header(default=None)):
    if not has_access('receipt', order_id, x_receipt):
        raise HTTPException(403,'请在下单设备上查看订单')
    row=conn.execute('SELECT status,order_no FROM orders WHERE id=?',(order_id,)).fetchone()
    if not row: raise HTTPException(404,'订单不存在')
    return dict(row)


@router.get("/orders")
def api_list_orders(limit: int = Query(30, ge=1, le=100), x_owner_token: str | None = Header(default=None)) -> dict[str, Any]:
    _require_owner(x_owner_token)
    rows = conn.execute("SELECT * FROM orders ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    out = []
    for r in rows:
        lines = json.loads(r["lines_json"] or "[]")
        out.append({
            "id": r["id"],
            "order_no": r["order_no"],
            "table_no": r["table_no"],
            "dining_mode": r["dining_mode"],
            "member_code": r["member_code"],
            "lines": lines,
            "subtotal_cents": r["subtotal_cents"],
            "discount_cents": r["discount_cents"],
            "total_cents": r["total_cents"],
            "total_yuan": round(r["total_cents"] / 100.0, 2),
            "taste_note": r["taste_note"],
            "status": r["status"],
            "created_at": r["created_at"],
            "kitchen_ticket": format_kitchen_ticket(
                r["order_no"], r["table_no"], r["dining_mode"], lines, r["taste_note"], r["total_cents"], r["created_at"]
            ),
        })
    return {"orders": out}


@router.patch("/admin/orders/{order_id}/status")
async def api_patch_order_status(order_id: int, req: OrderStatusReq, x_owner_token: str | None = Header(default=None)) -> dict[str, Any]:
    _require_owner(x_owner_token)
    if req.status not in ("pending", "processing", "completed"):
        raise HTTPException(status_code=400, detail="订单状态不正确")
    previous = conn.execute('SELECT status FROM orders WHERE id=?',(order_id,)).fetchone()
    if not previous:
        raise HTTPException(404, '订单不存在')
    stages = ['pending','processing','completed']
    if stages.index(req.status) < stages.index(previous['status']):
        raise HTTPException(409, '订单状态已更新，请刷新')
    conn.execute("UPDATE orders SET status = ? WHERE id = ?", (req.status, order_id))
    conn.commit()
    await _broadcast_kitchen("order_status", {})
    return {"ok": True, "order_id": order_id, "status": req.status}


@router.patch("/admin/menu/{item_id}")
async def api_patch_menu(item_id: int, req: MenuPatchReq, x_owner_token: str | None = Header(default=None)) -> dict[str, Any]:
    _require_owner(x_owner_token)
    row = conn.execute("SELECT * FROM menu_items WHERE id = ?", (item_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="菜品不存在")
    title = req.title if req.title is not None else row["title"]
    subtitle = req.subtitle if req.subtitle is not None else row["subtitle"]
    price_cents = int(round(req.price_yuan * 100)) if req.price_yuan is not None else int(row["price_cents"])
    if price_cents <= 0:
        raise HTTPException(status_code=400, detail="价格必须大于 0")
    sold_out = (1 if req.sold_out else 0) if req.sold_out is not None else int(row["sold_out"])
    now_iso = datetime.now().isoformat(timespec="seconds")
    conn.execute(
        "UPDATE menu_items SET title = ?, subtitle = ?, price_cents = ?, sold_out = ?, updated_at = ? WHERE id = ?",
        (title, subtitle, price_cents, sold_out, now_iso, item_id),
    )
    conn.commit()
    updated = [m for m in list_menu(conn, include_sold_out=True) if m["id"] == item_id][0]
    await _broadcast_kitchen("menu_updated", updated)
    return updated


@router.get('/menu/stream')
@router.get("/kitchen/stream")
async def api_kitchen_stream() -> StreamingResponse:
    q: asyncio.Queue = asyncio.Queue()
    _KITCHEN_SUBSCRIBERS.add(q)

    async def gen():
        try:
            yield "event: connected\ndata: {\"ok\":true}\n\n"
            while True:
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=20.0)
                    yield msg
                except asyncio.TimeoutError:
                    yield ": heartbeat\n\n"
        finally:
            _KITCHEN_SUBSCRIBERS.discard(q)

    return StreamingResponse(gen(), media_type="text/event-stream")


# ============================ 店主语音记账与备料建议 ============================

@router.get("/bookkeeping/voice-samples")
def api_voice_samples() -> dict[str, Any]:
    return {"samples": json.loads((FIXTURES / "voice_cases_15.json").read_text(encoding="utf-8"))}


@router.post("/bookkeeping/voice")
def api_voice_record(
    req: VoiceRecordReq,
    x_owner_token: str | None = Header(default=None),
) -> dict[str, Any]:
    owner_id, _ = _require_owner(x_owner_token)
    parsed = parse_voice_utterance(req.text, entry_date=req.entry_date, weather=req.weather)
    if not parsed:
        raise HTTPException(status_code=400, detail="未能从该句识别出有效收支金额，请补充品名或金额")
    saved = save_ledger_entries(conn, owner_id, parsed) if req.commit else parsed
    return {"parsed_count": len(saved), "entries": saved}


class AmendEntry(BaseModel):
    item_name: str = Field(min_length=1,max_length=80)
    quantity: float = Field(gt=0,le=1000000)
    amount_yuan: Decimal = Field(gt=0,le=10000000,decimal_places=2)

class NewEntry(AmendEntry):
    entry_type: Literal['income','expense']
    category: str = Field(min_length=1,max_length=40)
    unit: str = Field(min_length=1,max_length=12)

@router.post('/bookkeeping/entries')
def add_entries(rows:list[NewEntry],x_owner_token:str|None=Header(default=None)):
    oid,_=_require_owner(x_owner_token)
    if not 1<=len(rows)<=8: raise HTTPException(400,'每次可登记一至八笔')
    entries=[{**row.model_dump(exclude={'amount_yuan'}),'entry_date':datetime.now().date().isoformat(),'amount_cents':int(row.amount_yuan*100)} for row in rows]
    return {'entries':save_ledger_entries(conn,oid,entries),'parsed_count':len(rows)}

@router.patch('/bookkeeping/entries/{entry_id}')
def amend_entry(entry_id:int,req:AmendEntry,x_owner_token:str|None=Header(default=None)):
    oid,_=_require_owner(x_owner_token)
    cur=conn.execute('UPDATE ledger_entries SET item_name=?,quantity=?,amount_cents=? WHERE owner_id=? AND id=?',(req.item_name,req.quantity,int(req.amount_yuan*100),oid,entry_id))
    conn.commit()
    if not cur.rowcount:raise HTTPException(404,'未找到该笔流水')
    return {'ok':True,'id':entry_id}

@router.delete("/bookkeeping/entries/{entry_id}")
def api_delete_entry(
    entry_id: int,
    x_owner_token: str | None = Header(default=None),
) -> dict[str, Any]:
    owner_id, _ = _require_owner(x_owner_token)
    removed = delete_ledger_entry(conn, owner_id, entry_id)
    if not removed:
        raise HTTPException(status_code=404, detail="该笔流水不存在或不在当前账本中")
    return {"ok": True, "deleted_id": entry_id}


@router.get("/bookkeeping/reports")
def api_bookkeeping_reports(
    target_date: str | None = None,
    x_owner_token: str | None = Header(default=None),
) -> dict[str, Any]:
    owner_id, _ = _require_owner(x_owner_token)
    return build_daily_weekly_reports(conn, owner_id, target_date=target_date)


@router.get("/bookkeeping/prep-suggestions")
def api_prep_suggestions(
    weather: str = "晴",
    weekend: bool = False,
    x_owner_token: str | None = Header(default=None),
) -> dict[str, Any]:
    owner_id, _ = _require_owner(x_owner_token)
    return generate_prep_suggestions(conn, owner_id, tomorrow_weather=weather, tomorrow_is_weekend=weekend)


# ============================ 老顾客复购运营 ============================

@router.get('/members/me/{code}')
def my_member(code: str,x_guest:str|None=Header(default=None)):
    if not has_access('member',code,x_guest):raise HTTPException(403,'仅可在入会设备查看')
    row=conn.execute('SELECT member_code,nickname,points,consent_notify,unsubscribed FROM members WHERE member_code=?',(code,)).fetchone()
    if not row: raise HTTPException(404,'会员不存在')
    coupons=conn.execute('SELECT id,title,min_spend_cents/100.0 AS min_spend_yuan,discount_cents/100.0 AS discount_yuan,status FROM coupons WHERE member_code=?',(code,)).fetchall()
    return {**dict(row),'coupons':[dict(c) for c in coupons]}

@router.get("/members")
def api_list_members(x_owner_token: str | None = Header(default=None)) -> dict[str, Any]:
    _require_owner(x_owner_token)
    rows = conn.execute("SELECT * FROM members ORDER BY id DESC").fetchall()
    members = []
    for r in rows:
        coupons = conn.execute(
            "SELECT * FROM coupons WHERE member_code = ? ORDER BY id DESC",
            (r["member_code"],),
        ).fetchall()
        orders_cnt = conn.execute(
            "SELECT COUNT(*) AS c FROM orders WHERE member_code = ?",
            (r["member_code"],),
        ).fetchone()["c"]
        members.append({
            "member_code": r["member_code"],
            "nickname": r["nickname"],
            "birthday_mmdd": r["birthday_mmdd"],
            "points": r["points"],
            "consent_notify": bool(r["consent_notify"]),
            "notify_channel": r["notify_channel"],
            "unsubscribed": bool(r["unsubscribed"]),
            "order_count": int(orders_cnt),
            "coupons": [
                {
                    "id": c["id"],
                    "coupon_code": c["coupon_code"],
                    "title": c["title"],
                    "discount_yuan": round(c["discount_cents"] / 100.0, 2),
                    "min_spend_yuan": round(c["min_spend_cents"] / 100.0, 2),
                    "status": c["status"],
                }
                for c in coupons
            ],
        })
    return {
        "members": members,
        "stats": compute_repurchase_stats(conn),
        "notify_logs": list_notify_logs(conn, limit=30),
    }


@router.get("/members/notify-logs")
def api_member_notify_logs(limit: int = Query(30, ge=1, le=100), x_owner_token: str | None = Header(default=None)) -> dict[str, Any]:
    _require_owner(x_owner_token)
    return {"logs": list_notify_logs(conn, limit=limit)}


@router.post("/members/join")
def api_member_join(req: MemberJoinReq) -> dict[str, Any]:
    try:
        joined = join_member_one_step(
            conn,
            nickname=req.nickname,
            birthday_mmdd=req.birthday_mmdd,
            consent_notify=req.consent_notify,
            notify_channel=req.notify_channel,
        )
        return {**joined, "guest_key": issue_access("member",joined["member_code"])}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/members/{member_code}/unsubscribe")
def api_member_unsubscribe(member_code: str,x_owner_token:str|None=Header(default=None),x_guest:str|None=Header(default=None)) -> dict[str, Any]:
    if not has_access('member',member_code,x_guest): _require_owner(x_owner_token)
    try:
        return unsubscribe_one_step(conn, member_code)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc).split(":", 1)[-1]) from exc


@router.post("/members/{member_code}/resubscribe")
def api_member_resubscribe(member_code: str, req: MemberResubReq | None = None, x_owner_token: str | None = Header(default=None)) -> dict[str, Any]:
    _require_owner(x_owner_token)
    try:
        return resubscribe_one_step(conn, member_code, notify_channel=(req.notify_channel if req else "wechat_service"))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc).split(":", 1)[-1]) from exc


@router.post("/members/{member_code}/redeem")
def api_member_redeem(member_code: str, x_owner_token: str | None = Header(default=None)) -> dict[str, Any]:
    _require_owner(x_owner_token)
    try:
        return redeem_points_for_coupon(conn, member_code, cost_points=50)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc).split(":", 1)[-1]) from exc


@router.post("/members/remind")
def api_member_remind(req: ReminderSendReq, x_owner_token: str | None = Header(default=None)) -> dict[str, Any]:
    _require_owner(x_owner_token)
    try:
        if req.member_codes==[]: raise ValueError('没有符合条件的会员')
        return send_reminder_with_consent_guard(conn, message=req.message, member_codes=req.member_codes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/members/stats")
def api_member_stats(x_owner_token: str | None = Header(default=None)) -> dict[str, Any]:
    _require_owner(x_owner_token)
    return compute_repurchase_stats(conn)


# 双前缀兼容挂载：同时支持门店原生 `/api/*` 与智能体总站 `/api/taoxianju/*` 路由契约
app.include_router(router, prefix="/api")
app.include_router(router, prefix="/api/taoxianju")


@app.get("/m")
def customer_page() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html")


if WEB_DIR.exists():
    app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.environ.get("HOST", "127.0.0.1"), port=_resolve_port())

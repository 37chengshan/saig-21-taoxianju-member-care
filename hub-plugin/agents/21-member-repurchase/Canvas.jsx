import React, { useState, useEffect, useRef } from 'react'
import { KubaiIcon } from '../../src/KubaiIcon'
import './member.css'

// 负向前瞻广告法与食疗功效违禁词红线（允许“第一锅/第一批/第一碗/第一次/第一天/第一步/第一眼/第一位”）
const AD_LAW_BANNED_RE =
  /\u6696\u80c3|养胃|秘制|\u79d8\u5364|最正宗|全网最低|全网最|国家级唯一|纯天然零添加|包治|治愈|保健|返现|好评返|第一(?!锅|批|碗|次|天|步|眼|位)/g

const SAFE_DEFAULT_REMINDER =
  '陶仙居今日第一锅现炒鱼籽肉酱刚出锅，天凉记得按时吃碗热乎拌面。'

export function scanReminderBannedWords(text) {
  const normalized = String(text || '')
    .normalize('NFKC')
    .replace(/[\s\u200b-\u200f\ufeff]+/gu, '')
  return [...new Set(normalized.match(AD_LAW_BANNED_RE) || [])]
}

// 24 位确定性虚拟熟客本机回退种子（精确对齐 SQLite：20 人有消费，12 人消费>=2 次，复购率 = 12/20 = 60.0%）
const NICKNAMES_24 = [
  '街坊陈阿姨', '黎黄陂路张叔', '爱吃面的林同学', '江滩晨跑老周',
  '书店小吴', '咖啡馆阿敏', '写字楼王先生', '退休教师李奶奶',
  '设计工作室阿杰', '老汉口刘师傅', '邻居家赵姐', '大学生小孙',
  '摄影爱好者阿凯', '文创店小郑', '早班公交钱师傅', '画室周老师',
  '社区志愿者冯姐', '跑步群老马', '路过游客小朱', '夜班护士何姑娘',
  '新街坊小沈', '面食控小韩', '隔壁花店杨姐', '午休常客老唐',
]

function buildSeedMembers() {
  const channels = ['wechat_service', 'in_app', 'sms_sim']
  return NICKNAMES_24.map((nickname, idx) => {
    const i = idx + 1
    const code = `TXJ-${1000 + i}`
    const consent = i <= 16
    const unsub = i >= 21
    const orderCount = i <= 4 ? 3 : i <= 12 ? 2 : i <= 20 ? 1 : 0
    const bday = i % 4 === 1 ? '12-18' : `${String((i % 12) + 1).padStart(2, '0')}-15`
    return {
      member_code: code,
      nickname,
      birthday_mmdd: bday,
      points: orderCount * 22,
      consent_notify: consent && !unsub,
      notify_channel: consent && !unsub ? channels[idx % 3] : 'none',
      unsubscribed: unsub,
      order_count: orderCount,
      coupons: bday.startsWith('12-')
        ? [{ id: i, coupon_code: `BDAY-${code}`, title: '生日专享立减券', discount_yuan: 8, min_spend_yuan: 18, status: 'active' }]
        : [],
    }
  })
}

function calcLocalStats(members) {
  const purchasing = members.filter((m) => m.order_count > 0)
  const repeat = purchasing.filter((m) => m.order_count >= 2)
  const rate = purchasing.length ? repeat.length / purchasing.length : 0
  const buckets = { '1次': 0, '2次': 0, '3次及以上': 0 }
  purchasing.forEach((m) => {
    if (m.order_count === 1) buckets['1次']++
    else if (m.order_count === 2) buckets['2次']++
    else buckets['3次及以上']++
  })
  return {
    total_members: members.length,
    active_consent_members: members.filter((m) => m.consent_notify && !m.unsubscribed).length,
    unsubscribed_members: members.filter((m) => m.unsubscribed).length,
    purchasing_members: purchasing.length,
    repeat_members: repeat.length,
    repurchase_rate: rate,
    repurchase_rate_percent: `${(rate * 100).toFixed(1)}%`,
    frequency_buckets: buckets,
  }
}

async function txjFetch(subpath, init = {}) {
  const host = (typeof window !== 'undefined' && window.location?.hostname) || '127.0.0.1'
  const candidates = [
    ...new Set([
      `/api/taoxianju${subpath}`,
      `http://${host}:4191/api/taoxianju${subpath}`,
      `http://127.0.0.1:4191/api/taoxianju${subpath}`,
    ]),
  ]
  let lastErr = null
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
        signal: AbortSignal.timeout(1600),
      })
      if (res.status === 404 && url.startsWith('/api/')) continue
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw Object.assign(new Error(data.detail || `HTTP ${res.status}`), { status: res.status })
      return data
    } catch (e) {
      if (e.status === 400 || e.status === 409) throw e
      lastErr = e
    }
  }
  throw lastErr || new Error('offline')
}

export default function MemberRepurchaseCanvas({ c, change }) {
  const [tab, setTab] = useState('members')
  const [online, setOnline] = useState(false)
  const [members, setMembers] = useState(() => buildSeedMembers())
  const [stats, setStats] = useState(() => calcLocalStats(buildSeedMembers()))
  const [nickInput, setNickInput] = useState('')
  const [bdayInput, setBdayInput] = useState('12-18')
  const [consentInput, setConsentInput] = useState(true)
  const [remindMsg, setRemindMsg] = useState(SAFE_DEFAULT_REMINDER)
  const [redlineAlert, setRedlineAlert] = useState('')
  const [ratePopOpen, setRatePopOpen] = useState(false)
  const [toast, setToast] = useState('')
  const [auditResult, setAuditResult] = useState({
    sent: [],
    blocked: [
      { member_code: 'TXJ-1017', nickname: '社区志愿者冯姐', reason: '未经顾客同意（红线拦截）' },
      { member_code: 'TXJ-1021', nickname: '新街坊小沈', reason: '顾客已退订' },
    ],
  })

  const appliedRef = useRef('')
  const lastSyncSigRef = useRef('')
  const ratePopRef = useRef(null)
  const toastTimerRef = useRef(null)

  function pushToast(msg) {
    if (!msg) return
    clearTimeout(toastTimerRef.current)
    setToast(msg)
    toastTimerRef.current = setTimeout(() => setToast(''), 2600)
  }

  useEffect(() => () => clearTimeout(toastTimerRef.current), [])

  // 60.0% 复购率分子分母轻浮层：支持 Esc 与点击外部关闭
  useEffect(() => {
    if (!ratePopOpen) return
    const onDown = (e) => {
      if (!ratePopRef.current?.contains(e.target)) setRatePopOpen(false)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') setRatePopOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [ratePopOpen])

  const syncLive = async () => {
    try {
      const data = await txjFetch('/members')
      setOnline(true)
      setMembers(data.members)
      setStats(data.stats)
    } catch {
      setOnline(false)
    }
  }

  useEffect(() => {
    syncLive()
  }, [])

  useEffect(() => {
    if (!online) setStats(calcLocalStats(members))
  }, [members, online])

  // 同步 totalMembers 与核心复购指标至 canvasContext（供侧栏角标实时显示）
  useEffect(() => {
    const payload = {
      repurchaseRate: stats.repurchase_rate_percent,
      totalMembers: stats.total_members,
      activeConsentMembers: stats.active_consent_members,
      blockedMembers: stats.total_members - stats.active_consent_members,
    }
    const sig = JSON.stringify(payload)
    if (lastSyncSigRef.current !== sig) {
      lastSyncSigRef.current = sig
      change(payload)
    }
  }, [stats.repurchase_rate_percent, stats.total_members, stats.active_consent_members])

  // 响应 AI 工具调用 update_canvas
  useEffect(() => {
    if (!c?.action || !c?.summaryNote) return
    const sig = JSON.stringify({
      action: c.action,
      summaryNote: c.summaryNote,
      nickname: c.nickname,
      birthdayMmdd: c.birthdayMmdd,
      consentNotify: c.consentNotify,
      memberCode: c.memberCode,
      reminderMessage: c.reminderMessage,
    })
    if (appliedRef.current === sig) return
    appliedRef.current = sig
    pushToast(c.summaryNote)

    if (c.action === 'join_member' && c.nickname) {
      handleJoin(c.nickname, c.birthdayMmdd || '12-18', c.consentNotify ?? false)
    } else if (c.action === 'unsubscribe_member' && c.memberCode) {
      handleToggleConsent(c.memberCode, false)
    } else if (c.action === 'redeem_coupon' && c.memberCode) {
      handleRedeem(c.memberCode)
    } else if (c.action === 'send_reminder') {
      const m = c.reminderMessage || remindMsg
      setRemindMsg(m)
      handleSendReminder(m)
      setTab('guard')
    }
  }, [c?.action, c?.summaryNote, c?.nickname, c?.memberCode, c?.reminderMessage])

  async function handleJoin(nickRaw, bdayRaw, consentFlag) {
    const nickname = String(nickRaw ?? nickInput).trim()
    const birthday_mmdd = String(bdayRaw ?? bdayInput).trim() || '12-18'
    if (!nickname) {
      setRedlineAlert('请先填写街坊称呼（采用虚拟会员编号，免收真实手机号）')
      return
    }
    setRedlineAlert('')
    try {
      const joined = await txjFetch('/members/join', {
        method: 'POST',
        body: JSON.stringify({
          nickname,
          birthday_mmdd,
          consent_notify: consentFlag,
          notify_channel: consentFlag ? 'wechat_service' : 'none',
        }),
      })
      await syncLive()
      pushToast(
        `一步入会完成：${joined.member_code}（${joined.nickname}），赠 20 积分${joined.issued_coupon ? ' + 8元生日券' : ''}`,
      )
    } catch {
      const code = `TXJ-${1001 + members.length}`
      const hasBday = birthday_mmdd.startsWith('12-')
      const newMember = {
        member_code: code,
        nickname,
        birthday_mmdd,
        points: 20,
        consent_notify: !!consentFlag,
        notify_channel: consentFlag ? 'wechat_service' : 'none',
        unsubscribed: false,
        order_count: 0,
        coupons: hasBday
          ? [{ id: Date.now(), coupon_code: `BDAY-${code}`, title: '生日专享立减券', discount_yuan: 8, min_spend_yuan: 18, status: 'active' }]
          : [],
      }
      setMembers((prev) => [newMember, ...prev])
      pushToast(
        `一步入会完成：${code}（${nickname}），赠 20 积分${hasBday ? ' + 8元生日券' : ''}${!consentFlag ? ' · 免打扰已锁定' : ''}`,
      )
    }
    setNickInput('')
  }

  async function handleToggleConsent(memberCode, wantSubscribe) {
    setRedlineAlert('')
    try {
      if (!wantSubscribe) {
        const res = await txjFetch(`/members/${encodeURIComponent(memberCode)}/unsubscribe`, {
          method: 'POST',
        })
        await syncLive()
        pushToast(`一步退订生效：${res.nickname} 后续 0 打扰，原有 ${res.points} 积分保留`)
      } else {
        const res = await txjFetch(`/members/${encodeURIComponent(memberCode)}/resubscribe`, {
          method: 'POST',
          body: JSON.stringify({ notify_channel: 'wechat_service' }),
        })
        await syncLive()
        pushToast(`${res.nickname}（${memberCode}）已主动恢复提醒授权`)
      }
    } catch {
      setMembers((prev) =>
        prev.map((m) =>
          m.member_code === memberCode
            ? {
                ...m,
                consent_notify: wantSubscribe,
                unsubscribed: !wantSubscribe,
                notify_channel: wantSubscribe ? 'wechat_service' : 'none',
              }
            : m,
        ),
      )
      pushToast(
        !wantSubscribe
          ? `一步退订生效：${memberCode} 已置为防骚扰锁定态（积分与有效面券保留）`
          : `${memberCode} 已主动开启提醒授权`,
      )
    }
  }

  async function handleRedeem(memberCode) {
    setRedlineAlert('')
    try {
      const res = await txjFetch(`/members/${encodeURIComponent(memberCode)}/redeem`, {
        method: 'POST',
      })
      await syncLive()
      pushToast(`兑券成功：${memberCode} 扣 50 积分兑得「${res.title}」，余 ${res.remaining_points} 分`)
    } catch (e) {
      if (e.status === 400) {
        setRedlineAlert(`兑券拦截：${e.message}`)
        return
      }
      const target = members.find((m) => m.member_code === memberCode)
      if (!target || target.points < 50) {
        setRedlineAlert(`积分不足（当前 ${target?.points ?? 0} 分，需满 50 积分可兑 5 元立减券）`)
        return
      }
      setMembers((prev) =>
        prev.map((m) =>
          m.member_code === memberCode
            ? {
                ...m,
                points: m.points - 50,
                coupons: [
                  { id: Date.now(), coupon_code: `PTS-${memberCode}`, title: '积分兑换5元立减券', discount_yuan: 5, min_spend_yuan: 15, status: 'active' },
                  ...(m.coupons || []),
                ],
              }
            : m,
        ),
      )
      pushToast(`兑券成功：${memberCode} 扣减 50 积分，已发放 5 元立减券`)
    }
  }

  async function handleSendReminder(customText) {
    const message = String(customText ?? remindMsg).trim()
    if (!message) {
      setRedlineAlert('合规拦截：提醒内容不能为空')
      return
    }
    const localHits = scanReminderBannedWords(message)
    if (localHits.length > 0) {
      setRedlineAlert(
        `合规拦截：检测到广告法或食疗违规词「${localHits.join('、')}」，已阻断发送（支持“第一锅/第一批/第一碗”等平实表达）`,
      )
      return
    }
    setRedlineAlert('')
    try {
      const res = await txjFetch('/members/remind', {
        method: 'POST',
        body: JSON.stringify({ message }),
      })
      setAuditResult({ sent: res.sent || [], blocked: res.blocked || [] })
      pushToast(
        `合规投递完毕：已送达 ${res.sent_count} 位授权熟客，红线拦截 ${res.blocked_count} 位`,
      )
    } catch (e) {
      if (e.status === 400) {
        setRedlineAlert(e.message || '合规拦截：文案未通过广告法红线校验')
        return
      }
      const sent = []
      const blocked = []
      members.forEach((m) => {
        if (m.consent_notify && !m.unsubscribed && m.notify_channel !== 'none') {
          sent.push({ member_code: m.member_code, nickname: m.nickname, channel: m.notify_channel })
        } else {
          blocked.push({
            member_code: m.member_code,
            nickname: m.nickname,
            reason: m.unsubscribed ? '顾客已退订' : '未经顾客同意（红线拦截）',
          })
        }
      })
      setAuditResult({ sent, blocked })
      pushToast(`防骚扰门禁执行完毕：送达 ${sent.length} 人，红线拦截 ${blocked.length} 人`)
    }
  }

  const liveBannedHits = scanReminderBannedWords(remindMsg)
  const buckets = stats.frequency_buckets || { '1次': 0, '2次': 0, '3次及以上': 0 }
  const maxBucket = Math.max(1, ...Object.values(buckets))
  const protectedCount = stats.total_members - stats.active_consent_members

  return (
    <div className="txj21-desk">
      {/* 顶部 44px 门店轻图条 + 彩色图标 */}
      <div className="txj21-store-strip">
        <div className="txj21-store-thumb">
          <img src="/photos/txj-storefront.webp" alt="陶仙居黎黄陂路店招" width={56} height={30} />
          <span className="txj21-store-ai">AI辅助示意</span>
        </div>
        <span className="txj21-store-title">
          <KubaiIcon name="store" size={15} tone="coral" />
          <span>陶仙居 · 街坊熟客复购台</span>
        </span>
        <span className="txj21-store-sub">免手机号入会 · 一步退订保积分 · 广告法与防骚扰双门禁</span>
        <span className="stretch" />
        <small style={{ color: online ? '#15803d' : '#b45309', fontWeight: 600, whiteSpace: 'nowrap' }}>
          {online ? 'SQLite 实时账本' : '本机确定性种子'}
        </small>
      </div>

      {/* 单行紧凑模块切换栏 */}
      <div className="txj21-topbar">
        <div className="txj21-tabs" role="tablist" aria-label="熟客复购工作台模块">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'members'}
            className={`txj21-tab ${tab === 'members' ? 'is-active' : ''}`}
            onClick={() => setTab('members')}
          >
            <KubaiIcon name="gift" size={14} tone="rose" />
            <span>熟客一步入会与兑券 ({stats.total_members})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'guard'}
            className={`txj21-tab ${tab === 'guard' ? 'is-active' : ''}`}
            onClick={() => setTab('guard')}
          >
            <KubaiIcon name="circle-check" size={14} tone="emerald" />
            <span>防骚扰与广告法红线台账 ({protectedCount} 保护中)</span>
          </button>
        </div>
      </div>

      {/* 5 格 KPI 指标条（16px tabular-nums，60.0% 旁附分子分母轻浮层） */}
      <div className="txj21-metrics">
        <div className="txj21-metric" ref={ratePopRef}>
          <span>核心复购率</span>
          <div className="txj21-rate-row">
            <strong className="brand">{stats.repurchase_rate_percent}</strong>
            <button
              type="button"
              className="txj21-rate-btn"
              aria-haspopup="dialog"
              aria-expanded={ratePopOpen}
              title="查看 12 复购 / 20 有消费会员 分子分母明细"
              onClick={() => setRatePopOpen((v) => !v)}
            >
              {stats.repeat_members}/{stats.purchasing_members} ⌄
            </button>
          </div>
          {ratePopOpen && (
            <div className="txj21-rate-popover" role="dialog" aria-label="核心复购率分子分母核算">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <b>
                  {stats.repeat_members} 复购 / {stats.purchasing_members} 有消费会员
                </b>
                <button
                  type="button"
                  className="txj21-rate-btn"
                  aria-label="关闭复购率说明"
                  onClick={() => setRatePopOpen(false)}
                >
                  ×
                </button>
              </div>
              <div style={{ color: '#52525b' }}>
                分子：到店消费 ≥2 次熟客 <b>{stats.repeat_members} 人</b>（2次 {buckets['2次']}人 + ≥3次{' '}
                {buckets['3次及以上']}人）
              </div>
              <div style={{ color: '#52525b' }}>
                分母：有消费记录会员 <b>{stats.purchasing_members} 人</b>（新登记未首单{' '}
                {Math.max(0, stats.total_members - stats.purchasing_members)} 人不计入分母）
              </div>
              <div style={{ fontWeight: 600, color: '#c8102e' }}>
                核算：{stats.repeat_members} ÷ {stats.purchasing_members} ={' '}
                {stats.repurchase_rate_percent}
              </div>
            </div>
          )}
        </div>
        <div className="txj21-metric">
          <span>复购 / 有消费会员</span>
          <strong>
            {stats.repeat_members} / {stats.purchasing_members}
          </strong>
        </div>
        <div className="txj21-metric">
          <span>登记熟客总数</span>
          <strong>{stats.total_members} 人</strong>
        </div>
        <div className="txj21-metric">
          <span>已授权提醒</span>
          <strong className="ok">{stats.active_consent_members} 人</strong>
        </div>
        <div className="txj21-metric">
          <span>未授权/退订拦截</span>
          <strong className="brand">{protectedCount} 人</strong>
        </div>
      </div>

      {/* D8 红线拦截提示条（清晰指出违规原因 + 一键替换为合规平实文案） */}
      {redlineAlert && (
        <div className="txj21-redline-alert" role="alert">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <KubaiIcon name="circle-alert" size={14} tone="rose" />
            <span>{redlineAlert}</span>
          </span>
          <div style={{ display: 'inline-flex', gap: 6 }}>
            <button
              type="button"
              className="txj21-btn-line"
              style={{ height: 25, fontSize: 11.5 }}
              onClick={() => {
                setRemindMsg(SAFE_DEFAULT_REMINDER)
                setRedlineAlert('')
                pushToast('已替换为平实合规提醒文案（含“第一锅”合法量词）')
              }}
            >
              替换为平实文案
            </button>
            <button
              type="button"
              className="txj21-btn-line"
              style={{ height: 25, fontSize: 11.5 }}
              onClick={() => setRedlineAlert('')}
            >
              收起
            </button>
          </div>
        </div>
      )}

      <div className="txj21-body">
        {tab === 'members' ? (
          <>
            <form
              className="txj21-join-strip"
              onSubmit={(e) => {
                e.preventDefault()
                handleJoin(nickInput, bdayInput, consentInput)
              }}
            >
              <strong style={{ whiteSpace: 'nowrap' }}>一步入会：</strong>
              <input
                className="txj21-input"
                style={{ width: 132 }}
                value={nickInput}
                onChange={(e) => setNickInput(e.target.value)}
                placeholder="街坊称呼（免手机号）"
                aria-label="街坊称呼"
              />
              <input
                className="txj21-input"
                style={{ width: 78 }}
                value={bdayInput}
                onChange={(e) => setBdayInput(e.target.value)}
                placeholder="MM-DD"
                aria-label="生日月日"
              />
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 12,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                <input
                  type="checkbox"
                  checked={consentInput}
                  onChange={(e) => setConsentInput(e.target.checked)}
                />
                <span>自愿接收提醒（不勾照常领20分+生日券）</span>
              </label>
              <button type="submit" className="txj21-btn-brand">
                <span>一步登记入会</span>
              </button>
            </form>

            <div className="txj21-buckets">
              {Object.entries(buckets).map(([label, cnt]) => (
                <div key={label} className="txj21-bucket">
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                    <span>到店消费 {label}</span>
                    <strong>{cnt} 人</strong>
                  </div>
                  <div className="txj21-bucket-bar">
                    <i style={{ width: `${Math.round((cnt / maxBucket) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>

            <div className="txj21-subhead">
              <span>熟客名册（一步退订保留积分 · 满 50 分兑 5 元面券）</span>
              <span>
                {stats.repeat_members} 复购 / {stats.purchasing_members} 有消费会员 ={' '}
                {stats.repurchase_rate_percent}
              </span>
            </div>

            <table className="txj21-table">
              <thead>
                <tr>
                  <th>熟客号</th>
                  <th>称呼 / 生日</th>
                  <th className="num">积分 / 有效券</th>
                  <th className="num">消费</th>
                  <th>触达授权开关</th>
                  <th className="num">一步操作</th>
                </tr>
              </thead>
              <tbody>
                {members.slice(0, 16).map((m) => {
                  const activeCoupons = (m.coupons || []).filter(
                    (cp) => cp.status === 'active',
                  ).length
                  const allowed = m.consent_notify && !m.unsubscribed
                  return (
                    <tr key={m.member_code}>
                      <td>
                        <strong>{m.member_code}</strong>
                      </td>
                      <td>
                        {m.nickname} <small>({m.birthday_mmdd})</small>
                      </td>
                      <td className="num">
                        <b>{m.points}</b> 分{activeCoupons > 0 ? <small> · {activeCoupons}券</small> : ''}
                      </td>
                      <td className="num">{m.order_count} 次</td>
                      <td>
                        <span className={`txj21-status ${allowed ? 'ok' : 'blocked'}`}>
                          {allowed ? '已主动授权' : m.unsubscribed ? '已退订锁定' : '未授权拦截'}
                        </span>
                      </td>
                      <td className="num">
                        <div style={{ display: 'inline-flex', gap: 5 }}>
                          <button
                            type="button"
                            className="txj21-btn-line"
                            style={{ height: 26, fontSize: 11.5 }}
                            disabled={m.points < 50}
                            title="50积分兑换5元立减券"
                            onClick={() => handleRedeem(m.member_code)}
                          >
                            50分兑券
                          </button>
                          {allowed ? (
                            <button
                              type="button"
                              className="txj21-btn-line"
                              style={{ height: 26, fontSize: 11.5, color: '#a50d26' }}
                              onClick={() => handleToggleConsent(m.member_code, false)}
                            >
                              一步退订
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="txj21-btn-line"
                              style={{ height: 26, fontSize: 11.5 }}
                              onClick={() => handleToggleConsent(m.member_code, true)}
                            >
                              恢复授权
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </>
        ) : (
          <>
            <div className="txj21-guard-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>防骚扰与广告法违禁词双门禁测试台（HTTP 400 + 数据库级硬拦截）</strong>
                <small style={{ color: liveBannedHits.length ? '#a50d26' : '#15803d', fontWeight: 600 }}>
                  {liveBannedHits.length
                    ? `命中违禁词：${liveBannedHits.join('、')}`
                    : '✓ 0 违禁词（放行“第一锅/第一批/第一碗”）'}
                </small>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'nowrap' }}>
                <input
                  className={`txj21-input ${liveBannedHits.length ? 'is-danger' : ''}`}
                  style={{ flex: 1, minWidth: 0 }}
                  value={remindMsg}
                  onChange={(e) => {
                    setRemindMsg(e.target.value)
                    if (redlineAlert) setRedlineAlert('')
                  }}
                  aria-label="熟客关怀文案"
                />
                <button
                  type="button"
                  className="txj21-btn-brand"
                  onClick={() => handleSendReminder()}
                >
                  <span>核验并发送 →</span>
                </button>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <small style={{ color: '#6e6e77' }}>快捷核验：</small>
                <button
                  type="button"
                  className="txj21-btn-line"
                  style={{ height: 25, fontSize: 11.5 }}
                  onClick={() => {
                    setRemindMsg(SAFE_DEFAULT_REMINDER)
                    setRedlineAlert('')
                  }}
                >
                  填入「第一锅出锅」合法文案
                </button>
                <button
                  type="button"
                  className="txj21-btn-line"
                  style={{ height: 25, fontSize: 11.5, color: '#a50d26' }}
                  onClick={() => {
                    const badSample = '全网最正宗全城第一好吃，到店好评返现2元'
                    setRemindMsg(badSample)
                    handleSendReminder(badSample)
                  }}
                >
                  试填极限/返现违规词验拦截
                </button>
              </div>
            </div>

            <div className="txj21-audit-split">
              <div className="txj21-audit-col">
                <div className="txj21-subhead">
                  <span style={{ color: '#15803d' }}>
                    ✓ 已合规送达（{auditResult.sent.length} 人）
                  </span>
                  <span>均具备明确授权</span>
                </div>
                {auditResult.sent.length === 0 ? (
                  <div style={{ padding: 18, color: '#6e6e77', fontSize: 12 }}>
                    点击上方「核验并发送」查看实时合规投递名单
                  </div>
                ) : (
                  auditResult.sent.map((s) => (
                    <div key={s.member_code} className="txj21-audit-row">
                      <span>
                        <strong>{s.nickname}</strong> <small>({s.member_code})</small>
                      </span>
                      <span className="txj21-status ok">{s.channel}</span>
                    </div>
                  ))
                )}
              </div>

              <div className="txj21-audit-col">
                <div className="txj21-subhead">
                  <span style={{ color: '#a50d26' }}>
                    红线硬拦截台账（{auditResult.blocked.length} 人 · 0 打扰）
                  </span>
                  <span>100% 阻断记录</span>
                </div>
                {auditResult.blocked.map((b) => (
                  <div key={b.member_code} className="txj21-audit-row">
                    <span>
                      <strong>{b.nickname}</strong> <small>({b.member_code})</small>
                    </span>
                    <span className="txj21-status blocked">{b.reason}</span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>

      {toast && (
        <div className="txj21-toast" role="status" aria-live="polite">
          <KubaiIcon name="circle-check" size={14} tone="emerald" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  )
}

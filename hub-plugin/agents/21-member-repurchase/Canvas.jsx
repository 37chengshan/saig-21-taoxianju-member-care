import React, { useState, useEffect, useRef, useMemo } from 'react'
import { KubaiIcon } from '../../src/KubaiIcon'
import './member.css'

// 负向前瞻广告法与食疗功效违禁词红线（允许“第一锅/第一批/第一碗/第一次/第一天/第一步/第一眼/第一位”）
const AD_LAW_BANNED_RE =
  /\u6696\u80c3|养胃|秘制|\u79d8\u5364|最正宗|全网最低|全网最|国家级唯一|纯天然零添加|包治|治愈|保健|返现|好评返|第一(?!锅|批|碗|次|天|步|眼|位)/g

const SAFE_DEFAULT_REMINDER =
  '陶仙居今日第一锅现炒鱼籽肉酱刚出锅，天凉记得按时吃碗热乎拌面。'

const COHORT_SPECS = {
  all_consent: {
    key: 'all_consent',
    label: '已授权熟客',
    coupon: '5元复购立减券',
    estRate: 0.58,
    msg: SAFE_DEFAULT_REMINDER,
    match: () => true,
  },
  bday: {
    key: 'bday',
    label: '12月寿星',
    coupon: '8元生日专享券',
    estRate: 0.72,
    msg: '街坊生日月安康，店内8元生日面券已放入卡包，路过随时来吃碗现拌鱼籽面。',
    match: (m) => String(m.birthday_mmdd || '').startsWith('12-'),
  },
  dormant_1: {
    key: 'dormant_1',
    label: '沉睡首单客',
    coupon: '5元回流满减券',
    estRate: 0.46,
    msg: '好久没见来吃面，今日现炒淡水鱼籽酱已备妥，5元回流券到店直接抵扣。',
    match: (m) => Number(m.order_count) === 1,
  },
  loyal_2plus: {
    key: 'loyal_2plus',
    label: '高频铁粉',
    coupon: '卤蛋加料礼券',
    estRate: 0.68,
    msg: '多谢老街坊常来捧场，今日第一锅鱼籽炸酱与五香卤蛋刚出锅，顺路来尝。',
    match: (m) => Number(m.order_count) >= 2,
  },
}

export function scanReminderBannedWords(text) {
  const normalized = String(text || '')
    .normalize('NFKC')
    .replace(/[\s\u200b-\u200f\ufeff]+/gu, '')
  return [...new Set(normalized.match(AD_LAW_BANNED_RE) || [])]
}

const NICKNAMES_24 = [
  '街坊陈阿姨', '黎黄陂路张叔', '爱吃面的林同学', '江滩晨跑老周',
  '书店小吴', '咖啡馆阿敏', '写字楼王先生', '退休教师李奶奶',
  '设计工作室阿杰', '老汉口刘师傅', '邻居家赵姐', '大学生小孙',
  '摄影爱好者阿凯', '文创店小郑', '早班公交钱师傅', '画室周老师',
  '社区志愿者冯姐', '跑步群老马', '路过游客小朱', '夜班护士何姑娘',
  '新街坊小沈', '面食控小韩', '隔壁花店杨姐', '午休常客老唐',
]

const CHANNEL_LABELS = {
  wechat_service: { text: '微信服务通知', tone: 'sky' },
  in_app: { text: '店内会员卡包', tone: 'emerald' },
  sms_sim: { text: '到店提醒通道', tone: 'amber' },
}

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

function buildInitialAudit(seedMembers) {
  const sent = seedMembers
    .filter((m) => m.consent_notify && !m.unsubscribed && m.notify_channel !== 'none')
    .slice(0, 6)
    .map((m) => ({
      member_code: m.member_code,
      nickname: m.nickname,
      channel: m.notify_channel,
    }))
  const blocked = seedMembers
    .filter((m) => !m.consent_notify || m.unsubscribed)
    .map((m) => ({
      member_code: m.member_code,
      nickname: m.nickname,
      reason: m.unsubscribed ? '顾客已退订' : '未经顾客同意',
    }))
  return { sent, blocked }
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

function parseMmddScore(mmdd) {
  const m = String(mmdd || '').match(/^(\d{1,2})-(\d{1,2})$/)
  return m ? Number(m[1]) * 100 + Number(m[2]) : 9999
}

function memberConsentRank(m) {
  if (m.consent_notify && !m.unsubscribed) return 1
  if (m.unsubscribed) return 2
  return 3
}

function cycleSort(prev, key) {
  if (prev.key !== key || prev.dir === 'none') return { key, dir: 'asc' }
  if (prev.dir === 'asc') return { key, dir: 'desc' }
  return { key: null, dir: 'none' }
}

function stableSort(list, sort, cols) {
  if (!sort.key || sort.dir === 'none') return list
  const spec = cols[sort.key]
  if (!spec) return list
  const sign = sort.dir === 'asc' ? 1 : -1
  return list
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const va = spec.get(a.item)
      const vb = spec.get(b.item)
      let cmp = 0
      if (spec.type === 'number') {
        cmp = (Number(va) || 0) - (Number(vb) || 0)
      } else {
        cmp = String(va ?? '').localeCompare(String(vb ?? ''), 'zh-CN', { numeric: true })
      }
      return cmp !== 0 ? cmp * sign : a.idx - b.idx
    })
    .map((x) => x.item)
}

function SortTh({ label, colKey, sort, onSort, align = 'left' }) {
  const active = sort.key === colKey && sort.dir !== 'none'
  const ariaSort = active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'
  const arrow = active ? (sort.dir === 'asc' ? '↑' : '↓') : '↕'
  return (
    <th
      scope="col"
      tabIndex={0}
      aria-sort={ariaSort}
      className={`txj21-th-sort ${align === 'right' ? 'num' : ''} ${active ? 'is-sorted' : ''}`}
      onClick={() => onSort(colKey)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSort(colKey)
        }
      }}
    >
      <span className="txj21-th-inner">
        <span>{label}</span>
        <span className="txj21-sort-arrow" aria-hidden="true">
          {arrow}
        </span>
      </span>
    </th>
  )
}

const MEMBER_COLS = {
  member_code: { type: 'text', get: (m) => m.member_code },
  nickname: { type: 'text', get: (m) => m.nickname },
  birthday: { type: 'number', get: (m) => parseMmddScore(m.birthday_mmdd) },
  points: { type: 'number', get: (m) => Number(m.points) || 0 },
  order_count: { type: 'number', get: (m) => Number(m.order_count) || 0 },
  status: { type: 'number', get: (m) => memberConsentRank(m) },
  action: { type: 'number', get: (m) => (m.points >= 50 ? 0 : 1) },
}

const AUDIT_COLS = {
  member_code: { type: 'text', get: (r) => r.member_code },
  nickname: { type: 'text', get: (r) => r.nickname },
  outcome: { type: 'number', get: (r) => (r.outcome === 'sent' ? 1 : 2) },
  detail: { type: 'text', get: (r) => r.detailLabel },
}

const PAGE_SIZE = 10

import {ShopGate,shopRequest} from '../../src/ShopGate'
async function txjFetch(path,init){const data=await shopRequest(path,init);return data}

export default function StorePanel(props){return <ShopGate><MemberRepurchaseCanvas {...props}/></ShopGate>}
function MemberRepurchaseCanvas({
  c,
  change,
  patchMeta,
  standalone = false,
  authUser = null,
  onOpenAuth,
}) {
  const [tab, setTab] = useState('members')
  const [online, setOnline] = useState(false)
  const [members, setMembers] = useState([])
  const [stats, setStats] = useState(() => calcLocalStats([]))
  const [cohortKey, setCohortKey] = useState('all_consent')
  const [nickInput, setNickInput] = useState('')
  const [bdayInput, setBdayInput] = useState('12-18')
  const [consentInput, setConsentInput] = useState(false)
  const [remindMsg, setRemindMsg] = useState(SAFE_DEFAULT_REMINDER)
  const [redlineAlert, setRedlineAlert] = useState('')
  const [ratePopOpen, setRatePopOpen] = useState(false)
  const [toast, setToast] = useState('')
  const [auditResult, setAuditResult] = useState({sent:[],blocked:[]})

  const [memberFilter, setMemberFilter] = useState('all')
  const [memberSort, setMemberSort] = useState({ key: null, dir: 'none' })
  const [memberPage, setMemberPage] = useState(1)

  const [auditFilter, setAuditFilter] = useState('all')
  const [auditSort, setAuditSort] = useState({ key: null, dir: 'none' })
  const [auditPage, setAuditPage] = useState(1)

  const appliedRef = useRef('')
  const lastPatchSeqRef = useRef(0)
  const lastSyncSigRef = useRef('')
  const ratePopRef = useRef(null)
  const toastTimerRef = useRef(null)

  function pushToast(msg) {
    if (!msg) return
    clearTimeout(toastTimerRef.current)
    setToast(msg)
    toastTimerRef.current = setTimeout(() => setToast(''), 2400)
  }

  useEffect(() => () => clearTimeout(toastTimerRef.current), [])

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
      setOnline(false);setRedlineAlert('会员信息尚未同步，请重试')
    }
  }

  useEffect(() => {
    syncLive()
  }, [])

  useEffect(() => {
    if (!online) setStats(calcLocalStats(members))
  }, [members, online])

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
      change?.(payload)
    }
  }, [stats.repurchase_rate_percent, stats.total_members, stats.active_consent_members])

  useEffect(() => {
    const applyOne = (p) => {
      if (!p?.action || !p?.summaryNote) return

      if (p.action === 'join_member' && p.nickname) {
        handleJoin(p.nickname, p.birthdayMmdd || '12-18', p.consentNotify ?? false)
        setTab('members')
      } else if (p.action === 'unsubscribe_member' && p.memberCode) {
        handleToggleConsent(p.memberCode, false)
      } else if (p.action === 'redeem_coupon' && p.memberCode) {
        handleRedeem(p.memberCode)
      } else if (p.action === 'send_reminder') {
        const m = p.reminderMessage || remindMsg
        setRemindMsg(m)
        handleSendReminder(m, cohortKey)
        setTab('guard')
      }
    }

    const pendingQueue = Array.isArray(patchMeta?.queue)
      ? patchMeta.queue.filter((item) => item.seq > lastPatchSeqRef.current)
      : []
    if (pendingQueue.length > 0) {
      for (const item of pendingQueue) {
        lastPatchSeqRef.current = item.seq
        applyOne(item.payload)
      }
      return
    }

    // Stored canvas snapshots are not new mutation requests.
  }, [patchMeta?.seq, c?.action, c?.summaryNote, c?.nickname, c?.memberCode, c?.reminderMessage])

  async function handleJoin(nickRaw, bdayRaw, consentFlag) {
    const nickname = String(nickRaw ?? nickInput).trim()
    const birthday_mmdd = String(bdayRaw ?? bdayInput).trim() || '12-18'
    if (!nickname) {
      setRedlineAlert('请填写街坊称呼（免手机号）')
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
      setMemberPage(1)
      pushToast(
        `已入会：${joined.member_code}（${joined.nickname}）+20分${joined.issued_coupon ? ' +8元生日券' : ''}`,
      )
    } catch(e) {setRedlineAlert(e.message||'未能确认入会');return}
    setConsentInput(false)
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
        pushToast(`已退订：${res.nickname} 免打扰生效，${res.points}分保留`)
      } else {
        const res = await txjFetch(`/members/${encodeURIComponent(memberCode)}/resubscribe`, {
          method: 'POST',
          body: JSON.stringify({ notify_channel: 'wechat_service' }),
        })
        await syncLive()
        pushToast(`${res.nickname}（${memberCode}）已开启提醒授权`)
      }
    } catch(e) {setRedlineAlert(e.message||'未能更新授权')}
  }

  async function handleRedeem(memberCode) {
    setRedlineAlert('')
    try {
      const res = await txjFetch(`/members/${encodeURIComponent(memberCode)}/redeem`, {
        method: 'POST',
      })
      await syncLive()
      pushToast(`兑券成功：${memberCode} 兑「${res.title}」，余 ${res.remaining_points}分`)
    } catch (e) {
      if (e.status === 400) {
        setRedlineAlert(`兑券拦截：${e.message}`)
        return
      }
      setRedlineAlert(e.message||'未能确认兑券，请刷新')
    }
  }

  async function handleSendReminder(customText, targetCohort = cohortKey) {
    const message = String(customText ?? remindMsg).trim()
    if (!message) {
      setRedlineAlert('提醒内容不能为空')
      return
    }
    const localHits = scanReminderBannedWords(message)
    if (localHits.length > 0) {
      setRedlineAlert(
        `违规拦截：含禁用词「${localHits.join('、')}」，已阻断发送`,
      )
      return
    }
    setRedlineAlert('')
    const spec = COHORT_SPECS[targetCohort] || COHORT_SPECS.all_consent

    const member_codes=targetCohort==='all_consent'?null:members.filter(m=>spec.match(m)).map(m=>m.member_code)
    if(member_codes?.length===0)return setRedlineAlert('没有符合条件的会员')
    try{
      const result=await txjFetch('/members/remind',{method:'POST',body:JSON.stringify({message,member_codes})})
      setAuditResult({sent:result.sent,blocked:result.blocked});setAuditPage(1)
      pushToast('本地模拟提醒 '+result.sent_count+' 人，拦截 '+result.blocked_count+' 人')
    }catch(e){setRedlineAlert(e.message||'提醒未完成')}
  }

  // 一键快捷唤醒动作：点击立即切换分群并执行合规触达（绝不只填框）
  function triggerQuickWakeup(nextCohortKey, immediateExecute = true) {
    const spec = COHORT_SPECS[nextCohortKey] || COHORT_SPECS.all_consent
    setCohortKey(nextCohortKey)
    setRemindMsg(spec.msg)
    setRedlineAlert('')
    setMemberPage(1)
    if (immediateExecute) {
      handleSendReminder(spec.msg, nextCohortKey)
    }
  }

  const activeSpec = COHORT_SPECS[cohortKey] || COHORT_SPECS.all_consent
  const cohortPool = useMemo(
    () => members.filter((m) => activeSpec.match(m)),
    [members, activeSpec],
  )
  const cohortReachable = useMemo(
    () => cohortPool.filter((m) => m.consent_notify && !m.unsubscribed && m.notify_channel !== 'none'),
    [cohortPool],
  )
  const cohortBlockedCount = cohortPool.length - cohortReachable.length
  const estReturnOrders = Math.max(
    cohortReachable.length > 0 ? 1 : 0,
    Math.round(cohortReachable.length * activeSpec.estRate),
  )

  const liveBannedHits = scanReminderBannedWords(remindMsg)
  const buckets = stats.frequency_buckets || { '1次': 0, '2次': 0, '3次及以上': 0 }
  const protectedCount = stats.total_members - stats.active_consent_members
  const decemberBdayCount = useMemo(
    () => members.filter((m) => String(m.birthday_mmdd || '').startsWith('12-')).length,
    [members],
  )

  const filteredMembers = useMemo(() => {
    const base = cohortKey === 'all_consent' ? members : cohortPool
    if (memberFilter === 'consented') return base.filter((m) => m.consent_notify && !m.unsubscribed)
    if (memberFilter === 'unsub') return base.filter((m) => m.unsubscribed)
    if (memberFilter === 'no_consent') return base.filter((m) => !m.consent_notify && !m.unsubscribed)
    return base
  }, [members, cohortPool, cohortKey, memberFilter])

  const sortedMembers = useMemo(
    () => stableSort(filteredMembers, memberSort, MEMBER_COLS),
    [filteredMembers, memberSort],
  )
  const totalMemberPages = Math.max(1, Math.ceil(sortedMembers.length / PAGE_SIZE))
  const safeMemberPage = Math.min(memberPage, totalMemberPages)
  const pagedMembers = useMemo(
    () => sortedMembers.slice((safeMemberPage - 1) * PAGE_SIZE, safeMemberPage * PAGE_SIZE),
    [sortedMembers, safeMemberPage],
  )

  const unifiedAuditRows = useMemo(() => {
    const sentRows = (auditResult.sent || []).map((s) => {
      const ch = CHANNEL_LABELS[s.channel] || { text: s.channel, tone: 'sky' }
      return {
        key: `sent-${s.member_code}`,
        member_code: s.member_code,
        nickname: s.nickname,
        outcome: 'sent',
        detailLabel: ch.text,
        detailTone: ch.tone,
      }
    })
    const blockedRows = (auditResult.blocked || []).map((b) => {
      const isUnsub = String(b.reason || '').includes('退订')
      return {
        key: `blk-${b.member_code}`,
        member_code: b.member_code,
        nickname: b.nickname,
        outcome: 'blocked',
        detailLabel: b.reason,
        detailTone: isUnsub ? 'neutral' : 'rose',
      }
    })
    const all = [...sentRows, ...blockedRows]
    if (auditFilter === 'sent') return sentRows
    if (auditFilter === 'blocked') return blockedRows
    return all
  }, [auditResult, auditFilter])

  const sortedAudit = useMemo(
    () => stableSort(unifiedAuditRows, auditSort, AUDIT_COLS),
    [unifiedAuditRows, auditSort],
  )
  const totalAuditPages = Math.max(1, Math.ceil(sortedAudit.length / PAGE_SIZE))
  const safeAuditPage = Math.min(auditPage, totalAuditPages)
  const pagedAudit = useMemo(
    () => sortedAudit.slice((safeAuditPage - 1) * PAGE_SIZE, safeAuditPage * PAGE_SIZE),
    [sortedAudit, safeAuditPage],
  )

  const userName = authUser?.displayName || authUser?.username || ''
  const ratePctNum = Math.min(100, Math.round((stats.repurchase_rate || 0) * 100))
  const repeatSharePct = stats.total_members
    ? Math.round((stats.repeat_members / stats.total_members) * 100)
    : 0
  const dormantSharePct = stats.total_members
    ? Math.round(((buckets['1次'] || 0) / stats.total_members) * 100)
    : 0
  const consentSharePct = stats.total_members
    ? Math.round((stats.active_consent_members / stats.total_members) * 100)
    : 0

  return (
    <div className={`txj21-desk ${standalone ? 'is-standalone' : 'is-compact'}`}>
      {standalone ? (
        <header className="txj21-hero-bar">
          <div className="txj21-hero-brand">
            <div className="txj21-store-thumb">
              <img src="/photos/txj-storefront.webp" alt="陶仙居黎黄陂路店招" width={56} height={32} />
              <span className="txj21-store-ai">AI辅助示意</span>
            </div>
            <div className="txj21-brand-meta">
              <div className="txj21-store-title">
                <KubaiIcon name="gift" size={15} tone="coral" />
                <span>陶仙居 · 熟客复购唤醒台</span>
                <small className={`txj21-online-pill ${online ? 'is-online' : 'is-seed'}`}>
                  {online ? '实时会员库' : '免手机号台账'}
                </small>
              </div>
              <div className="txj21-tabs" role="tablist" aria-label="熟客复购工作台模块">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'members'}
                  className={`txj21-tab ${tab === 'members' ? 'is-active' : ''}`}
                  onClick={() => setTab('members')}
                >
                  <KubaiIcon name="gift" size={13} tone="rose" />
                  <span>熟客分层与名录 ({stats.total_members})</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'guard'}
                  className={`txj21-tab ${tab === 'guard' ? 'is-active' : ''}`}
                  onClick={() => setTab('guard')}
                >
                  <KubaiIcon name="circle-check" size={13} tone="emerald" />
                  <span>触达与拦截台账 ({auditResult.sent.length}/{auditResult.blocked.length})</span>
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            className={`txj21-auth-btn ${authUser ? 'is-authed' : ''}`}
            onClick={() => onOpenAuth?.()}
          >
            <KubaiIcon name={authUser ? 'circle-check' : 'award'} size={13} tone={authUser ? 'emerald' : 'coral'} />
            <span>{authUser ? `${userName} · 掌柜已同步` : '登录 / 绑定会员台'}</span>
          </button>
        </header>
      ) : (
        <div className="txj21-topbar">
          <div className="txj21-tabs" role="tablist" aria-label="复购唤醒右栏页签">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'members'}
              className={`txj21-tab ${tab === 'members' ? 'is-active' : ''}`}
              onClick={() => setTab('members')}
            >
              <KubaiIcon name="gift" size={13} tone="rose" />
              <span>会员清单 ({filteredMembers.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'guard'}
              className={`txj21-tab ${tab === 'guard' ? 'is-active' : ''}`}
              onClick={() => setTab('guard')}
            >
              <KubaiIcon name="circle-check" size={13} tone="emerald" />
              <span>拦截台账 ({auditResult.sent.length}/{auditResult.blocked.length})</span>
            </button>
          </div>
          <span className="stretch" />
          <div className="txj21-rate-anchor" ref={!standalone ? ratePopRef : undefined}>
            <button
              type="button"
              className="txj21-rate-pill"
              onClick={() => setRatePopOpen((v) => !v)}
            >
              <span>复购率</span>
              <strong>{stats.repurchase_rate_percent}</strong>
              <small>({stats.repeat_members}/{stats.purchasing_members})</small>
            </button>
            {!standalone && ratePopOpen && (
              <div className="txj21-rate-popover is-right" role="dialog" aria-label="复购率核算">
                <b>{stats.repeat_members} 复购 ÷ {stats.purchasing_members} 有消费 = {stats.repurchase_rate_percent}</b>
                <div className="txj21-pop-muted">
                  2次 {buckets['2次']}人 · ≥3次 {buckets['3次及以上']}人 · 未首单 {Math.max(0, stats.total_members - stats.purchasing_members)}人不计分母
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 独立产品页专属：会员层级大数字视觉卡 + 一键快捷唤醒动作 */}
      {standalone && (
        <>
          <section className="txj21-tier-grid" data-patch-key="summaryNote action">
            <div className="txj21-tier-card" ref={ratePopRef}>
              <div className="txj21-tier-head">
                <span>核心复购率</span>
                <button
                  type="button"
                  className="txj21-rate-btn"
                  onClick={() => setRatePopOpen((v) => !v)}
                >
                  {stats.repeat_members}/{stats.purchasing_members} ⌄
                </button>
              </div>
              <strong className="txj21-tier-num is-brand">{stats.repurchase_rate_percent}</strong>
              <div className="txj21-tier-bar">
                <i className="is-brand" style={{ width: `${ratePctNum}%` }} />
              </div>
              {ratePopOpen && (
                <div className="txj21-rate-popover" role="dialog" aria-label="复购率分子分母核算">
                  <b>{stats.repeat_members} 复购 ÷ {stats.purchasing_members} 有消费会员 = {stats.repurchase_rate_percent}</b>
                  <div className="txj21-pop-muted">
                    2次 {buckets['2次']}人 + ≥3次 {buckets['3次及以上']}人；未首单 {Math.max(0, stats.total_members - stats.purchasing_members)} 人不计分母
                  </div>
                </div>
              )}
            </div>

            <div className="txj21-tier-card">
              <div className="txj21-tier-head">
                <span>高频与活跃层 (≥2次)</span>
                <small>铁粉 {buckets['3次及以上']} · 活跃 {buckets['2次']}</small>
              </div>
              <strong className="txj21-tier-num">{stats.repeat_members} 人</strong>
              <div className="txj21-tier-bar">
                <i className="is-emerald" style={{ width: `${repeatSharePct}%` }} />
              </div>
            </div>

            <div className="txj21-tier-card">
              <div className="txj21-tier-head">
                <span>首单待唤醒 & 12月寿星</span>
                <small>12月寿星 {decemberBdayCount} 人</small>
              </div>
              <strong className="txj21-tier-num">{buckets['1次']} 人</strong>
              <div className="txj21-tier-bar">
                <i className="is-amber" style={{ width: `${dormantSharePct}%` }} />
              </div>
            </div>

            <div className="txj21-tier-card">
              <div className="txj21-tier-head">
                <span>授权可触达 / 免打扰拦截</span>
                <small>退订 {stats.unsubscribed_members} 人保积分</small>
              </div>
              <strong className="txj21-tier-num is-ok">
                {stats.active_consent_members} / {protectedCount}
              </strong>
              <div className="txj21-tier-bar">
                <i className="is-emerald" style={{ width: `${consentSharePct}%` }} />
              </div>
            </div>
          </section>

          <div className="txj21-action-bar" role="toolbar" aria-label="一键快捷唤醒动作">
            <button
              type="button"
              className="txj21-wake-chip"
              onClick={() => triggerQuickWakeup('dormant_1', true)}
            >
              <KubaiIcon name="sparkles" size={12} tone="coral" />
              <span>唤醒沉睡首单客</span>
            </button>
            <button
              type="button"
              className="txj21-wake-chip"
              onClick={() => triggerQuickWakeup('bday', true)}
            >
              <KubaiIcon name="gift" size={12} tone="amber" />
              <span>12月寿星发8元券</span>
            </button>
            <button
              type="button"
              className="txj21-wake-chip"
              onClick={() => triggerQuickWakeup('all_consent', true)}
            >
              <KubaiIcon name="flame" size={12} tone="emerald" />
              <span>第一锅现炒全量触达</span>
            </button>
            <button
              type="button"
              className="txj21-wake-chip is-test"
              onClick={() => {
                const badSample = '全网最正宗全城第一好吃，到店好评返现2元'
                setRemindMsg(badSample)
                handleSendReminder(badSample, cohortKey)
              }}
            >
              <KubaiIcon name="circle-alert" size={12} tone="rose" />
              <span>测极限词拦截</span>
            </button>

            <span className="stretch" />

            <form
              className="txj21-inline-join"
              data-patch-key="nickname birthdayMmdd consentNotify"
              onSubmit={(e) => {
                e.preventDefault()
                handleJoin(nickInput, bdayInput, consentInput)
              }}
            >
              <input
                className="txj21-input"
                style={{ width: 112 }}
                value={nickInput}
                onChange={(e) => setNickInput(e.target.value)}
                placeholder="新熟客称呼"
                aria-label="新熟客称呼"
              />
              <input
                className="txj21-input"
                style={{ width: 64 }}
                value={bdayInput}
                onChange={(e) => setBdayInput(e.target.value)}
                placeholder="MM-DD"
                aria-label="生日月日"
              />
              <label className="txj21-check-lbl">
                <input
                  type="checkbox"
                  checked={consentInput}
                  onChange={(e) => setConsentInput(e.target.checked)}
                />
                <span>授权提醒</span>
              </label>
              <button type="submit" className="txj21-btn-line" style={{ height: 26 }}>
                一步入会
              </button>
            </form>
          </div>
        </>
      )}

      {/* 核心首屏：本次唤醒触达卡（目标分群 + 人数 + 预估回流券 + 频控红线状态） */}
      <section
        className="txj21-campaign-card"
        data-patch-key="reminderMessage summaryNote action"
      >
        <div className="txj21-campaign-top">
          <div className="txj21-cohort-pills" role="group" aria-label="目标唤醒分群">
            {Object.values(COHORT_SPECS).map((sp) => (
              <button
                key={sp.key}
                type="button"
                className={`txj21-cohort-btn ${cohortKey === sp.key ? 'is-on' : ''}`}
                onClick={() => triggerQuickWakeup(sp.key, false)}
              >
                {sp.label}
              </button>
            ))}
          </div>

          <div className="txj21-guard-badges">
            <span className="txj21-freq-badge">频控 ≤1次/7天 · 退订100%阻断</span>
            <span className={`txj21-compliance-badge ${liveBannedHits.length ? 'is-err' : 'is-ok'}`}>
              {liveBannedHits.length
                ? `红线拦截：${liveBannedHits.join('、')}`
                : '✓ 0违禁词'}
            </span>
          </div>
        </div>

        <div className="txj21-campaign-kpis">
          <div className="txj21-ckpi">
            <span>目标分群</span>
            <strong>{activeSpec.label}</strong>
          </div>
          <div className="txj21-ckpi">
            <span>可触达 / 保护拦截</span>
            <strong>
              <b className="is-ok">{cohortReachable.length}</b> / <b className="is-brand">{cohortBlockedCount}</b> 人
            </strong>
          </div>
          <div className="txj21-ckpi">
            <span>配置回流券</span>
            <strong>{activeSpec.coupon}</strong>
          </div>
          <div className="txj21-ckpi">
            <span>预估回流核销</span>
            <strong className="is-ok">≈ {estReturnOrders} 单</strong>
          </div>
        </div>

        <div className="txj21-campaign-send">
          <input
            className={`txj21-input txj21-msg-input ${liveBannedHits.length ? 'is-danger' : ''}`}
            value={remindMsg}
            onChange={(e) => {
              setRemindMsg(e.target.value)
              if (redlineAlert) setRedlineAlert('')
            }}
            aria-label="本次唤醒触达文案"
            placeholder="仅发给已授权熟客的平实提醒…"
          />
          <button
            type="button"
            className="txj21-btn-brand"
            onClick={() => handleSendReminder(remindMsg, cohortKey)}
          >
            <span>立即触达 ({cohortReachable.length}人) →</span>
          </button>
        </div>
      </section>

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
              style={{ height: 24, fontSize: 11 }}
              onClick={() => {
                setRemindMsg(activeSpec.msg)
                setRedlineAlert('')
                pushToast('已恢复平实合规文案')
              }}
            >
              恢复合规文案
            </button>
            <button
              type="button"
              className="txj21-btn-line"
              style={{ height: 24, fontSize: 11 }}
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
            <div className="txj21-subhead">
              <span>
                {cohortKey === 'all_consent' ? '熟客名录' : `${activeSpec.label}分群`}（{filteredMembers.length} 人）
              </span>
              <div className="txj21-filter-pills" role="group" aria-label="授权状态筛选">
                {[
                  ['all', `全部 (${cohortPool.length})`],
                  ['consented', `已授权 (${cohortReachable.length})`],
                  ['unsub', `已退订`],
                  ['no_consent', `未授权`],
                ].map(([fk, fl]) => (
                  <button
                    key={fk}
                    type="button"
                    className={`txj21-filter-chip ${memberFilter === fk ? 'is-on' : ''}`}
                    onClick={() => {
                      setMemberFilter(fk)
                      setMemberPage(1)
                    }}
                  >
                    {fl}
                  </button>
                ))}
              </div>
            </div>

            <div className="txj21-table-wrap">
              <table className="txj21-table" data-patch-key="memberCode nickname birthdayMmdd consentNotify action">
                <thead>
                  <tr>
                    <SortTh
                      label="熟客号"
                      colKey="member_code"
                      sort={memberSort}
                      onSort={(k) => {
                        setMemberSort((p) => cycleSort(p, k))
                        setMemberPage(1)
                      }}
                    />
                    <SortTh
                      label="街坊称呼"
                      colKey="nickname"
                      sort={memberSort}
                      onSort={(k) => {
                        setMemberSort((p) => cycleSort(p, k))
                        setMemberPage(1)
                      }}
                    />
                    <SortTh
                      label="生日"
                      colKey="birthday"
                      sort={memberSort}
                      onSort={(k) => {
                        setMemberSort((p) => cycleSort(p, k))
                        setMemberPage(1)
                      }}
                    />
                    <SortTh
                      label="积分"
                      colKey="points"
                      sort={memberSort}
                      onSort={(k) => {
                        setMemberSort((p) => cycleSort(p, k))
                        setMemberPage(1)
                      }}
                      align="right"
                    />
                    <SortTh
                      label="次数"
                      colKey="order_count"
                      sort={memberSort}
                      onSort={(k) => {
                        setMemberSort((p) => cycleSort(p, k))
                        setMemberPage(1)
                      }}
                      align="right"
                    />
                    <SortTh
                      label="触达状态"
                      colKey="status"
                      sort={memberSort}
                      onSort={(k) => {
                        setMemberSort((p) => cycleSort(p, k))
                        setMemberPage(1)
                      }}
                    />
                    <SortTh
                      label="操作"
                      colKey="action"
                      sort={memberSort}
                      onSort={(k) => {
                        setMemberSort((p) => cycleSort(p, k))
                        setMemberPage(1)
                      }}
                      align="right"
                    />
                  </tr>
                </thead>
                <tbody>
                  {pagedMembers.map((m) => {
                    const activeCoupons = (m.coupons || []).filter(
                      (cp) => cp.status === 'active',
                    ).length
                    const allowed = m.consent_notify && !m.unsubscribed
                    const statusCls = allowed ? 'ok' : m.unsubscribed ? 'neutral' : 'blocked'
                    const statusTxt = allowed ? '已授权' : m.unsubscribed ? '已退订' : '未授权'
                    return (
                      <tr key={m.member_code}>
                        <td>
                          <strong className="txj21-mono">{m.member_code}</strong>
                        </td>
                        <td>{m.nickname}</td>
                        <td className="txj21-mono">{m.birthday_mmdd}</td>
                        <td className="num">
                          <b>{m.points}</b>分
                          {activeCoupons > 0 && (
                            <span className="txj21-coupon-tag">{activeCoupons}券</span>
                          )}
                        </td>
                        <td className="num">{m.order_count}次</td>
                        <td>
                          <span className={`txj21-status ${statusCls}`}>{statusTxt}</span>
                        </td>
                        <td className="num">
                          <div style={{ display: 'inline-flex', gap: 5 }}>
                            <button
                              type="button"
                              className="txj21-btn-line"
                              style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                              disabled={m.points < 50}
                              title="满50分兑5元券"
                              onClick={() => handleRedeem(m.member_code)}
                            >
                              兑5元券
                            </button>
                            {allowed ? (
                              <button
                                type="button"
                                className="txj21-btn-line is-danger"
                                style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                                onClick={() => handleToggleConsent(m.member_code, false)}
                              >
                                退订
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="txj21-btn-line"
                                style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                                onClick={() => handleToggleConsent(m.member_code, true)}
                              >
                                授权
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {totalMemberPages > 1 && (
              <div className="txj21-pager">
                <span>
                  共 {sortedMembers.length} 人 · 第 {safeMemberPage}/{totalMemberPages} 页
                </span>
                <div style={{ display: 'inline-flex', gap: 6 }}>
                  <button
                    type="button"
                    className="txj21-btn-line"
                    style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                    disabled={safeMemberPage <= 1}
                    onClick={() => setMemberPage((p) => Math.max(1, p - 1))}
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    className="txj21-btn-line"
                    style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                    disabled={safeMemberPage >= totalMemberPages}
                    onClick={() => setMemberPage((p) => Math.min(totalMemberPages, p + 1))}
                  >
                    下一页
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="txj21-subhead">
              <span>
                最近一次唤醒投递台账（送达 {auditResult.sent.length} · 拦截 {auditResult.blocked.length}）
              </span>
              <div className="txj21-filter-pills" role="group" aria-label="投递结果筛选">
                {[
                  ['all', `全部 (${auditResult.sent.length + auditResult.blocked.length})`],
                  ['sent', `模拟记录 (${auditResult.sent.length})`],
                  ['blocked', `已拦截 (${auditResult.blocked.length})`],
                ].map(([fk, fl]) => (
                  <button
                    key={fk}
                    type="button"
                    className={`txj21-filter-chip ${auditFilter === fk ? 'is-on' : ''}`}
                    onClick={() => {
                      setAuditFilter(fk)
                      setAuditPage(1)
                    }}
                  >
                    {fl}
                  </button>
                ))}
              </div>
            </div>

            <div className="txj21-table-wrap">
              <table className="txj21-table">
                <thead>
                  <tr>
                    <SortTh
                      label="熟客号"
                      colKey="member_code"
                      sort={auditSort}
                      onSort={(k) => {
                        setAuditSort((p) => cycleSort(p, k))
                        setAuditPage(1)
                      }}
                    />
                    <SortTh
                      label="街坊称呼"
                      colKey="nickname"
                      sort={auditSort}
                      onSort={(k) => {
                        setAuditSort((p) => cycleSort(p, k))
                        setAuditPage(1)
                      }}
                    />
                    <SortTh
                      label="投递结果"
                      colKey="outcome"
                      sort={auditSort}
                      onSort={(k) => {
                        setAuditSort((p) => cycleSort(p, k))
                        setAuditPage(1)
                      }}
                    />
                    <SortTh
                      label="通道 / 拦截依据"
                      colKey="detail"
                      sort={auditSort}
                      onSort={(k) => {
                        setAuditSort((p) => cycleSort(p, k))
                        setAuditPage(1)
                      }}
                    />
                  </tr>
                </thead>
                <tbody>
                  {pagedAudit.map((row) => (
                    <tr key={row.key}>
                      <td>
                        <strong className="txj21-mono">{row.member_code}</strong>
                      </td>
                      <td>{row.nickname}</td>
                      <td>
                        <span className={`txj21-status ${row.outcome === 'sent' ? 'ok' : 'blocked'}`}>
                          {row.outcome === 'sent' ? '✓ 模拟记录' : '已拦截'}
                        </span>
                      </td>
                      <td>
                        <span className={`txj21-tag ${row.detailTone}`}>{row.detailLabel}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalAuditPages > 1 && (
              <div className="txj21-pager">
                <span>
                  共 {sortedAudit.length} 条 · 第 {safeAuditPage}/{totalAuditPages} 页
                </span>
                <div style={{ display: 'inline-flex', gap: 6 }}>
                  <button
                    type="button"
                    className="txj21-btn-line"
                    style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                    disabled={safeAuditPage <= 1}
                    onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    className="txj21-btn-line"
                    style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                    disabled={safeAuditPage >= totalAuditPages}
                    onClick={() => setAuditPage((p) => Math.min(totalAuditPages, p + 1))}
                  >
                    下一页
                  </button>
                </div>
              </div>
            )}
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

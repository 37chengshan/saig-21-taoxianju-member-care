const isMobileRoute =
  location.pathname === "/m" || new URLSearchParams(location.search).get("view") === "mobile";

const params = new URLSearchParams(location.search);
const rawTable = params.get("table") || "A03";
const THEME_STORAGE_KEY = "txj-4191-theme";

const PAGE_META = {
  overview: { title: "今日经营总览" },
  kitchen: { title: "后厨实时接单队列" },
  menu: { title: "菜单改价与售罄" },
  ledger: { title: "语音记账与备料" },
  members: { title: "熟客会员管理" },
};

const TAB_ALIASES = {
  bookkeeping: "ledger",
  member: "members",
  order: "menu",
};

const state = {
  activeTab: "overview",
  sidebarCollapsed: localStorage.getItem("txj_sb_collapsed") === "1",
  orderPreviewOpen: false,
  ovSalesMode: "dishes", // "dishes" | "tables"
  qrTable: "A03",
  menu: [],
  orders: [],
  kitchenFilter: "all",
  kitchenPage: 1,
  kitchenPageSize: 5,
  cart: new Map(), // item_id -> qty
  recommendedBundle: [],
  selectedTastes: new Set(),
  diningMode: "dine_in",
  tableNo: rawTable.startsWith("堂食") ? rawTable : `堂食${rawTable}`,
  ownerToken: isMobileRoute?'':sessionStorage.getItem('txj_session')||'',
  currentOwnerUser: localStorage.getItem("txj_owner_user") || "owner_tao",
  ledgerReport: null,
  ledgerEntries: [],
  ledgerFilter: "all",
  ledgerPage: 1,
  ledgerPageSize: 6,
  members: [],
  memberFilter: "all",
  memberSearch: "",
  memberPage: 1,
  memberPageSize: 6,
  sorts: {
    menu: { key: "", dir: "none", type: "text" },
    ledger: { key: "", dir: "none", type: "text" },
    members: { key: "", dir: "none", type: "text" },
  },
  notifyLogs: [],
  selectedMemberCode: "TXJ-1001",
  stats: null,
  lastShoppingText: "",
  cardFlipped: false,

};

// 8 道菜 100% 真实高清照片映射
const DISH_PHOTOS = {
  "TXJ-01": { src: "/photos/txj-noodle-close.webp", ai: true },
  "TXJ-02": { src: "/photos/txj-noodle-top.webp", ai: true },
  "TXJ-03": { src: "/photos/txj-dish-03.webp", ai: true },
  "TXJ-04": { src: "/photos/txj-dish-04.webp", ai: true },
  "TXJ-05": { src: "/photos/txj-dish-05.webp", ai: true },
  "TXJ-06": { src: "/photos/txj-sides.webp", ai: true },
  "TXJ-07": { src: "/photos/txj-dish-06.webp", ai: true },
  "TXJ-08": { src: "/photos/txj-dish-07.webp?v=r11", ai: true },
};

function renderDishPhoto(it, compact = false) {
  const meta = DISH_PHOTOS[it.code] || DISH_PHOTOS["TXJ-01"];
  if (compact) {
    return `<span class="admin-dish-thumb">
      <img src="${meta.src}" alt="${escHtml(it.title)}" loading="lazy" />
    </span>`;
  }
  return `<img class="dish-photo" src="${meta.src}" alt="${escHtml(it.title)}" width="76" height="76" />${
    meta.ai ? `<span class="ai-photo-tag">AI 生成</span>` : ""
  }`;
}

function getDishBadge(it) {
  const tags = Array.isArray(it.tags) ? it.tags : [];
  if (tags.includes("招牌")) return { cls: "tag-sig", text: "招牌" };
  if (Number(it.spicy) > 0) return { cls: "tag-amber", text: "微辣" };
  if (tags.includes("老人友好")) return { cls: "tag-mild", text: "不辣" };
  if (String(it.category || "").includes("汤饮")) return { cls: "tag-slate", text: "鲜汤" };
  return { cls: "tag-slate", text: "现拌" };
}

function formatCompactDishSub(it) {
  const cleanSpec = String(it.spec || "常规份").split("（")[0].trim();
  const tags = (Array.isArray(it.tags) ? it.tags : [])
    .filter((t) => !["招牌", "不辣", "老人友好"].includes(t))
    .slice(0, 2);
  if (tags.length) return `${cleanSpec} · ${tags.join(" · ")}`;
  return cleanSpec;
}

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const fmtMoney = (v) => {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return "¥0.00";
  const abs = Math.abs(n);
  return abs < 0.005 ? "¥0.00" : `${n < 0 ? "-" : ""}¥${abs.toFixed(2)}`;
};
const fmtMoneyInt = (v) => {
  const n = Math.round(Number(v || 0));
  if (!Number.isFinite(n) || n === 0) return "¥0";
  return `${n < 0 ? "-" : ""}¥${Math.abs(n)}`;
};
const escHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ==================== 纯原生 ISO/IEC 18004 QR V3-L 矢量二维码生成器（#FFFFFF 静区） ====================
function buildQrSvg(text) {
  const bytes = Array.from(new TextEncoder().encode(String(text || ""))).slice(0, 53);
  const N = 29;
  const DATA_CW = 55;
  const ECC_CW = 15;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  bytes.forEach((b) => pushBits(b, 8));
  pushBits(0, Math.min(4, DATA_CW * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }
  let padIdx = 0;
  while (data.length < DATA_CW) data.push(padIdx++ % 2 === 0 ? 0xec : 0x11);

  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
  const gfMul = (a, b) => (a && b ? exp[log[a] + log[b]] : 0);

  let gen = [1];
  for (let i = 0; i < ECC_CW; i++) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], exp[i]);
    }
    gen = next;
  }
  const ecc = new Array(ECC_CW).fill(0);
  for (const b of data) {
    const factor = b ^ ecc.shift();
    ecc.push(0);
    for (let j = 0; j < ECC_CW; j++) ecc[j] ^= gfMul(gen[j + 1], factor);
  }
  const codewords = [...data, ...ecc];

  const mat = Array.from({ length: N }, () => new Int8Array(N).fill(-1));
  const setFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || rr >= N || cc < 0 || cc >= N) continue;
        const on =
          (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
          (c >= 0 && c <= 6 && (r === 0 || r === 6)) ||
          (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        mat[rr][cc] = on ? 1 : 0;
      }
    }
  };
  setFinder(0, 0);
  setFinder(0, N - 7);
  setFinder(N - 7, 0);
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      mat[22 + r][22 + c] = Math.max(Math.abs(r), Math.abs(c)) !== 1 ? 1 : 0;
    }
  }
  for (let i = 8; i < N - 8; i++) {
    if (mat[6][i] === -1) mat[6][i] = i % 2 === 0 ? 1 : 0;
    if (mat[i][6] === -1) mat[i][6] = i % 2 === 0 ? 1 : 0;
  }
  mat[N - 8][8] = 1;
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      if (mat[8][i] === -1) mat[8][i] = 0;
      if (mat[i][8] === -1) mat[i][8] = 0;
    }
  }
  for (let i = 0; i < 8; i++) {
    if (mat[8][N - 1 - i] === -1) mat[8][N - 1 - i] = 0;
    if (mat[N - 1 - i][8] === -1) mat[N - 1 - i][8] = 0;
  }
  const used = mat.map((row) => Int8Array.from(row, (v) => (v !== -1 ? 1 : 0)));

  const stream = [];
  codewords.forEach((cw) => {
    for (let i = 7; i >= 0; i--) stream.push((cw >> i) & 1);
  });
  let bitIdx = 0;
  let upward = true;
  for (let col = N - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < N; step++) {
      const r = upward ? N - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!used[r][c]) {
          const bit = bitIdx < stream.length ? stream[bitIdx++] : 0;
          mat[r][c] = (r + c) % 2 === 0 ? bit ^ 1 : bit;
        }
      }
    }
    upward = !upward;
  }

  const fmt = 0x77c4;
  const p1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const p2 = [
    [N - 1, 8], [N - 2, 8], [N - 3, 8], [N - 4, 8], [N - 5, 8], [N - 6, 8], [N - 7, 8],
    [8, N - 8], [8, N - 7], [8, N - 6], [8, N - 5], [8, N - 4], [8, N - 3], [8, N - 2], [8, N - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const b = (fmt >> (14 - i)) & 1;
    mat[p1[i][0]][p1[i][1]] = b;
    mat[p2[i][0]][p2[i][1]] = b;
  }

  let d = "";
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (mat[r][c] === 1) d += `M${c + 1},${r + 1}h1v1h-1z`;
    }
  }
  return `<svg viewBox="0 0 ${N + 2} ${N + 2}" width="60" height="60" shape-rendering="crispEdges" role="img" aria-label="${escHtml(
    text
  )} 二维码"><rect width="${N + 2}" height="${N + 2}" fill="#FFFFFF"/><path d="${d}" fill="#0B1017"/></svg>`;
}

function renderTableQr() {
  const host = document.getElementById("ov-table-qr");
  const openLink = document.getElementById("qr-open-link");
  if (!host) return;
  const tbl = state.qrTable || "A03";
  const targetPath = `/m?table=${encodeURIComponent(tbl)}`;
  const fullUrl = `${location.origin}${targetPath}`;
  host.innerHTML = buildQrSvg(fullUrl);
  if (openLink) openLink.href = targetPath;
}

document.getElementById("qr-table-select")?.addEventListener("change", (e) => {
  state.qrTable = e.target.value || "A03";
  renderTableQr();
});

// ==================== 后台 3 张管理表格通用三态稳定排序 ====================
function stableSortAdminRows(entries, sortSpec, getVal) {
  if (!sortSpec || sortSpec.dir === "none" || !sortSpec.key) return entries;
  const dirMul = sortSpec.dir === "asc" ? 1 : -1;
  const isNum = sortSpec.type === "num";
  return [...entries].sort((a, b) => {
    const va = getVal(a.row, sortSpec.key);
    const vb = getVal(b.row, sortSpec.key);
    let cmp = 0;
    if (isNum) {
      const na = Number(va ?? 0);
      const nb = Number(vb ?? 0);
      cmp = (Number.isFinite(na) ? na : 0) - (Number.isFinite(nb) ? nb : 0);
    } else {
      cmp = String(va ?? "").localeCompare(String(vb ?? ""), "zh-CN", { numeric: true });
    }
    if (cmp !== 0) return cmp * dirMul;
    return a.origIdx - b.origIdx;
  });
}

function syncAdminSortHeaders(tableKey) {
  const table = document.querySelector(`table[data-sort-table="${tableKey}"]`);
  if (!table) return;
  const spec = state.sorts[tableKey] || { key: "", dir: "none" };
  table.querySelectorAll("th.th-sortable").forEach((th) => {
    const active = spec.dir !== "none" && th.dataset.sortKey === spec.key;
    th.setAttribute("aria-sort", active ? (spec.dir === "asc" ? "ascending" : "descending") : "none");
    const arrow = th.querySelector(".sort-arrow");
    if (arrow) arrow.textContent = active ? (spec.dir === "asc" ? "↑" : "↓") : "↕";
  });
}

if (!isMobileRoute) {
  document.addEventListener("click", (e) => {
    const th = e.target.closest("th.th-sortable");
    if (!th) return;
    const table = th.closest("table[data-sort-table]");
    if (!table) return;
    const tableKey = table.dataset.sortTable;
    const key = th.dataset.sortKey;
    const type = th.dataset.sortType || "text";
    if (!tableKey || !key || !state.sorts[tableKey]) return;

    const cur = state.sorts[tableKey];
    let nextDir = "asc";
    if (cur.key === key) {
      nextDir = cur.dir === "none" ? "asc" : cur.dir === "asc" ? "desc" : "none";
    }
    state.sorts[tableKey] = { key: nextDir === "none" ? "" : key, dir: nextDir, type };
    syncAdminSortHeaders(tableKey);

    if (tableKey === "menu") {
      renderMenu();
    } else if (tableKey === "ledger") {
      state.ledgerPage = 1;
      renderLedgerTable();
    } else if (tableKey === "members") {
      state.memberPage = 1;
      renderMemberTable();
    }
  });
}

let toastTimer = null;
const menuSyncChannel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("txj_menu_sync") : null;
menuSyncChannel?.addEventListener("message", () => {
  loadMenu().catch(() => {});
});

function showToast(msg, action = null) {
  const host = document.getElementById("toast-host");
  if (!host) return;
  clearTimeout(toastTimer);
  host.innerHTML = "";
  const el = document.createElement("div");
  el.className = "toast";
  const textSpan = document.createElement("span");
  textSpan.textContent = msg;
  el.appendChild(textSpan);
  if (action && action.label && typeof action.onClick === "function") {
    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "toast-undo-btn";
    undoBtn.setAttribute("data-toast-undo", "1");
    undoBtn.textContent = action.label;
    let pending = false;
    undoBtn.addEventListener("click", async () => {
      if (pending) return;
      pending = true;
      undoBtn.disabled = true;
      clearTimeout(toastTimer);
      el.remove();
      await action.onClick();
    });
    el.appendChild(undoBtn);
  }
  host.appendChild(el);
  toastTimer = setTimeout(() => el.remove(), action ? 5200 : 2600);
}

function showError(msg) {
  const textEl = document.getElementById("error-text");
  const banner = document.getElementById("error-banner");
  if (textEl) textEl.textContent = msg;
  if (banner) banner.hidden = false;
}

document.getElementById("btn-close-error")?.addEventListener("click", () => {
  const banner = document.getElementById("error-banner");
  if (banner) banner.hidden = true;
});

async function api(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (!isMobileRoute && state.ownerToken) headers['X-Owner-Token'] = state.ownerToken;
  if (isMobileRoute && localStorage.getItem('txj_guest') && url.startsWith('/api/')) headers['X-Guest']=localStorage.getItem('txj_guest');
  const track=opts.method && opts.method!=='GET' ? window.startTask(url.includes('bookkeeping')?'提交账目':url.includes('login')?'验证账号':url.includes('members')?'提交会员操作':url.includes('orders')?'提交订单':'保存菜单','读取回执') : null;
  let res;
  try{res=await fetch(url,{...opts,headers});if(res.ok)track?.();else track?.(true)}catch(error){track?.(true);showError('网络中断，请核对记录');throw error}
  if (!res.ok) {
    if(res.status===401 && !isMobileRoute && state.ownerToken)lockShop();
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    const msg = err.detail || "操作未成功，请稍后再试";
    if (!opts.silentError) showError(msg);
    throw new Error(msg);
  }
  const banner = document.getElementById("error-banner");
  if (banner) banner.hidden = true;
  try{const result=await res.json();track?.();return result}catch(error){track?.(true);throw error}
}

// ==================== 通用真实分页渲染器 ====================
function renderPager(containerEl, page, totalPages, totalItems, unitLabel, onPage) {
  if (!containerEl) return;
  const safeTotal = Math.max(1, totalPages);
  const cur = Math.min(Math.max(1, page), safeTotal);
  const nums = [];
  if (safeTotal <= 6) {
    for (let i = 1; i <= safeTotal; i++) nums.push(i);
  } else {
    const start = Math.max(1, cur - 1);
    const end = Math.min(safeTotal, cur + 1);
    nums.push(1);
    if (start > 2) nums.push("…");
    for (let i = start; i <= end; i++) {
      if (i !== 1 && i !== safeTotal) nums.push(i);
    }
    if (end < safeTotal - 1) nums.push("…");
    nums.push(safeTotal);
  }

  containerEl.innerHTML = `
    <span class="pager-info">第 ${cur} / ${safeTotal} 页 · 共 ${totalItems} ${unitLabel}</span>
    <div class="pager-controls">
      <button type="button" class="pager-btn" data-page="${cur - 1}" ${cur <= 1 ? "disabled" : ""}>上一页</button>
      ${nums
        .map((n) =>
          n === "…"
            ? `<span class="muted-sm">…</span>`
            : `<button type="button" class="pager-btn ${n === cur ? "active" : ""}" data-page="${n}">${n}</button>`
        )
        .join("")}
      <button type="button" class="pager-btn" data-page="${cur + 1}" ${cur >= safeTotal ? "disabled" : ""}>下一页</button>
    </div>
  `;

  containerEl.querySelectorAll("button[data-page]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = Number(btn.dataset.page);
      if (target >= 1 && target <= safeTotal && target !== cur) {
        onPage(target);
      }
    });
  });
}

// ==================== 桌面侧栏折叠（220 ↔ 52px，⌘B，图标 X 0px 漂移） ====================
function setSidebarCollapsed(collapsed, save = true) {
  state.sidebarCollapsed = Boolean(collapsed);
  const shell = document.getElementById("app-shell");
  document.documentElement.classList.remove("sb-init-collapsed");
  shell?.classList.toggle("is-collapsed", state.sidebarCollapsed);
  const toggleBtn = document.getElementById("btn-sb-toggle");
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", String(!state.sidebarCollapsed));
    toggleBtn.title = state.sidebarCollapsed ? "展开侧边栏 (⌘B)" : "收起侧边栏 (⌘B)";
    const lbl = toggleBtn.querySelector(".sb-label");
    if (lbl) lbl.textContent = state.sidebarCollapsed ? "展开侧栏" : "收起侧栏";
  }
  if (save) {
    localStorage.setItem("txj_sb_collapsed", state.sidebarCollapsed ? "1" : "0");
  }
}

if (!isMobileRoute) {
  setSidebarCollapsed(state.sidebarCollapsed, false);
  document.getElementById("btn-sb-toggle")?.addEventListener("click", () => {
    setSidebarCollapsed(!state.sidebarCollapsed, true);
  });
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
      e.preventDefault();
      setSidebarCollapsed(!state.sidebarCollapsed, true);
    }
  });
}

// ==================== 5 大独立页面导航与 URL ?tab= 同步 ====================
const tableLabelEl = document.getElementById("table-label");
if (tableLabelEl) tableLabelEl.textContent = `堂食 · ${rawTable.replace(/^堂食\s*/, "")} 桌`;

function updateOrderPreviewVisibility() {
  if (isMobileRoute) return;
  const orderPanel = document.getElementById("panel-order");
  const toggleBtn = document.getElementById("btn-toggle-order-preview");
  const show = state.activeTab === "menu" && state.orderPreviewOpen;
  orderPanel?.classList.toggle("preview-active", show);
  if (toggleBtn) {
    toggleBtn.classList.toggle("active-toggle", show);
    toggleBtn.setAttribute("aria-pressed", String(show));
    toggleBtn.textContent = show ? "收起 A03 预览" : "预览 A03 点单";
  }
}

function setActiveTab(rawTab, updateUrl = true) {
  if (isMobileRoute) {
    document.querySelectorAll(".panel").forEach((p) => {
      p.classList.toggle("active", p.id === "panel-order");
    });
    return;
  }
  const normalized = TAB_ALIASES[rawTab] || rawTab;
  let tabName = PAGE_META[normalized] ? normalized : "overview";
  if(!isMobileRoute&&!state.ownerToken&&tabName!=='ledger'){state.returnAfterLogin=tabName;tabName='ledger';}
  state.activeTab = tabName;
  if (rawTab === "order") state.orderPreviewOpen = true;

  document.querySelectorAll(".sb-nav .sb-item[data-tab]").forEach((b) => {
    const on = b.dataset.tab === tabName;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  document.querySelectorAll(".panel").forEach((p) => {
    p.classList.toggle("active", p.id === `panel-${tabName}`);
  });

  const meta = PAGE_META[tabName];
  const titleEl = document.getElementById("page-title");
  if (titleEl) titleEl.textContent = meta.title;

  updateOrderPreviewVisibility();

  if (updateUrl) {
    const u = new URL(window.location.href);
    u.searchParams.set("tab", tabName);
    window.history.replaceState(null, "", u.toString());
  }

  if (tabName === "members" && state.stats) {
    requestAnimationFrame(() => drawRepurchaseChart(state.stats));
  }
  if (tabName === "ledger" && state.ledgerReport?.weekly?.daily_series) {
    requestAnimationFrame(() => drawWeeklyChart(state.ledgerReport.weekly.daily_series));
  }
  if (tabName === "overview") {
    renderOverview();
  }
}

if (isMobileRoute) {
  setActiveTab("order", false);
} else {
  setActiveTab(params.get("tab") || "overview", false);
}

document.querySelectorAll(".sb-nav .sb-item[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => setActiveTab(btn.dataset.tab, true));
});

document.querySelectorAll("[data-goto-tab]").forEach((btn) => {
  btn.addEventListener("click", () => setActiveTab(btn.dataset.gotoTab, true));
});

document.getElementById("btn-toggle-order-preview")?.addEventListener("click", () => {
  state.orderPreviewOpen = !state.orderPreviewOpen;
  updateOrderPreviewVisibility();
});

// 顶栏「智能搭配 / 设置」按需展开抽屉
function setHeadPopover(kind, open) {
  const settingsPanel = document.getElementById("mobile-settings-panel");
  const assistPanel = document.getElementById("mobile-assist-panel");
  const settingsBtn = document.getElementById("btn-toggle-settings");
  const assistBtn = document.getElementById("btn-toggle-assist");
  const openSettings = kind === "settings" ? open : false;
  const openAssist = kind === "assist" ? open : false;
  if (settingsPanel) settingsPanel.hidden = !openSettings;
  if (assistPanel) assistPanel.hidden = !openAssist;
  settingsBtn?.classList.toggle("is-open", openSettings);
  settingsBtn?.setAttribute("aria-expanded", String(openSettings));
  assistBtn?.classList.toggle("is-open", openAssist);
  assistBtn?.setAttribute("aria-expanded", String(openAssist));
}
document.getElementById("btn-toggle-settings")?.addEventListener("click", () => {
  const panel = document.getElementById("mobile-settings-panel");
  setHeadPopover("settings", panel ? panel.hidden : false);
});
document.getElementById("btn-toggle-assist")?.addEventListener("click", () => {
  const panel = document.getElementById("mobile-assist-panel");
  setHeadPopover("assist", panel ? panel.hidden : false);
});
document.getElementById("btn-close-settings")?.addEventListener("click", () => setHeadPopover("settings", false));
document.getElementById("btn-close-assist")?.addEventListener("click", () => setHeadPopover("assist", false));

// ==================== 长辈大字版（严格仅作用于 #panel-order） ====================
function setElderMode(active, silent = false) {
  const shell = document.getElementById("app-shell");
  shell?.classList.toggle("elder-mode", active);
  ["btn-elder-mode", "btn-elder-mode-top"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.toggle("active-toggle", active);
      el.setAttribute("aria-pressed", String(active));
    }
  });
  if (!active) localStorage.removeItem("txj_elder_mode");
  if (!silent) showToast(active ? "已开启长辈大字版" : "已恢复标准字号");
}

if (params.get("elder") === "1") {
  setElderMode(true, true);
} else {
  localStorage.removeItem("txj_elder_mode");
}

["btn-elder-mode", "btn-elder-mode-top"].forEach((id) => {
  document.getElementById(id)?.addEventListener("click", () => {
    const next = !document.getElementById("app-shell").classList.contains("elder-mode");
    setElderMode(next);
  });
});

document.querySelectorAll("button[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.diningMode = btn.dataset.mode;
    if (tableLabelEl) tableLabelEl.textContent = state.diningMode === 'takeout' ? '打包自取' : '堂食 · ' + rawTable.replace(/^堂食\s*/, '') + ' 桌';
    document.querySelectorAll("button[data-mode]").forEach((b) => b.classList.remove("active-toggle"));
    btn.classList.add("active-toggle");
  });
});

function speakCart() {
  const parts = [];
  let sumCents = 0;
  state.cart.forEach((qty, id) => {
    const it = state.menu.find((m) => m.id === id);
    if (it && qty > 0) {
      parts.push(`${qty}份${it.title}`);
      sumCents += it.price_cents * qty;
    }
  });
  const text = parts.length
    ? `您已点${parts.join("，")}，合计${(sumCents / 100).toFixed(0)}元`
    : "尚未点选餐品";
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN";
    window.speechSynthesis.speak(u);
  }
  showToast(`播报：${text}`);
}

document.getElementById("btn-speak-cart")?.addEventListener("click", speakCart);
document.getElementById("btn-dock-speak")?.addEventListener("click", speakCart);

document.querySelectorAll(".taste-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const t = chip.dataset.taste;
    if (t === '免辣' || t === '微辣') {
      const other = t === '免辣' ? '微辣' : '免辣';
      state.selectedTastes.delete(other);
      document.querySelector('[data-taste="' + other + '"]').classList.remove('is-on');
    }
    if (state.selectedTastes.has(t)) state.selectedTastes.delete(t);
    else state.selectedTastes.add(t);
    chip.classList.toggle("is-on", state.selectedTastes.has(t));
  });
});

const step = isMobileRoute ? params.get('page') : null;
const menuLink = '/m?table=' + encodeURIComponent(rawTable);
const receiptKey = 'txj-receipt:' + state.tableNo;
if (step==='checkout' || step==='order') {
  document.documentElement.dataset.step=step;
  document.getElementById('step-head').hidden=false;
  document.getElementById('menu-back').href=menuLink;
  document.title = document.getElementById('step-title').textContent = step==='order'?'订单详情':'确认订单';
}
window.addEventListener('pageshow',e=>{ if(isMobileRoute && e.persisted) location.reload(); });
function openCheckout(){
  if (!state.cart.size) return showToast('先选一道菜吧');
  persistCart();
  location.assign(menuLink+'&page=checkout');
}
function showReceipt(){
  if(step!=='order')return;
  const box=document.getElementById('order-detail');
  box.hidden=false;
  let saved;
  try {saved=JSON.parse(sessionStorage.getItem(receiptKey))} catch {}
  const order=state.orders.find(o=>o.order_no===saved?.order_no)||saved;
  if(!order){box.textContent='暂无订单，请返回点单';return;}
  if(box.dataset.status===order.status) return;
  box.dataset.status=order.status;
  const stages=['待接单','制作中','已出餐'];
  const index=['pending','processing','completed'].indexOf(order.status);
  box.innerHTML='<div class="receipt-head"><span class="receipt-check">✓</span><h2>下单成功</h2><p>'+ (order.dining_mode==='takeout'?'打包自取 · 订单尾号':'堂食 · 桌号')+'</p><strong>'+escHtml(order.dining_mode==='takeout'?order.order_no.slice(-4):order.table_no.replace(/^堂食/,''))+'</strong><p>'+escHtml(order.order_no)+'</p></div><div class="receipt-track">'+stages.map((label,i)=>'<span class="'+(i<=index?'reached':'')+'">'+label+'</span>').join('')+'</div>'+order.lines.map(l=>'<div class="cart-row">'+renderDishPhoto(l,true)+'<span>'+escHtml(l.title)+' × '+l.qty+'</span><b>'+fmtMoney(l.line_cents/100)+'</b></div>').join('')+'<p>'+escHtml(order.taste_note||'')+'</p>'+(order.discount_cents?'<p>优惠 −'+fmtMoney(order.discount_cents/100)+'</p>':'')+'<div class="cart-total-row">合计 <strong>'+fmtMoney(order.total_cents/100)+'</strong></div><a class="btn-brand-line" href="'+menuLink+'">继续点单 →</a>';
}
const draftKey = 'txj-cart:' + state.tableNo;
let menuReady = false;
function persistCart() {
  if (!isMobileRoute || !menuReady || step==='order') return;
  try {
    if (!state.cart.size) sessionStorage.removeItem(draftKey);
    else sessionStorage.setItem(draftKey, JSON.stringify({items:[...state.cart], mode:state.diningMode, tastes:[...state.selectedTastes], note:document.getElementById('taste-note').value, at:Date.now()}));
  } catch {}
}
function restoreCart() {
  if (!isMobileRoute) return;
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey));
    if (!draft || Date.now()-draft.at > 30*60000) return;
    for (const [id,qty] of draft.items) {
      if (Number.isSafeInteger(qty) && qty>0 && state.menu.some(it=>it.id===id && !it.sold_out)) state.cart.set(id,qty);
    }
    if (!state.cart.size) return;
    if (draft.mode==='takeout') document.querySelector('[data-mode="takeout"]').click();
    document.querySelectorAll('.taste-chip').forEach(btn=>{if(draft.tastes.includes(btn.dataset.taste)) btn.click()});
    document.getElementById('taste-note').value = draft.note || '';
  } catch {}
}
document.getElementById('taste-note').addEventListener('input',persistCart);
document.addEventListener('click',e=>{
  if (e.target.closest('.taste-chip,[data-mode]')) persistCart();

});
document.getElementById('btn-toggle-drawer').addEventListener('click',openCheckout);


function pulseCartFeedback(dishId) {
  if (reducedMotion) return;
  const targets = [
    document.getElementById("dock-qty"),
    document.getElementById("dock-total"),
    document.getElementById("cart-count"),
    dishId != null ? document.querySelector(`[data-dish-qty="${dishId}"]`) : null,
  ].filter(Boolean);
  targets.forEach((el) => {
    el.classList.remove("is-bumping");
    void el.offsetWidth;
    el.classList.add("is-bumping");
  });
}

function pulseCartLanding() {
  if (reducedMotion) return;
  const targets = [
    document.getElementById("dock-qty"),
    document.getElementById("dock-total"),
    document.getElementById("cart-count"),
  ].filter(Boolean);
  targets.forEach((el) => {
    el.classList.remove("is-bumping");
    void el.offsetWidth;
    el.classList.add("is-bumping");
  });
}

// 真实二次贝塞尔抛物线飞进购物车动画 + 落袋回弹
function flyToCart(sourceBtn, dish) {
  if (reducedMotion || !sourceBtn) {
    pulseCartFeedback(dish?.id ?? null);
    return;
  }
  const sr = sourceBtn.getBoundingClientRect();
  if (!sr.width && !sr.height) {
    pulseCartFeedback(dish?.id ?? null);
    return;
  }
  const x0 = sr.left + sr.width * 0.5;
  const y0 = sr.top + sr.height * 0.5;

  const candidates = isMobileRoute
    ? [document.getElementById("dock-qty"), document.getElementById("mobile-dock")]
    : [document.getElementById("cart-count"), document.getElementById("cart-drawer"), document.getElementById("dock-qty")];

  let targetRect = null;
  for (const el of candidates) {
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      targetRect = r;
      break;
    }
  }
  const x2 = targetRect ? targetRect.left + targetRect.width * 0.5 : window.innerWidth - 40;
  const y2 = targetRect ? targetRect.top + targetRect.height * 0.5 : window.innerHeight - 36;

  const cx = (x0 + x2) * 0.5;
  const cy = Math.min(y0, y2) - 92;

  const orb = document.createElement("div");
  orb.className = "fly-cart-orb";
  orb.setAttribute("aria-hidden", "true");
  const photo = dish && DISH_PHOTOS[dish.code] ? DISH_PHOTOS[dish.code].src : "";
  if (photo) {
    orb.innerHTML = `<img src="${photo}" alt="" />`;
  } else {
    orb.textContent = "+1";
  }
  orb.style.transform = `translate3d(${(x0 - 13).toFixed(2)}px, ${(y0 - 13).toFixed(2)}px, 0) scale(1)`;
  orb.style.opacity = "1";
  document.body.appendChild(orb);

  const duration = 420;
  const t0 = performance.now();

  function step(now) {
    const t = Math.min(1, (now - t0) / duration);
    const inv = 1 - t;
    const x = inv * inv * x0 + 2 * inv * t * cx + t * t * x2;
    const y = inv * inv * y0 + 2 * inv * t * cy + t * t * y2;
    const scale = t < 0.25 ? 1.0 + (t / 0.25) * 0.15 : 1.15 - ((t - 0.25) / 0.75) * 0.71;
    const opacity = t > 0.85 ? 1 - ((t - 0.85) / 0.15) * 0.35 : 1;

    orb.style.transform = `translate3d(${(x - 13).toFixed(2)}px, ${(y - 13).toFixed(2)}px, 0) scale(${scale.toFixed(3)})`;
    orb.style.opacity = opacity.toFixed(3);

    if (t < 1) {
      requestAnimationFrame(step);
    } else {
      orb.remove();
      pulseCartLanding();
    }
  }
  requestAnimationFrame(step);
}

// ==================== 明暗双主题切换（Light / Dark · txj-4191-theme · 跨页签 storage 秒同步） ====================
function syncThemeButtons(mode) {
  const isDark = mode === "dark";
  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(isDark));
    btn.setAttribute("aria-label", isDark ? "切换至浅色主题" : "切换至深色主题");
  });
}

function applyTheme(nextTheme, persist = true) {
  const mode = nextTheme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = mode;
  syncThemeButtons(mode);
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
      localStorage.removeItem("txj_theme");
    } catch (_) {}
    try {
      const u = new URL(window.location.href);
      if (u.searchParams.has("theme")) {
        u.searchParams.delete("theme");
        window.history.replaceState(null, "", u.toString());
      }
    } catch (_) {}
  }
  if (state.ledgerReport?.weekly?.daily_series) {
    drawWeeklyChart(state.ledgerReport.weekly.daily_series);
  }
  if (state.stats) {
    drawRepurchaseChart(state.stats);
  }
  renderOverview();
}

syncThemeButtons(document.documentElement.dataset.theme === "dark" ? "dark" : "light");

document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    applyTheme(cur === "dark" ? "light" : "dark", true);
  });
});

window.addEventListener("storage", (e) => {
  if (e.key === THEME_STORAGE_KEY && (e.newValue === "dark" || e.newValue === "light")) {
    applyTheme(e.newValue, false);
  }
});

// ==================== 原生 SVG 图表悬浮精确金额提示器 ====================
const chartTooltipEl = document.getElementById("ov-chart-tooltip");

function bindSvgTooltip(containerId) {
  const box = document.getElementById(containerId);
  if (!box || !chartTooltipEl) return;
  box.addEventListener("pointermove", (e) => {
    const hit = e.target.closest("[data-tip]");
    if (!hit) {
      chartTooltipEl.hidden = true;
      return;
    }
    chartTooltipEl.textContent = hit.dataset.tip || "";
    chartTooltipEl.hidden = false;
    const tw = chartTooltipEl.offsetWidth || 200;
    const th = chartTooltipEl.offsetHeight || 28;
    const left = Math.min(window.innerWidth - tw - 12, Math.max(12, e.clientX + 12));
    const top = Math.max(12, e.clientY - th - 10);
    chartTooltipEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  });
  box.addEventListener("pointerleave", () => {
    chartTooltipEl.hidden = true;
  });
}
bindSvgTooltip("ov-trend-chart");
bindSvgTooltip("ov-sales-chart");

// ==================== 页面 1：今日经营总览 · 双原生 SVG 实时联动图表 ====================
function renderOverviewTrendSvg() {
  const host = document.getElementById("ov-trend-chart");
  if (!host) return;

  const expCats = state.ledgerReport?.weekly?.expense_categories || [];
  const expCatPill = document.getElementById("ov-exp-cat-pill");
  if (expCatPill) {
    if (expCats.length) {
      expCatPill.textContent = expCats
        .slice(0, 2)
        .map((c) => `${String(c.category || "").slice(0, 2)} ${fmtMoneyInt(c.amount_yuan)}`)
        .join(" · ");
    } else {
      expCatPill.textContent = "近7日";
    }
  }

  const series = state.ledgerReport?.weekly?.daily_series || [];
  const liveOrderSum = state.orders.reduce((a, o) => a + Number(o.total_yuan || 0), 0);
  const rows = series.length
    ? series.slice(-7).map((d) => {
        const inc = Number(d.income_yuan || 0);
        const exp = Number(d.expense_yuan || 0);
        const net = d.net_yuan !== undefined ? Number(d.net_yuan) : inc - exp;
        return { label: String(d.date || "").slice(5), fullDate: String(d.date || ""), inc, exp, net };
      })
    : [
        { label: "D-6", fullDate: "D-6", inc: 0, exp: 0, net: 0 },
        { label: "D-5", fullDate: "D-5", inc: 0, exp: 0, net: 0 },
        { label: "D-4", fullDate: "D-4", inc: 0, exp: 0, net: 0 },
        { label: "D-3", fullDate: "D-3", inc: 0, exp: 0, net: 0 },
        { label: "D-2", fullDate: "D-2", inc: 0, exp: 0, net: 0 },
        { label: "D-1", fullDate: "D-1", inc: 0, exp: 0, net: 0 },
        { label: "今日", fullDate: "今日", inc: liveOrderSum, exp: 0, net: liveOrderSum },
      ];

  const isDark = document.documentElement.dataset.theme === "dark";
  const gridCol = isDark ? "#2C343E" : "#E5E7EB";
  const hoverCol = isDark ? "rgba(239, 242, 247, 0.055)" : "rgba(16, 24, 40, 0.04)";
  const textCol = isDark ? "#A9B2BE" : "#667085";
  const incCol = isDark ? "#34D399" : "#15803D";
  const expCol = isDark ? "#F87171" : "#B91C1C";
  const netCol = isDark ? "#FBBF24" : "#B45309";
  const dotBg = isDark ? "#171E27" : "#FFFFFF";

  const W = 560;
  const H = 172;
  const padL = 42;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(200, ...rows.map((r) => Math.max(r.inc, r.exp, Math.abs(r.net)))) * 1.14;
  const step = plotW / Math.max(1, rows.length);
  const bw = Math.max(10, Math.min(18, step * 0.26));

  const gridLines = [0, 0.5, 1]
    .map((t) => {
      const y = (padT + plotH * (1 - t)).toFixed(1);
      const val = Math.round(maxVal * t);
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${gridCol}" stroke-width="1"/>
        <text x="${padL - 6}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" font-size="11" fill="${textCol}">${val}</text>`;
    })
    .join("");

  const netPts = rows.map((r, i) => {
    const cx = padL + i * step + step * 0.5;
    const clampedNet = Math.max(0, r.net);
    const ny = padT + plotH - (clampedNet / maxVal) * plotH;
    return { cx, ny, r };
  });

  const polylinePoints = netPts.map((p) => `${p.cx.toFixed(1)},${p.ny.toFixed(1)}`).join(" ");

  const groups = rows
    .map((r, i) => {
      const x0 = padL + i * step;
      const cx = x0 + step * 0.5;
      const ih = Math.max(3, (r.inc / maxVal) * plotH);
      const eh = Math.max(3, (r.exp / maxVal) * plotH);
      const iy = (padT + plotH - ih).toFixed(1);
      const ey = (padT + plotH - eh).toFixed(1);
      const tip = `${r.fullDate || r.label} · 营收 ${fmtMoney(r.inc)} · 支出 ${fmtMoney(r.exp)} · 净利 ${fmtMoney(r.net)}`;
      return `<g class="svg-hit-group" data-tip="${escHtml(tip)}">
        <rect class="svg-hover-band" x="${(x0 + 2).toFixed(1)}" y="${padT}" width="${(step - 4).toFixed(1)}" height="${plotH}" rx="4" fill="${hoverCol}"/>
        <rect x="${(cx - bw - 1.5).toFixed(1)}" y="${iy}" width="${bw.toFixed(1)}" height="${ih.toFixed(1)}" rx="2.5" fill="${incCol}" opacity="0.9"><title>${escHtml(tip)}</title></rect>
        <rect x="${(cx + 1.5).toFixed(1)}" y="${ey}" width="${bw.toFixed(1)}" height="${eh.toFixed(1)}" rx="2.5" fill="${expCol}" opacity="0.86"><title>${escHtml(tip)}</title></rect>
        <text x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="11" fill="${textCol}">${escHtml(r.label)}</text>
      </g>`;
    })
    .join("");

  const netNodes = netPts
    .map(
      (p) =>
        `<circle cx="${p.cx.toFixed(1)}" cy="${p.ny.toFixed(1)}" r="3.2" fill="${dotBg}" stroke="${netCol}" stroke-width="2" pointer-events="none"/>`
    )
    .join("");

  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="560" height="${H}" role="img" aria-label="近7日收支与净利走势柱线图">
    ${gridLines}
    ${groups}
    <polyline points="${polylinePoints}" fill="none" stroke="${netCol}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" pointer-events="none"/>
    ${netNodes}
  </svg>`;
}

function renderOverviewSalesSvg() {
  const host = document.getElementById("ov-sales-chart");
  if (!host) return;

  const isDark = document.documentElement.dataset.theme === "dark";
  const trackCol = isDark ? "#1D2530" : "#F2F4F7";
  const hoverCol = isDark ? "rgba(239, 242, 247, 0.055)" : "rgba(16, 24, 40, 0.04)";
  const inkCol = isDark ? "#EFF2F7" : "#18181B";
  const mutedCol = isDark ? "#A9B2BE" : "#667085";
  const brandCol = isDark ? "#FB7185" : "#B91C1C";
  const okCol = isDark ? "#34D399" : "#15803D";
  const amberCol = isDark ? "#FBBF24" : "#B45309";

  let items = [];
  if (state.ovSalesMode === "tables") {
    const byTable = new Map();
    state.orders.forEach((o) => {
      const raw = o.dining_mode === "takeout" ? "打包外带" : String(o.table_no || "A01").replace(/^堂食\s*/, "").trim();
      const key = o.dining_mode === "takeout" ? "打包外带" : `${raw} 桌`;
      const prev = byTable.get(key) || { count: 0, yuan: 0 };
      prev.count += 1;
      prev.yuan += Number(o.total_yuan || 0);
      byTable.set(key, prev);
    });
    items = [...byTable.entries()]
      .sort((a, b) => b[1].count - a[1].count || b[1].yuan - a[1].yuan)
      .slice(0, 6)
      .map(([name, st], idx) => ({
        name,
        val: st.count,
        isZero: st.count <= 0,
        rightText: `${st.count} 单 · ${fmtMoneyInt(st.yuan)}`,
        dotCol: idx === 0 ? brandCol : okCol,
        barCol: idx === 0 ? brandCol : idx === 1 ? amberCol : okCol,
        tip: `${name} · 累计 ${st.count} 单 · 实收 ${fmtMoney(st.yuan)}`,
      }));
  } else {
    const qtyMap = new Map();
    const revMap = new Map();
    state.orders.forEach((o) => {
      (o.lines || []).forEach((l) => {
        const k = l.title;
        const q = Number(l.qty || 1);
        const lineYuan = l.line_cents !== undefined ? Number(l.line_cents) / 100 : q * (Number(l.price_cents || 0) / 100);
        qtyMap.set(k, (qtyMap.get(k) || 0) + q);
        revMap.set(k, (revMap.get(k) || 0) + lineYuan);
      });
    });
    items = [...state.menu]
      .map((m) => {
        const sold = qtyMap.get(m.title) || 0;
        const rev = revMap.get(m.title) || 0;
        return { m, sold, rev };
      })
      .sort((a, b) => b.sold - a.sold || Number(b.m.price_yuan) - Number(a.m.price_yuan))
      .slice(0, 6)
      .map(({ m, sold, rev }, idx) => {
        const isZero = sold <= 0;
        return {
          name: m.title.length > 7 ? m.title.slice(0, 7) : m.title,
          val: isZero ? 0 : sold,
          isZero,
          rightText: `${sold} 份 · ${fmtMoneyInt(rev)}`,
          dotCol: m.sold_out ? brandCol : isZero ? mutedCol : okCol,
          barCol: m.sold_out || isZero ? mutedCol : idx === 0 ? brandCol : m.spicy > 0 ? amberCol : okCol,
          tip: `${m.title} · 已售 ${sold} 份 · 营业额 ${fmtMoney(rev)} · ${m.sold_out ? "今日售罄" : "在售 (" + fmtMoney(m.price_yuan) + ")"}`,
        };
      });
  }

  if (!items.length) {
    host.innerHTML = `<div class="state-box">暂无菜品与订单统计数据</div>`;
    return;
  }

  const W = 560;
  const H = 172;
  const labelX = 18;
  const barX = 128;
  const barMaxW = 316;
  const rightX = W - 10;
  const rowH = 26;
  const topY = 10;
  const maxVal = Math.max(1, ...items.map((x) => x.val));

  const rowsSvg = items
    .map((it, i) => {
      const y = topY + i * rowH;
      const cy = y + 13;
      const w = it.val > 0 ? Math.max(8, (it.val / maxVal) * barMaxW) : 0;
      const nameCol = it.isZero ? mutedCol : inkCol;
      return `<g class="svg-hit-group" data-tip="${escHtml(it.tip)}">
        <rect class="svg-hover-band" x="2" y="${y}" width="${W - 4}" height="${rowH - 2}" rx="4" fill="${hoverCol}"/>
        <circle cx="9" cy="${cy}" r="3.2" fill="${it.dotCol}"/>
        <text x="${labelX}" y="${cy + 4}" font-size="11.5" fill="${nameCol}">${escHtml(it.name)}</text>
        <rect x="${barX}" y="${cy - 5}" width="${barMaxW}" height="10" rx="4" fill="${trackCol}"><title>${escHtml(it.tip)}</title></rect>
        ${w > 0 ? `<rect x="${barX}" y="${cy - 5}" width="${w.toFixed(1)}" height="10" rx="4" fill="${it.barCol}" opacity="0.88"><title>${escHtml(it.tip)}</title></rect>` : ""}
        <text x="${rightX}" y="${cy + 4}" text-anchor="end" font-size="11" fill="${mutedCol}">${escHtml(it.rightText)}</text>
      </g>`;
    })
    .join("");

  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="560" height="${H}" role="img" aria-label="在售菜品销量与桌台点单分布条形图">${rowsSvg}</svg>`;
}

document.querySelectorAll("#ov-sales-mode [data-ov-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.ovSalesMode = btn.dataset.ovMode || "dishes";
    document.querySelectorAll("#ov-sales-mode [data-ov-mode]").forEach((b) => b.classList.toggle("active", b === btn));
    renderOverviewSalesSvg();
  });
});

function renderOverview() {
  if (isMobileRoute) return;

  const totalOrders = state.orders.length;
  const dineInCnt = state.orders.filter((o) => o.dining_mode !== "takeout").length;
  const takeoutCnt = totalOrders - dineInCnt;
  const pendingCnt = state.orders.filter((o) => o.status === "pending").length;
  const procCnt = state.orders.filter((o) => o.status === "processing").length;
  const activeKitchen = pendingCnt + procCnt;

  const ordersRev = state.orders.reduce((acc, o) => acc + Number(o.total_yuan || 0), 0);
  const ledgerRev = Number(state.ledgerReport?.daily?.income_yuan || 0);
  const displayRev = ledgerRev > 0 ? ledgerRev : ordersRev;

  const revEl = document.getElementById("ov-revenue");
  const revPill = document.getElementById("ov-revenue-pill");
  if (revEl) revEl.textContent = fmtMoney(displayRev);
  if (revPill) revPill.textContent = ledgerRev > 0 ? `扫码 ${fmtMoney(ordersRev)}` : "实时";

  const ordEl = document.getElementById("ov-orders");
  const ordSub = document.getElementById("ov-orders-sub");
  if (ordEl) ordEl.textContent = String(totalOrders);
  if (ordSub) ordSub.textContent = `堂食 ${dineInCnt} · 打包 ${takeoutCnt}`;

  const pendEl = document.getElementById("ov-pending");
  const pendSub = document.getElementById("ov-pending-sub");
  if (pendEl) pendEl.textContent = String(activeKitchen);
  if (pendSub) pendSub.textContent = `待接 ${pendingCnt} · 制作 ${procCnt}`;

  const sbBadge = document.getElementById("sb-kitchen-count");
  const sbDot = document.getElementById("sb-kitchen-dot");
  if (sbBadge) {
    sbBadge.textContent = String(activeKitchen);
    sbBadge.hidden = activeKitchen === 0;
  }
  if (sbDot) sbDot.hidden = activeKitchen === 0;

  if (state.stats) {
    const repEl = document.getElementById("ov-repurchase");
    const repSub = document.getElementById("ov-repurchase-sub");
    if (repEl) repEl.textContent = state.stats.repurchase_rate_percent || "0%";
    if (repSub) repSub.textContent = `${state.stats.repeat_members}/${state.stats.purchasing_members} 人`;
  }

  renderOverviewTrendSvg();
  renderOverviewSalesSvg();
  renderTableQr();

  const dishGrid = document.getElementById("ov-hot-dishes");
  if (dishGrid) {
    const qtyByTitle = new Map();
    state.orders.forEach((o) => {
      (o.lines || []).forEach((l) => {
        qtyByTitle.set(l.title, (qtyByTitle.get(l.title) || 0) + Number(l.qty || 1));
      });
    });
    const maxScore = Math.max(1, ...state.menu.map((m, idx) => qtyByTitle.get(m.title) || 8 - idx));
    dishGrid.innerHTML = state.menu
      .map((it, idx) => {
        const sold = qtyByTitle.get(it.title) || 0;
        const pct = Math.max(20, Math.round(((sold || 8 - idx) / maxScore) * 100));
        return `<div class="ov-dish-item">
          ${renderDishPhoto(it, true)}
          <div class="ov-dish-meta">
            <div class="ov-dish-name">${escHtml(it.title)}</div>
            <div class="ov-dish-line">
              <strong class="brand-ink">${fmtMoney(it.price_yuan)}</strong>
              <span class="${it.sold_out ? "brand-ink" : "ok-ink"}">${it.sold_out ? "售罄" : "在售"}</span>
              ${sold > 0 ? `<span class="muted-sm">×${sold}</span>` : ""}
            </div>
            <div class="ov-dish-bar-track"><div class="ov-dish-bar-fill" style="width:${pct}%"></div></div>
          </div>
        </div>`;
      })
      .join("");
  }

  const recentBox = document.getElementById("ov-recent-orders");
  if (recentBox) {
    const statusMap = { pending: "待接单", processing: "制作中", completed: "已出餐" };
    const latest = state.orders.slice(0, 4);
    if (!latest.length) {
      recentBox.innerHTML = `<div class="state-box">暂无实时订单</div>`;
    } else {
      recentBox.innerHTML = latest
        .map((o) => {
          const stCls = o.status === "pending" ? "brand-ink" : o.status === "completed" ? "ok-ink" : "amber-ink";
          const summary = (o.lines || []).map((l) => `${l.title} ×${l.qty}`).join("、");
          return `<div class="ov-order-row">
            <div class="ov-order-left">
              <div class="ov-order-title">${escHtml(o.order_no)} · ${escHtml(o.dining_mode === "takeout" ? "打包" : o.table_no)}</div>
              <div class="ov-order-desc">${escHtml(summary)}${o.taste_note ? `（${escHtml(o.taste_note)}）` : ""}</div>
            </div>
            <div class="ov-order-right">
              <div class="${stCls}">${statusMap[o.status] || o.status}</div>
              <div class="muted-sm">${fmtMoney(o.total_yuan)}</div>
            </div>
          </div>`;
        })
        .join("");
    }
  }
}

async function recordVoiceAndOfferUndo(txt, jumpToLedger = false) {
  if (!state.ownerToken) { setActiveTab('ledger',true); throw Error('请先解锁账本'); }
  const weather = document.getElementById("prep-weather")?.value || "降温";
  const res = await api("/api/bookkeeping/voice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: txt, weather }),
  });
  const createdIds = (res.entries || res.saved_entries || []).map((e) => e.id).filter(Boolean);
  state.ledgerPage = 1;
  await refreshBookkeeping();
  if (jumpToLedger) setActiveTab("ledger", true);

  showToast(
    `已入账 ${res.parsed_count} 笔流水`,
    createdIds.length
      ? {
          label: "撤销",
          onClick: async () => {
            await Promise.all(createdIds.map((id) => api(`/api/bookkeeping/entries/${id}`, { method: "DELETE" })));
            await refreshBookkeeping();
            showToast("已撤销刚才记账流水");
          },
        }
      : null
  );
}

document.getElementById("ov-quick-voice-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const inp = document.getElementById("ov-quick-voice-input");
  const txt = (inp?.value || "").trim();
  if (!txt) {
    showToast("请输入记账句，如：卖招牌面 3 碗 54 元");
    return;
  }
  await saveVoiceInput(inp, true);
});

// ==================== 顾客扫码端 /m 步进器（原地加减 Δheight === 0px） ====================
function renderDishStepperHTML(it, qty) {
  if (it.sold_out) {
    return `<span class="brand-ink">今日售罄</span>`;
  }
  if (qty > 0) {
    return `<button type="button" class="stepper-btn" data-dec-menu="${it.id}" aria-label="减少${escHtml(it.title)}">−</button>
      <span class="stepper-qty" data-dish-qty="${it.id}">${qty}</span>
      <button type="button" class="stepper-btn is-plus" data-add="${it.id}" aria-label="增加${escHtml(it.title)}">+</button>`;
  }
  return `<button type="button" class="stepper-btn is-plus" data-add="${it.id}" aria-label="点选${escHtml(it.title)}">+</button>`;
}

function updateDishStepperDOM(dishId) {
  const it = state.menu.find((m) => m.id === dishId);
  const stepper = document.querySelector(`#menu-grid .dish-stepper[data-stepper-for="${dishId}"]`);
  if (!it || !stepper) {
    renderMenu();
    return;
  }
  const qty = state.cart.get(dishId) || 0;
  stepper.innerHTML = renderDishStepperHTML(it, qty);
  const qtyEl = stepper.querySelector(`[data-dish-qty="${dishId}"]`);
  if (qtyEl && !reducedMotion) {
    qtyEl.classList.remove("is-bumping");
    void qtyEl.offsetWidth;
    qtyEl.classList.add("is-bumping");
  }
}

document.getElementById("menu-grid")?.addEventListener("click", (e) => {
  const addBtn = e.target.closest("button[data-add]");
  if (addBtn) {
    const id = Number(addBtn.dataset.add);
    const dish = state.menu.find((m) => m.id === id);
    if (!dish || dish.sold_out) return;
    state.cart.set(id, (state.cart.get(id) || 0) + 1);
    flyToCart(addBtn, dish);
    updateDishStepperDOM(id);
    renderCart();
    return;
  }
  const decBtn = e.target.closest("button[data-dec-menu]");
  if (decBtn) {
    const id = Number(decBtn.dataset.decMenu);
    const next = (state.cart.get(id) || 1) - 1;
    if (next <= 0) state.cart.delete(id);
    else state.cart.set(id, next);
    updateDishStepperDOM(id);
    renderCart();
    pulseCartFeedback(id);
  }
});

// ==================== 扫码点单列表与掌柜菜单台 ====================
let dishKind = 'all';
function filterDishes() {
  const nav = document.getElementById('dish-nav');
  if (dishKind === 'cart' && !state.cart.size) dishKind = 'all';
  nav.querySelectorAll('button').forEach(b=>{
    b.classList.toggle('active',b.dataset.kind===dishKind);
    b.setAttribute('aria-pressed',String(b.dataset.kind===dishKind));
    if(b.dataset.kind==='cart') b.textContent = '已选 ' + state.cart.size;
  });
  document.querySelectorAll('#menu-grid .dish-row').forEach(row=>{
    const meal = row.querySelector('.dish-title').textContent.includes('面');
    row.hidden = dishKind==='cart' ? !state.cart.has(Number(row.dataset.dishId)) : dishKind==='meal' ? !meal : dishKind==='extra' && meal;
  });
}
document.getElementById('dish-nav').addEventListener('click', e=>{
  const button = e.target.closest('[data-kind]');
  if(!button) return;
  if(button.dataset.kind==='cart' && !state.cart.size) return showToast('还没有选菜');
  dishKind = button.dataset.kind;
  filterDishes();
});
function renderMenu() {
  const grid = document.getElementById("menu-grid");
  if (grid) {
    grid.innerHTML = "";
    state.menu.forEach((it) => {
      const qty = state.cart.get(it.id) || 0;
      const row = document.createElement("article");
      row.className = `dish-row ${it.sold_out ? "sold-out" : ""}`;
      row.dataset.dishId = String(it.id);
      const badge = getDishBadge(it);
      const shortSub = formatCompactDishSub(it);
      row.innerHTML = `
        <div class="dish-art">${renderDishPhoto(it, false)}</div>
        <div class="dish-body">
          <div class="dish-head-wrap">
            <div class="dish-title-line">
              <span class="dish-title">${escHtml(it.title)}</span>
              <span class="dish-tag ${badge.cls}">${escHtml(badge.text)}</span>
            </div>
            <div class="dish-sub">${escHtml(shortSub)}</div>
          </div>
          <div class="dish-bottom">
            <div class="dish-price">${fmtMoney(it.price_yuan)}</div>
            <div class="dish-stepper" data-stepper-for="${it.id}">
              ${renderDishStepperHTML(it, qty)}
            </div>
          </div>
        </div>
      `;
      grid.appendChild(row);
    });
  }

  const tbody = document.getElementById("admin-menu-tbody");
  if (tbody) {
    tbody.innerHTML = "";
    syncAdminSortHeaders("menu");
    const menuRows = stableSortAdminRows(
      state.menu.map((row, origIdx) => ({ row, origIdx })),
      state.sorts.menu,
      (it, k) => {
        if (k === "price_yuan") return Number(it.price_yuan || 0);
        if (k === "sold_out") return it.sold_out ? 1 : 0;
        if (k === "title") return `${it.title || ""} ${it.code || ""}`;
        return it[k] ?? "";
      }
    );
    menuRows.forEach(({ row: it }) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>
          <div class="admin-dish-cell">
            ${renderDishPhoto(it, true)}
            <div>
              <strong>${escHtml(it.title)}</strong>
              <span class="muted-sm"> · ${escHtml(it.code)}</span>
            </div>
          </div>
        </td>
        <td class="num">
          <span class="price-stepper-group">
            <button type="button" class="oil-step-btn" data-step-id="${it.id}" data-delta="-1" aria-label="${escHtml(it.title)}减1元">-1</button>
            <input type="number" step="0.5" class="oil-price-input" data-price-id="${it.id}" value="${it.price_yuan}" aria-label="${escHtml(it.title)}单价" />
            <button type="button" class="oil-step-btn" data-step-id="${it.id}" data-delta="1" aria-label="${escHtml(it.title)}加1元">+1</button>
          </span>
        </td>
        <td><span class="${it.sold_out ? "brand-ink" : "ok-ink"}">${it.sold_out ? "已售罄" : "在售"}</span></td>
        <td class="num">
          <button type="button" class="oil-sold-toggle ${it.sold_out ? "is-soldout" : ""}" data-toggle-sold="${it.id}">
            ${it.sold_out ? "恢复上架" : "一键售罄"}
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    });

    async function patchPrice(id, val, allowUndo = true) {
      if (!(val > 0)) return;
      const curItem = state.menu.find((m) => m.id === id);
      const prevPrice = curItem ? Number(curItem.price_yuan) : null;
      const nextPrice = Number(val.toFixed(2));
      await api(`/api/admin/menu/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ price_yuan: nextPrice }),
      });
      await loadMenu();
      menuSyncChannel?.postMessage({ type: "menu_updated", id });
      if (allowUndo && prevPrice != null && prevPrice !== nextPrice) {
        showToast(`「${curItem.title}」已调价为 ${fmtMoney(nextPrice)}`, {
          label: "撤销",
          onClick: async () => {
            await api(`/api/admin/menu/${id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ price_yuan: prevPrice }),
            });
            await loadMenu();
            menuSyncChannel?.postMessage({ type: "menu_updated", id });
            showToast(`已恢复原价 ${fmtMoney(prevPrice)}`);
          },
        });
      } else {
        showToast("新价格已即时生效");
      }
    }

    tbody.querySelectorAll("button[data-step-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.stepId);
        const delta = Number(btn.dataset.delta);
        const it = state.menu.find((m) => m.id === id);
        if (!it) return;
        await patchPrice(id, Math.max(1, it.price_yuan + delta), true);
      });
    });

    tbody.querySelectorAll("input[data-price-id]").forEach((inp) => {
      inp.addEventListener("change", async () => {
        await patchPrice(Number(inp.dataset.priceId), Number(inp.value), true);
      });
    });

    tbody.querySelectorAll("button[data-toggle-sold]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.toggleSold);
        const it = state.menu.find((m) => m.id === id);
        if (!it) return;
        const prevSoldOut = Boolean(it.sold_out);
        const nextSoldOut = !prevSoldOut;
        await api(`/api/admin/menu/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sold_out: nextSoldOut }),
        });
        await loadMenu();
        menuSyncChannel?.postMessage({ type: "menu_updated", id });
        showToast(
          nextSoldOut ? `「${it.title}」已标记售罄` : `「${it.title}」已恢复在售`,
          {
            label: "撤销",
            onClick: async () => {
              await api(`/api/admin/menu/${id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sold_out: prevSoldOut }),
              });
              await loadMenu();
              menuSyncChannel?.postMessage({ type: "menu_updated", id });
              showToast(`已恢复「${it.title}」${prevSoldOut ? "售罄" : "在售"}`);
            },
          }
        );
      });
    });
  }

  renderOverview();
}

function renderCart() {
  const list = document.getElementById("cart-list");
  if (!list) return;
  list.innerHTML = "";
  let totalQty = 0;
  let subtotalCents = 0;

  state.cart.forEach((qty, id) => {
    const it = state.menu.find((m) => m.id === id);
    if (!it || qty <= 0) return;
    if (it.sold_out) {
      state.cart.delete(id);
      return;
    }
    totalQty += qty;
    subtotalCents += it.price_cents * qty;
    const row = document.createElement("div");
    row.className = "cart-row";
    row.innerHTML = `
      ${renderDishPhoto(it,true)}<span>${escHtml(it.title)} <small class="muted-sm">${fmtMoney(it.price_yuan)}</small></span>
      <span class="dish-stepper">
        <button type="button" class="btn-ghost btn-sm" data-dec="${id}">−</button>
        <strong class="stepper-qty">${qty}</strong>
        <button type="button" class="btn-ghost btn-sm" data-inc="${id}">+</button>
      </span>
    `;
    list.appendChild(row);
  });

  if(step==='checkout') document.getElementById('order-mode').textContent=state.diningMode==='takeout'?'打包自取 · 黎黄陂路店':'堂食 · '+rawTable.replace(/^堂食/,'')+' 桌';
  filterDishes();
  persistCart();
  document.getElementById('btn-submit-order').disabled = !totalQty || sendingOrder;
  let discountCents = 0;
  const cidRaw = document.getElementById("cart-coupon-select")?.value;
  const mcode = document.getElementById("cart-member-select")?.value;
  if (cidRaw && mcode) {
    const mem = state.members.find((x) => x.member_code === mcode);
    const cp = (mem?.coupons || []).find((c) => String(c.id) === String(cidRaw) && c.status === "active");
    if (cp && subtotalCents >= Math.round(cp.min_spend_yuan * 100)) {
      discountCents = Math.min(subtotalCents, Math.round(cp.discount_yuan * 100));
    }
  }
  const finalYuan = Math.max(0, subtotalCents - discountCents) / 100;

  document.getElementById("cart-empty").hidden = totalQty > 0;
  document.getElementById("cart-count").textContent = `${totalQty} 份`;
  document.getElementById("cart-total").textContent = fmtMoney(finalYuan);
  document.getElementById("dock-qty").textContent = String(totalQty);
  document.getElementById("dock-total").textContent = fmtMoney(finalYuan);
  document.getElementById("dock-hint").textContent =
    discountCents > 0
      ? `已减 ¥${(discountCents / 100).toFixed(0)}`
      : totalQty > 0
        ? "查看已点与备注"
        : "未选餐品";

  list.querySelectorAll("button[data-dec]").forEach((b) =>
    b.addEventListener("click", () => {
      const id = Number(b.dataset.dec);
      const next = (state.cart.get(id) || 1) - 1;
      if (next <= 0) state.cart.delete(id);
      else state.cart.set(id, next);
      updateDishStepperDOM(id);
      renderCart();
      pulseCartFeedback(id);
    })
  );
  list.querySelectorAll("button[data-inc]").forEach((b) =>
    b.addEventListener("click", () => {
      const id = Number(b.dataset.inc);
      state.cart.set(id, (state.cart.get(id) || 0) + 1);
      updateDishStepperDOM(id);
      renderCart();
      pulseCartFeedback(id);
    })
  );
}

async function askRecommendation(q) {
  const query = (q || "").trim();
  if (!query) return;
  document.getElementById("agent-query").value = query;
  const res = await api("/api/agent/recommend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  state.recommendedBundle = res.recommended || [];
  document.getElementById("agent-reply").hidden = false;
  document.getElementById("agent-reply-text").textContent = `${res.reply}（合计 ${fmtMoney(res.suggested_bundle_yuan)}）`;
  const picks = document.getElementById("agent-picks");
  picks.innerHTML = "";
  state.recommendedBundle.forEach((it) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-ghost btn-sm";
    btn.textContent = `+ ${it.title} (${fmtMoney(it.price_yuan)})`;
    btn.addEventListener("click", () => {
      state.cart.set(it.id, (state.cart.get(it.id) || 0) + 1);
      flyToCart(btn, it);
      updateDishStepperDOM(it.id);
      renderCart();
      showToast(`已加入 ${it.title}`);
    });
    picks.appendChild(btn);
  });
}

document.querySelectorAll(".quick-capsule").forEach((cap) => {
  cap.addEventListener("click", () => {
    document.querySelectorAll(".quick-capsule").forEach((c) => c.classList.remove("is-picked"));
    cap.classList.add("is-picked");
    askRecommendation(cap.dataset.quick);
  });
});

document.getElementById("btn-add-bundle")?.addEventListener("click", (e) => {
  if (!state.recommendedBundle.length) return;
  const triggerBtn = e.currentTarget;
  state.recommendedBundle.forEach((it, idx) => {
    if (!it.sold_out) {
      state.cart.set(it.id, (state.cart.get(it.id) || 0) + 1);
      updateDishStepperDOM(it.id);
      setTimeout(() => flyToCart(triggerBtn, it), idx * 70);
    }
  });
  renderCart();
  showToast(`已整套加入 ${state.recommendedBundle.length} 款餐品`);
});

document.getElementById("agent-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  askRecommendation(document.getElementById("agent-query").value);
});

document.getElementById("btn-order-voice")?.addEventListener("click", () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showToast("当前浏览器未开启语音，可点快捷搭配胶囊");
    return;
  }
  const rec = new SR();
  rec.lang = "zh-CN";
  rec.onresult = (ev) => {
    askRecommendation(ev.results[0][0].transcript);
  };
  rec.start();
});

let sendingOrder = false;
async function submitOrder() {
  if (sendingOrder) return;
  sendingOrder = true;
  const button = document.getElementById('btn-submit-order');
  button.disabled = true;
  document.getElementById('panel-order').inert = true;
  try { await sendOrder(); }
  catch (err) { showToast(err instanceof TypeError ? '连接中断，请先核对后厨是否收到订单' : err.message); }
  finally {
    sendingOrder = false;
    document.getElementById('panel-order').inert = false;
    button.disabled = !state.cart.size;
  }
}
async function sendOrder() {
  const lines = [];
  state.cart.forEach((qty, item_id) => {
    if (qty > 0) lines.push({ item_id, qty });
  });
  if (!lines.length) {

    showError("请先点选菜品");
    return;
  }
  const customNote = document.getElementById("taste-note").value.trim();
  const combinedTaste = [...state.selectedTastes, customNote].filter(Boolean).join("、");
  const mcode = document.getElementById("cart-member-select").value || null;
  const cidRaw = document.getElementById("cart-coupon-select").value;
  const order = await api("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      table_no: state.tableNo,
      dining_mode: state.diningMode,
      taste_note: combinedTaste,
      member_code: mcode,
      coupon_id: cidRaw ? Number(cidRaw) : null,
      lines,
    }),
  });
  state.cart.clear();
  if(isMobileRoute){
    persistCart();
    try {sessionStorage.setItem(receiptKey,JSON.stringify(order));} catch {showToast('订单已提交：'+order.order_no);return;}
    location.replace(menuLink+'&page=order');
    return;
  }
  document.getElementById('cart-member-select').value = '';
  document.getElementById('cart-coupon-select').value = '';
  document.getElementById('coupon-select-wrap').hidden = true;
  state.selectedTastes.clear();
  document.querySelectorAll(".taste-chip").forEach((c) => c.classList.remove("is-on"));
  document.getElementById("taste-note").value = "";

  renderMenu();
  renderCart();

  const slot = document.getElementById("ticket-slot");
  const paper = document.getElementById("ticket-paper");
  slot.hidden = false;
  paper.textContent = order.kitchen_ticket;
  const dockSubmit = document.getElementById("btn-dock-submit");
  if (dockSubmit) {
    dockSubmit.classList.add("is-done");
    dockSubmit.textContent = "✓ 已传后厨";
    setTimeout(() => {
      dockSubmit.classList.remove("is-done");
      dockSubmit.textContent = "核对餐品";
    }, 1800);
  }
  slot.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "nearest" });
  showToast(`已出单 ${order.order_no}`);
  loadOrders();
  loadMembers();
}

document.getElementById("btn-submit-order")?.addEventListener("click", submitOrder);
document.getElementById('btn-dock-submit').addEventListener('click',openCheckout);
document.getElementById("btn-hide-ticket")?.addEventListener("click", () => {
  document.getElementById("ticket-slot").hidden = true;
});

// ==================== 页面 2：后厨订单状态筛选 + 真实分页 + SSE ====================
function renderKitchenOrders() {
  const wrap = document.getElementById("kitchen-orders");
  const pager = document.getElementById("kitchen-pager");
  if (!wrap) return;

  const all = state.orders;
  const counts = {
    all: all.length,
    pending: all.filter((o) => o.status === "pending").length,
    processing: all.filter((o) => o.status === "processing").length,
    completed: all.filter((o) => o.status === "completed").length,
  };
  Object.entries(counts).forEach(([k, v]) => {
    const el = document.getElementById(`kf-${k}`);
    if (el) el.textContent = String(v);
  });

  const filtered = state.kitchenFilter === "all" ? all : all.filter((o) => o.status === state.kitchenFilter);
  const totalPages = Math.max(1, Math.ceil(filtered.length / state.kitchenPageSize));
  if (state.kitchenPage > totalPages) state.kitchenPage = totalPages;
  const start = (state.kitchenPage - 1) * state.kitchenPageSize;
  const pageItems = filtered.slice(start, start + state.kitchenPageSize);

  wrap.innerHTML = "";
  const statusMap = { pending: "待接单", processing: "制作中", completed: "已出餐" };

  if (!pageItems.length) {
    wrap.innerHTML = `<div class="state-box">暂无该状态订单</div>`;
  } else {
    pageItems.forEach((o) => {
      const row = document.createElement("div");
      row.className = `kitchen-row ${o.status === "pending" ? "is-pending" : ""}`;
      row.innerHTML = `
        <div class="kitchen-head">
          <span>${escHtml(o.order_no)} · ${escHtml(o.dining_mode === "takeout" ? "打包" : o.table_no)}</span>
          <span class="${o.status === "pending" ? "brand-ink" : o.status === "completed" ? "ok-ink" : "amber-ink"}">
            ${statusMap[o.status] || o.status} · ${fmtMoney(o.total_yuan)}
          </span>
        </div>
        <div class="kitchen-items">${o.lines.map((l) => `${escHtml(l.title)} ×${l.qty}`).join("、")}${o.taste_note ? `（${escHtml(o.taste_note)}）` : ""}</div>
        <div class="kitchen-actions">
          ${
            o.status === "pending"
              ? `<button type="button" class="btn-brand-line btn-sm" data-st="processing" data-oid="${o.id}">接单下锅</button>`
              : o.status === "processing"
                ? `<span class="btn-ok-stamp">✓ 制作中</span>`
                : ""
          }
          ${
            o.status !== "completed"
              ? `<button type="button" class="btn-ghost btn-sm" data-st="completed" data-oid="${o.id}">确认出餐</button>`
              : `<span class="btn-ok-stamp">✓ 已出餐</span>`
          }
        </div>
      `;
      wrap.appendChild(row);
    });

    wrap.querySelectorAll("button[data-oid]").forEach((b) => {
      b.addEventListener("click", async () => {
        const nextSt = b.dataset.st;
        await api(`/api/admin/orders/${b.dataset.oid}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextSt }),
        });
        await loadOrders();
        showToast(nextSt === "processing" ? "已接单下锅" : "已确认出餐");
      });
    });
  }

  renderPager(pager, state.kitchenPage, totalPages, filtered.length, "单", (nextPage) => {
    state.kitchenPage = nextPage;
    renderKitchenOrders();
  });
}

document.querySelectorAll("#kitchen-filters .filter-pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.kitchenFilter = btn.dataset.kfilter || "all";
    state.kitchenPage = 1;
    document.querySelectorAll("#kitchen-filters .filter-pill").forEach((b) => b.classList.toggle("active", b === btn));
    renderKitchenOrders();
  });
});

async function loadOrders() {
  if(isMobileRoute){
    if(step!=='order')return;
    const saved=JSON.parse(sessionStorage.getItem(receiptKey)||'null');
    if(saved?.receipt_key){
      const data=await api('/api/receipt/'+saved.id,{headers:{'X-Receipt':saved.receipt_key}});
      if(data.order_no===saved.order_no)sessionStorage.setItem(receiptKey,JSON.stringify({...saved,status:data.status}));
    }
    showReceipt();return;
  }
  if(!state.ownerToken)return;
  const data = await api("/api/orders?limit=100");
  state.orders = data.orders || [];
  showReceipt();
  renderKitchenOrders();
  renderOverview();
}

document.getElementById("btn-refresh-orders")?.addEventListener("click", loadOrders);
document.getElementById("btn-refresh-menu")?.addEventListener("click", loadMenu);

function connectKitchenSSE() {
  const es = new EventSource("/api/kitchen/stream");
  const closeStream = () => {
    try { es.close(); } catch (_) {}
  };
  window.addEventListener("pagehide", closeStream);
  window.addEventListener("beforeunload", closeStream);
  es.addEventListener("connected", () => {
    loadMenu().catch(()=>{});loadOrders().catch(()=>{});
    const el = document.getElementById("sse-status");
    if (el) el.textContent = "实时在线";
  });
  es.addEventListener("new_order", () => {if(!isMobileRoute)loadOrders()});
  es.addEventListener("order_status", () => loadOrders());
  es.addEventListener("menu_updated", () => loadMenu());
  es.onerror = () => {
    const el = document.getElementById("sse-status");
    if (el) el.textContent = "正在同步";
  };
}

// ==================== 页面 4：店主语音记账、收支筛选分页与备料 ====================
async function loginOwnerAccount(username, password) {
  const res = await api("/api/auth/owner-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  state.ownerToken = res.token;
  state.currentOwnerUser = res.owner.username;
  sessionStorage.removeItem("txj_owner_logged_out");
  sessionStorage.setItem('txj_session',res.token);
  document.getElementById('owner-pass').value='';
  document.getElementById('shop-lock').textContent='锁定';
  if(state.returnAfterLogin){setActiveTab(state.returnAfterLogin,true);state.returnAfterLogin=null;}
  localStorage.setItem("txj_owner_user", res.owner.username);
  const badge = document.getElementById("owner-badge");
  if (badge) badge.textContent = res.owner.display_name;
  await Promise.all([loadOrders(),loadMembers()]);
  state.ledgerPage = 1;
  await refreshBookkeeping();
}

document.getElementById('ledger-search').addEventListener('input',()=>{state.ledgerPage=1;renderLedgerTable()});
function renderLedgerTable() {
  const tbody = document.getElementById("ledger-tbody");
  const pager = document.getElementById("ledger-pager");
  if (!tbody) return;

  const query = document.getElementById('ledger-search').value.trim().toLowerCase();
  const rawFiltered = [];
  state.ledgerEntries.forEach((row, origIdx) => {
    if (query && !String(row.item_name).toLowerCase().includes(query)) return;
    if (state.ledgerFilter !== "all" && row.entry_type !== state.ledgerFilter) return;
    rawFiltered.push({ row, origIdx });
  });
  const sorted = stableSortAdminRows(rawFiltered, state.sorts.ledger, (e, k) => {
    if (k === "entry_type") return e.entry_type === "income" ? "营收" : "支出";
    if (k === "quantity") return Number(e.quantity || 0);
    if (k === "amount_cents") return Number(e.amount_cents || 0);
    return e[k] ?? "";
  });
  syncAdminSortHeaders("ledger");

  const totalPages = Math.max(1, Math.ceil(sorted.length / state.ledgerPageSize));
  if (state.ledgerPage > totalPages) state.ledgerPage = totalPages;
  const start = (state.ledgerPage - 1) * state.ledgerPageSize;
  const pageItems = sorted.slice(start, start + state.ledgerPageSize).map((x) => x.row);

  if (!pageItems.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="state-box">暂无账目流水</td></tr>`;
  } else {
    tbody.innerHTML = pageItems
      .map(
        (e) => `<tr>
          <td class="${e.entry_type === "income" ? "ok-ink" : "brand-ink"}">${e.entry_type === "income" ? "营收" : "支出"}</td>
          <td>${escHtml(e.item_name)}</td>
          <td class="num">${e.quantity}${escHtml(e.unit)}</td>
          <td class="num">${fmtMoney(e.amount_cents / 100)}</td>
          <td class="num"><button type="button" class="btn-ghost btn-sm" data-del-entry="${e.id}">撤回</button></td>
        </tr>`
      )
      .join("");

    tbody.querySelectorAll("button[data-del-entry]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/bookkeeping/entries/${btn.dataset.delEntry}`, { method: "DELETE" });
        await refreshBookkeeping();
        showToast("已撤回该笔流水");
      });
    });
  }

  renderPager(pager, state.ledgerPage, totalPages, sorted.length, "笔", (nextPage) => {
    state.ledgerPage = nextPage;
    renderLedgerTable();
  });
}

document.querySelectorAll("#ledger-filters .filter-pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.ledgerFilter = btn.dataset.lfilter || "all";
    state.ledgerPage = 1;
    document.querySelectorAll("#ledger-filters .filter-pill").forEach((b) => b.classList.toggle("active", b === btn));
    renderLedgerTable();
  });
});

let reportSeq=0;
async function refreshBookkeeping() {
  const seq=++reportSeq;
  const loginBox = document.getElementById("owner-login-box");
  const wsBox = document.getElementById("bookkeeping-workspace");
  if (!state.ownerToken) {
    if (loginBox) loginBox.hidden = false;
    if (wsBox) wsBox.hidden = true;
    return;
  }
  if (loginBox) loginBox.hidden = true;
  if (wsBox) wsBox.hidden = false;

  const weather = document.getElementById("prep-weather")?.value || "降温";
  const weekend = Boolean(document.getElementById("prep-weekend")?.checked);
  let rep, prep;
  try {
    [rep, prep] = await Promise.all([
      api("/api/bookkeeping/reports", { silentError: true }),
      api(`/api/bookkeeping/prep-suggestions?weather=${encodeURIComponent(weather)}&weekend=${weekend}`, { silentError: true }),
    ]);
  } catch {
    if(seq!==reportSeq)return;
    showError('尚未读取账本，请重新解锁或重试');
    if (loginBox) loginBox.hidden = false;
    if (wsBox) wsBox.hidden = true;
    return;
  }

  if(seq!==reportSeq||!state.ownerToken)return;
  state.ledgerReport = rep;
  state.ledgerEntries = rep.daily.entries || [];

  document.getElementById("rep-day-inc").textContent = fmtMoney(rep.daily.income_yuan);
  document.getElementById("rep-day-exp").textContent = fmtMoney(rep.daily.expense_yuan);
  document.getElementById("rep-day-net").textContent = fmtMoney(rep.daily.net_yuan);
  document.getElementById("rep-week-inc").textContent = fmtMoney(rep.weekly.income_yuan);
  document.getElementById("rep-week-net").textContent = fmtMoney(rep.weekly.net_yuan);

  renderLedgerTable();
  renderOverview();

  state.lastShoppingText = prep.shopping_list_text || "";
  const shortItems = (prep.suggestions || []).filter((s) => Number(s.shortage_qty) > 0).length;
  const wPct = Math.round(((Number(prep.weather_factor) || 1) - 1) * 100);
  const wSign = wPct >= 0 ? `+${wPct}%` : `${wPct}%`;
  const reasonBar = document.getElementById("prep-reason-bar");
  if (reasonBar) {
    reasonBar.innerHTML = `
      <span class="kpi-pill">${escHtml(prep.tomorrow_weather)} ${wSign}</span>
      <span class="kpi-pill">${prep.tomorrow_is_weekend ? "周末 +18%" : "工作日"}</span>
      <span class="kpi-pill">需补 ${shortItems} 项</span>
    `;
  }

  const prepBox = document.getElementById("prep-list");
  if (!prep.suggestions.length) {
    prepBox.innerHTML = `<div class="state-box">当前账号暂无备料数据</div>`;
  } else {
    const maxQty = Math.max(1, ...prep.suggestions.map((s) => Number(s.recommended_qty)));
    prepBox.innerHTML = prep.suggestions
      .map((s) => {
        const light = s.traffic_light || "amber";
        const label = s.light_label || "建议备货";
        const stockText =
          s.shortage_qty > 0
            ? `余 ${s.current_stock_qty}${s.unit} · 补 ${s.shortage_qty}${s.unit}`
            : `余 ${s.current_stock_qty}${s.unit} · 充足`;
        return `<div class="prep-row" title="${escHtml(s.reason || "")}">
          <div class="prep-top">
            <span>${escHtml(s.ingredient)} <small class="muted-sm">目标 ${s.recommended_qty}${escHtml(s.unit)}</small></span>
            <span class="light-badge ${light}">${escHtml(label)} · ${escHtml(stockText)}</span>
          </div>
          <div class="prep-track"><div class="prep-fill ${light}" style="width:${Math.min(100, Math.round((s.recommended_qty / maxQty) * 100))}%"></div></div>
        </div>`;
      })
      .join("");
  }

  drawWeeklyChart(rep.weekly.daily_series);
}

function drawWeeklyChart(series) {
  const canvas = document.getElementById("weekly-canvas");
  if (!canvas || !series?.length) return;
  const isDark = document.documentElement.dataset.theme === "dark";
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const maxVal = Math.max(100, ...series.map((d) => Math.max(d.income_yuan, d.expense_yuan)));
  const padL = 38;
  const padB = 24;
  const padT = 16;
  const padR = 16;
  const bw = (W - padL - padR) / series.length;

  ctx.strokeStyle = isDark ? "#2C343E" : "#E5E7EB";
  ctx.lineWidth = 1;
  [0, 0.5, 1].forEach((t) => {
    const y = padT + (H - padT - padB) * (1 - t);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.stroke();
  });

  series.forEach((d, i) => {
    const x = padL + i * bw + 8;
    const barW = Math.max(16, bw - 20);
    const ih = (d.income_yuan / maxVal) * (H - padT - padB);
    const eh = (d.expense_yuan / maxVal) * (H - padT - padB);
    ctx.fillStyle = isDark ? "rgba(52, 211, 153, 0.78)" : "rgba(21, 128, 61, 0.72)";
    ctx.fillRect(x, H - padB - ih, barW * 0.48, ih);
    ctx.fillStyle = isDark ? "rgba(248, 113, 113, 0.80)" : "rgba(185, 28, 28, 0.68)";
    ctx.fillRect(x + barW * 0.54, H - padB - eh, barW * 0.44, eh);
    ctx.fillStyle = isDark ? "#A9B2BE" : "#667085";
    ctx.font = "11px -apple-system, sans-serif";
    ctx.fillText(d.date.slice(5), x, H - 7);
  });

  canvas._weeklySeries = series;
  if (!canvas.dataset.tipBound && chartTooltipEl) {
    canvas.dataset.tipBound = "1";
    canvas.addEventListener("pointermove", (e) => {
      const s = canvas._weeklySeries;
      if (!s?.length) return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width) return;
      const cx = ((e.clientX - rect.left) / rect.width) * canvas.width;
      const idx = Math.floor((cx - padL) / ((canvas.width - padL - padR) / s.length));
      if (idx < 0 || idx >= s.length) {
        chartTooltipEl.hidden = true;
        return;
      }
      const d = s[idx];
      const inc = Number(d.income_yuan || 0);
      const exp = Number(d.expense_yuan || 0);
      const net = d.net_yuan !== undefined ? Number(d.net_yuan) : inc - exp;
      chartTooltipEl.textContent = `${d.date} · 营收 ${fmtMoney(inc)} · 支出 ${fmtMoney(exp)} · 净利 ${fmtMoney(net)}`;
      chartTooltipEl.hidden = false;
      const tw = chartTooltipEl.offsetWidth || 200;
      const th = chartTooltipEl.offsetHeight || 28;
      const left = Math.min(window.innerWidth - tw - 12, Math.max(12, e.clientX + 12));
      const top = Math.max(12, e.clientY - th - 10);
      chartTooltipEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    });
    canvas.addEventListener("pointerleave", () => {
      chartTooltipEl.hidden = true;
    });
  }
}

document.getElementById("owner-login-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  await loginOwnerAccount(
    document.getElementById("owner-user").value.trim(),
    document.getElementById("owner-pass").value
  );
  showToast("账本已解锁");
});

function lockShop(){
  state.ownerToken='';sessionStorage.removeItem('txj_session');localStorage.removeItem('txj_owner_token');
  sessionStorage.setItem('txj_owner_logged_out','1');
  location.replace('/?tab=ledger');
}
for(const id of ['btn-owner-logout','btn-switch-owner'])document.getElementById(id)?.addEventListener('click',lockShop);
document.getElementById('shop-lock').onclick=()=>{if(state.ownerToken)lockShop();else setActiveTab('ledger',true)};

async function saveVoiceInput(inp, jump) {
  if (inp.disabled) return;
  const value = inp.value.trim();
  if (!value) return showToast('请先输入一笔收支');
  const button = jump ? inp.form.querySelector('button') : document.getElementById('btn-voice-submit');
  inp.disabled = button.disabled = true;
  try {
    await recordVoiceAndOfferUndo(value, jump);
    inp.value = '';
  } catch (err) { showToast('请核对流水后再试，输入已保留'); }
  finally { inp.disabled = button.disabled = false; }
}
document.getElementById('voice-input').addEventListener('keydown',e=>{
  if(e.key==='Enter' && !e.isComposing) document.getElementById('btn-voice-submit').click();
});
document.getElementById("btn-voice-submit")?.addEventListener("click", async () => {
  const inp = document.getElementById("voice-input");
  const txt = (inp?.value || "").trim();
  if (!txt) return showToast('请先输入一笔收支');
  const wave = document.getElementById("voice-wave");
  wave.hidden = false;
  try {
    await saveVoiceInput(inp, false);
  } finally {
    setTimeout(() => { wave.hidden = true; }, 420);
  }
});

document.getElementById("btn-mic")?.addEventListener("click", () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const wave = document.getElementById("voice-wave");
  if (!SR) {
    showToast("当前浏览器未开启麦克风，可用右侧常用说法");
    return;
  }
  const rec = new SR();
  rec.lang = "zh-CN";
  wave.hidden = false;
  document.getElementById("mic-label").textContent = "聆听中…";
  rec.onresult = (ev) => {
    document.getElementById("voice-input").value = ev.results[0][0].transcript;
    document.getElementById("mic-label").textContent = "语音口述";
    wave.hidden = true;
  };
  rec.onerror = () => {
    document.getElementById("mic-label").textContent = "语音口述";
    wave.hidden = true;
  };
  rec.onend = () => {
    document.getElementById("mic-label").textContent = "语音口述";
    wave.hidden = true;
  };
  rec.start();
});

document.getElementById("btn-copy-shopping")?.addEventListener("click", async () => {
  if (!state.lastShoppingText) return;
  try {
    await navigator.clipboard.writeText(state.lastShoppingText);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = state.lastShoppingText;
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  showToast("明日采购单已复制");
});

document.getElementById("prep-weather")?.addEventListener("change", refreshBookkeeping);
document.getElementById("prep-weekend")?.addEventListener("change", refreshBookkeeping);

// ==================== 页面 5：熟客会员搜索、筛选与真实分页 ====================
function renderMemberCard() {
  const m = state.members.find((x) => x.member_code === state.selectedMemberCode) || state.members[0];
  if (!m) return;
  const activeCoupons = (m.coupons || []).filter((c) => c.status === "active");
  const frontEl = document.getElementById("mcard-front");
  const backEl = document.getElementById("mcard-back");
  if (frontEl) {
    frontEl.innerHTML = `
      <div class="mc-head">
        <span class="mc-kicker">陶仙居 · 熟客印章卡</span>
        <span class="mc-code">${escHtml(m.member_code)}</span>
      </div>
      <div>
        <div class="mc-nick">${escHtml(m.nickname)}</div>
        <div class="mc-meta">到店 ${m.order_count} 次 · 生日 ${escHtml(m.birthday_mmdd)}</div>
      </div>
      <div class="mc-foot">
        <div>
          <span class="mc-pts-label">可用积分</span>
          <div class="mc-pts-row">
            <span class="mc-pts-val">${m.points}</span>
            <span class="mc-meta">分</span>
          </div>
        </div>
        <span class="mc-coupon-ok">可用券 ${activeCoupons.length} 张 · 翻面</span>
      </div>
    `;
  }
  if (backEl) {
    const authLabel = m.unsubscribed
      ? "已退订 · 零打扰"
      : m.consent_notify
        ? `已授权 (${escHtml(m.notify_channel)})`
        : "未授权 · 免打扰";
    backEl.innerHTML = `
      <div class="mc-kicker">${escHtml(m.nickname)} · 权益与偏好</div>
      <div class="mc-meta">提醒状态：<strong>${authLabel}</strong></div>
      <div class="mc-meta">可用面券：${
        activeCoupons.length
          ? activeCoupons.map((c) => `${escHtml(c.title)}(${fmtMoneyInt(-Math.abs(Number(c.discount_yuan || 0)))})`).join("、")
          : "0 张（50分兑¥5券）"
      }</div>
      <div class="mc-back-actions">
        <button type="button" class="btn-brand-line btn-sm" id="card-redeem-btn">50分兑5元券</button>
        ${
          !m.unsubscribed
            ? `<button type="button" class="btn-ghost btn-sm danger-text" id="card-unsub-btn">一步退订</button>`
            : `<span class="muted-sm">退订保护中</span>`
        }
      </div>
    `;
  }

  document.getElementById("card-redeem-btn")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    await api(`/api/members/${encodeURIComponent(m.member_code)}/redeem`, { method: "POST" });
    await loadMembers();
    showToast("已兑换 5 元立减券");
  });
  document.getElementById("card-unsub-btn")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    await api(`/api/members/${encodeURIComponent(m.member_code)}/unsubscribe`, { method: "POST" });
    await loadMembers();
    showToast(`${m.nickname} 已退订，积分与券保留`);
  });
}

function toggleCardFlip() {
  state.cardFlipped = !state.cardFlipped;
  document.getElementById("member-3d-card")?.classList.toggle("flipped", state.cardFlipped);
}
document.getElementById("btn-flip-card")?.addEventListener("click", toggleCardFlip);
document.getElementById("member-3d-card")?.addEventListener("click", toggleCardFlip);

function drawRepurchaseChart(stats) {
  const canvas = document.getElementById("repurchase-canvas");
  if (!canvas || !stats) return;
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const buckets = stats.frequency_buckets || { "1次": 0, "2次": 0, "3次及以上": 0 };
  const keys = Object.keys(buckets);
  const vals = keys.map((k) => buckets[k]);
  const maxV = Math.max(1, ...vals);

  const t0 = performance.now();
  const dur = reducedMotion ? 1 : 480;
  function frame(now) {
    const p = Math.min(1, (now - t0) / dur);
    const ease = 1 - Math.pow(1 - p, 3);
    ctx.clearRect(0, 0, W, H);

    const isDark = document.documentElement.dataset.theme === "dark";
    ctx.fillStyle = isDark ? "#A9B2BE" : "#667085";
    ctx.font = '500 12px -apple-system, "PingFang SC", sans-serif';
    ctx.fillText("到店频次分布", 18, 22);
    ctx.fillText(`复购率走势 (${stats.repurchase_rate_percent})`, 290, 22);

    keys.forEach((k, idx) => {
      const x = 26 + idx * 78;
      const bh = (vals[idx] / maxV) * 82 * ease;
      ctx.fillStyle =
        idx === 0
          ? isDark
            ? "rgba(169, 178, 190, 0.32)"
            : "rgba(102, 112, 133, 0.24)"
          : isDark
            ? "rgba(248, 113, 113, 0.65)"
            : "rgba(185, 28, 28, 0.38)";
      ctx.fillRect(x, 126 - bh, 42, bh);
      ctx.fillStyle = isDark ? "#EFF2F7" : "#18181B";
      ctx.fillText(`${vals[idx]}人`, x + 8, 120 - bh);
      ctx.fillStyle = isDark ? "#A9B2BE" : "#667085";
      ctx.fillText(k, x + 6, 144);
    });

    const curvePts = [0.34, 0.42, 0.49, 0.55, stats.repurchase_rate];
    ctx.strokeStyle = isDark ? "#FB7185" : "#B91C1C";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    curvePts.forEach((v, i) => {
      const px = 296 + i * 62;
      const py = 128 - v * 86;
      if (i === 0) ctx.moveTo(px, py);
      else if (i / (curvePts.length - 1) <= ease + 0.05) ctx.lineTo(px, py);
    });
    ctx.stroke();

    curvePts.forEach((v, i) => {
      if (i / (curvePts.length - 1) > ease + 0.05) return;
      const px = 296 + i * 62;
      const py = 128 - v * 86;
      ctx.fillStyle = isDark ? "#171E27" : "#FFFFFF";
      ctx.beginPath();
      ctx.arc(px, py, 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });

    if (p < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function renderMemberTable() {
  const tbody = document.getElementById("member-tbody");
  const pager = document.getElementById("member-pager");
  if (!tbody) return;

  const curMonthPrefix = `${String(new Date().getMonth() + 1).padStart(2, "0")}-`;
  const q = state.memberSearch.trim().toLowerCase();
  const rawFiltered = [];
  state.members.forEach((m, origIdx) => {
    if (state.memberFilter === "consented" && !(m.consent_notify && !m.unsubscribed)) return;
    if (state.memberFilter === "birthday" && !String(m.birthday_mmdd || "").startsWith(curMonthPrefix)) return;
    if (state.memberFilter === "unsubscribed" && !m.unsubscribed) return;
    if (q) {
      const hay = `${m.member_code} ${m.nickname} ${m.birthday_mmdd}`.toLowerCase();
      if (!hay.includes(q)) return;
    }
    rawFiltered.push({ row: m, origIdx });
  });

  document.getElementById('member-matches').textContent = rawFiltered.length + ' 位';
  const sorted = stableSortAdminRows(rawFiltered, state.sorts.members, (m, k) => {
    if (k === "points") return Number(m.points || 0);
    if (k === "order_count") return Number(m.order_count || 0);
    if (k === "consent_rank") return m.unsubscribed ? 2 : m.consent_notify ? 0 : 1;
    return m[k] ?? "";
  });
  syncAdminSortHeaders("members");

  const totalPages = Math.max(1, Math.ceil(sorted.length / state.memberPageSize));
  if (state.memberPage > totalPages) state.memberPage = totalPages;
  const start = (state.memberPage - 1) * state.memberPageSize;
  const pageItems = sorted.slice(start, start + state.memberPageSize).map((x) => x.row);

  tbody.innerHTML = "";
  if (!pageItems.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="state-box">无匹配熟客</td></tr>`;
  } else {
    pageItems.forEach((m) => {
      const tr = document.createElement("tr");
      const statusText = m.unsubscribed ? "已退订" : m.consent_notify ? "已授权" : "免打扰";
      const statusCls = m.consent_notify && !m.unsubscribed ? "ok-ink" : "brand-ink";
      tr.innerHTML = `
        <td><strong>${escHtml(m.member_code)}</strong></td>
        <td>${escHtml(m.nickname)}</td>
        <td class="num">${m.points}</td>
        <td class="num">${m.order_count}次</td>
        <td><span class="${statusCls}">${statusText}</span></td>
        <td class="num">
          <button type="button" class="btn-ghost btn-sm" data-pick-mem="${escHtml(m.member_code)}">选卡</button>
          ${!m.unsubscribed ? `<button type="button" class="btn-ghost btn-sm danger-text" data-unsub-mem="${escHtml(m.member_code)}">退订</button>` : ""}
        </td>
      `;
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll("button[data-pick-mem]").forEach((b) =>
      b.addEventListener("click", () => {
        state.selectedMemberCode = b.dataset.pickMem;
        state.cardFlipped = false;
        document.getElementById("member-3d-card")?.classList.remove("flipped");
        renderMemberCard();
      })
    );
    tbody.querySelectorAll("button[data-unsub-mem]").forEach((b) =>
      b.addEventListener("click", async () => {
        await api(`/api/members/${encodeURIComponent(b.dataset.unsubMem)}/unsubscribe`, { method: "POST" });
        await loadMembers();
        showToast("已一步退订");
      })
    );
  }

  renderPager(pager, state.memberPage, totalPages, sorted.length, "人", (nextPage) => {
    state.memberPage = nextPage;
    renderMemberTable();
  });
}

document.querySelectorAll("#member-filters .filter-pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.memberFilter = btn.dataset.mfilter || "all";
    state.memberPage = 1;
    document.querySelectorAll("#member-filters .filter-pill").forEach((b) => b.classList.toggle("active", b === btn));
    renderMemberTable();
  });
});

document.getElementById("member-search")?.addEventListener("input", (e) => {
  state.memberSearch = e.target.value || "";
  state.memberPage = 1;
  renderMemberTable();
});

async function loadMembers() {
  if(isMobileRoute){
    const code=localStorage.getItem('txj_guest_code');
    const area=document.getElementById('guest-area');
    if(!code||!localStorage.getItem('txj_guest'))return;
    const m=await api('/api/members/me/'+encodeURIComponent(code));
    state.members=[m];
    const sel=document.getElementById('cart-member-select');
    sel.replaceChildren(new Option('不关联熟客号',''),new Option(m.nickname+' · '+m.points+'分',code));
    area.textContent=m.nickname+' · '+m.points+'分';
    if(m.consent_notify&&!m.unsubscribed){const b=document.createElement('button');b.className='btn-ghost';b.textContent='退订提醒';b.onclick=async()=>{await api('/api/members/'+encodeURIComponent(code)+'/unsubscribe',{method:'POST'});await loadMembers();showToast('已退订，积分和优惠券保留')};area.append(b)}else area.append(' · 免打扰');
    return;
  }
  if(!state.ownerToken)return;
  const data = await api("/api/members");
  state.members = data.members || [];
  state.stats = data.stats;
  state.notifyLogs = data.notify_logs || [];

  document.getElementById("mem-total").textContent = state.stats.total_members;
  document.getElementById("mem-repeat").textContent = state.stats.repeat_members;
  document.getElementById("mem-rate").textContent = state.stats.repurchase_rate_percent;
  document.getElementById("mem-consent").textContent = state.stats.active_consent_members;
  document.getElementById("mem-unsub").textContent =
    state.stats.total_members - state.stats.active_consent_members;

  const sel = document.getElementById("cart-member-select");
  if (sel) {
    const prevVal = sel.value;
    sel.innerHTML = `<option value="">不关联熟客号</option>`;
    state.members.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.member_code;
      opt.textContent = `${m.member_code} ${m.nickname} (${m.points}分)`;
      sel.appendChild(opt);
    });
    sel.value = prevVal;
  }

  renderMemberTable();
  renderMemberCard();
  renderOverview();
  if (state.activeTab === "members") drawRepurchaseChart(state.stats);
}

document.getElementById("cart-member-select")?.addEventListener("change", (e) => {
  const m = state.members.find((x) => x.member_code === e.target.value);
  const wrap = document.getElementById("coupon-select-wrap");
  const csel = document.getElementById("cart-coupon-select");
  const active = (m?.coupons || []).filter((c) => c.status === "active");
  if (active.length) {
    wrap.hidden = false;
    csel.innerHTML = `<option value="">暂不使用</option>`;
    active.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${c.title}（满${c.min_spend_yuan}减${c.discount_yuan}）`;
      csel.appendChild(opt);
    });
  } else {
    wrap.hidden = true;
    csel.innerHTML = `<option value="">暂不使用</option>`;
  }
  renderCart();
});
document.getElementById("cart-coupon-select")?.addEventListener("change", renderCart);

document.getElementById("join-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const ch = document.getElementById("join-channel").value;
  const res = await api("/api/members/join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      nickname: document.getElementById("join-nick").value.trim(),
      birthday_mmdd: document.getElementById("join-bday").value.trim() || "12-18",
      consent_notify: ch !== "none",
      notify_channel: ch,
    }),
  });
  document.getElementById("join-nick").value = "";
  document.getElementById('join-channel').value='none';
  state.selectedMemberCode = res.member_code;
  state.memberPage = 1;
  await loadMembers();
  showToast(`已入会 ${res.member_code}，赠 20 积分${res.issued_coupon ? "与 8 元券" : ""}`);
});

document.getElementById("btn-send-remind")?.addEventListener("click", async () => {
  const msg = document.getElementById("remind-msg").value.trim();
  try {
    const res = await api("/api/members/remind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: msg }),
    });
    document.getElementById("remind-result").innerHTML =
      `<span class="ok-ink">✓ 本地模拟提醒 ${res.sent_count} 位授权熟客</span> · ` +
      `<span class="brand-ink">免打扰跳过 ${res.blocked_count} 位</span>`;
    showToast(`本地模拟提醒 ${res.sent_count} 人，免打扰跳过 ${res.blocked_count} 人`);
  } catch (err) {
    document.getElementById("remind-result").innerHTML = `<span class="brand-ink">${escHtml(err.message)}</span>`;
  }
});

async function loadMenu() {
  const data = await api("/api/menu");
  state.menu = data.items || [];
  if (!menuReady && step!=='order') restoreCart();
  menuReady = true;
  for(const id of state.cart.keys()) if(!state.menu.some(it=>it.id===id && !it.sold_out)) state.cart.delete(id);
  renderMenu();
  renderCart();
}

async function init() {
  renderTableQr();
  try {
    const samplesRes = await api("/api/bookkeeping/voice-samples", { silentError: true });
    const vSel = document.getElementById("voice-sample-select");
    if (vSel && samplesRes.samples) {
      samplesRes.samples.forEach((s) => {
        const opt = document.createElement("option");
        opt.value = s.text;
        opt.textContent = `${s.id} · ${s.text.slice(0, 16)}…`;
        vSel.appendChild(opt);
      });
      vSel.addEventListener("change", () => {
        if (vSel.value) document.getElementById("voice-input").value = vSel.value;
      });
    }
  } catch {}

  await Promise.allSettled([loadMenu(),loadOrders(),loadMembers()]);

  if (!isMobileRoute) {
    document.getElementById('shop-lock').textContent=state.ownerToken?'锁定':'店主登录';
    if(!state.ownerToken){
      for(const id of ['kitchen','members','ledger']){
        if(state.activeTab===id)setActiveTab('ledger',false);
      }
    }
    await refreshBookkeeping();
  }

  connectKitchenSSE();
}

document.getElementById('guest-join').onclick=async e=>{
  const nick=document.getElementById('guest-nick').value.trim();if(!nick)return showToast('请输入称呼');
  const consent=document.getElementById('guest-opt').checked;e.currentTarget.disabled=true;
  try{const result=await api('/api/members/join',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nickname:nick,consent_notify:consent,notify_channel:consent?'in_app':'none'})});
  localStorage.setItem('txj_guest',result.guest_key);localStorage.setItem('txj_guest_code',result.member_code);await loadMembers();showToast('已入会');}
  catch{const b=document.getElementById('guest-join');if(b)b.disabled=false;showToast('未能完成入会，请核对后重试')}
};
init();

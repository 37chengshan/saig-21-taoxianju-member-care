const isMobileRoute =
  location.pathname === "/m" || new URLSearchParams(location.search).get("view") === "mobile";

const params = new URLSearchParams(location.search);
const rawTable = params.get("table") || "A03";

const PAGE_META = {
  overview: {
    title: "今日经营总览",
    sub: "堂食后厨、语音账本与熟客运营实时汇总",
  },
  kitchen: {
    title: "后厨实时接单队列",
    sub: "实时 SSE 推单、状态筛选与分页接单出餐",
  },
  menu: {
    title: "菜单改价与售罄管理",
    sub: "8 道招牌菜品单行步进改价与一键售罄即时广播",
  },
  ledger: {
    title: "语音记账与智能备料",
    sub: "口语自动拆笔入账、分页流水账本与明日 BOM 备料",
  },
  members: {
    title: "熟客会员与合规提醒",
    sub: "免手机号一步入会、积分兑券与防骚扰红线拦截",
  },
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
  ownerToken: localStorage.getItem("txj_owner_token") || "",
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
  drawerOpen: false,
  lastBumpedDishId: null,
};

// 8 道菜 100% 真实高清照片映射（仅 TXJ-08 紫菜蛋花汤为 Unsplash 纯实拍，其余 7 张叠印 9.5px AI辅助示意）
const DISH_PHOTOS = {
  "TXJ-01": { src: "/photos/txj-noodle-close.webp", ai: true },
  "TXJ-02": { src: "/photos/txj-noodle-top.webp", ai: true },
  "TXJ-03": { src: "/photos/txj-dish-03.webp", ai: true },
  "TXJ-04": { src: "/photos/txj-dish-04.webp", ai: true },
  "TXJ-05": { src: "/photos/txj-dish-05.webp", ai: true },
  "TXJ-06": { src: "/photos/txj-sides.webp", ai: true },
  "TXJ-07": { src: "/photos/txj-dish-06.webp", ai: true },
  "TXJ-08": { src: "/photos/txj-dish-07.webp", ai: false },
};

function renderDishPhoto(it, compact = false) {
  const meta = DISH_PHOTOS[it.code] || DISH_PHOTOS["TXJ-01"];
  if (compact) {
    return `<span class="admin-dish-thumb">
      <img src="${meta.src}" alt="${escHtml(it.title)}" loading="lazy" />
    </span>`;
  }
  return `<img class="dish-photo" src="${meta.src}" alt="${escHtml(it.title)}" width="76" height="76" />${
    meta.ai ? `<span class="ai-photo-tag">AI辅助示意</span>` : ""
  }`;
}

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const fmtMoney = (v) => `¥${Number(v || 0).toFixed(2)}`;
const escHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ==================== 后台 3 张管理表格通用三态稳定排序（零触碰 /m 扫码端） ====================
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
  if (state.ownerToken) headers["X-Owner-Token"] = state.ownerToken;
  const res = await fetch(url, { ...opts, headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    const msg = err.detail || `请求失败 (${res.status})`;
    if (!opts.silentError) showError(msg);
    throw new Error(msg);
  }
  const banner = document.getElementById("error-banner");
  if (banner) banner.hidden = true;
  return res.json();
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

// ==================== 桌面侧栏折叠（220 ↔ 52px，⌘B，localStorage 持久化） ====================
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
document.getElementById("table-label").textContent = `堂食 · ${rawTable.replace(/^堂食/, "")} 桌`;

function updateOrderPreviewVisibility() {
  if (isMobileRoute) return;
  const orderPanel = document.getElementById("panel-order");
  const toggleBtn = document.getElementById("btn-toggle-order-preview");
  const show = state.activeTab === "menu" && state.orderPreviewOpen;
  orderPanel?.classList.toggle("preview-active", show);
  if (toggleBtn) {
    toggleBtn.classList.toggle("active-toggle", show);
    toggleBtn.setAttribute("aria-pressed", String(show));
    toggleBtn.textContent = show ? "收起 A03 点单预览" : "预览 A03 桌点单页";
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
  const tabName = PAGE_META[normalized] ? normalized : "overview";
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
  const subEl = document.getElementById("page-sub");
  if (titleEl) titleEl.textContent = meta.title;
  if (subEl) subEl.textContent = meta.sub;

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

// 顶栏「帮我选 / 设置」按需展开抽屉（默认收纳，首屏直出菜品）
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
  shell.classList.toggle("elder-mode", active);
  ["btn-elder-mode", "btn-elder-mode-top"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.toggle("active-toggle", active);
      el.setAttribute("aria-pressed", String(active));
    }
  });
  if (!active) localStorage.removeItem("txj_elder_mode");
  if (!silent) showToast(active ? "已开启长辈大字版（字号 ≥19px · 菜图 76px）" : "已恢复标准字号");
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
    : "当前还没有点选菜品，可点上方大胶囊一键搭配";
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
    if (state.selectedTastes.has(t)) state.selectedTastes.delete(t);
    else state.selectedTastes.add(t);
    chip.classList.toggle("is-on", state.selectedTastes.has(t));
  });
});

function toggleDrawer(force) {
  const drawer = document.getElementById("cart-drawer");
  const next = typeof force === "boolean" ? force : !state.drawerOpen;
  state.drawerOpen = next;
  drawer?.classList.toggle("drawer-open", next);
  document.getElementById("btn-toggle-drawer")?.setAttribute("aria-expanded", String(next));
}
document.getElementById("btn-toggle-drawer")?.addEventListener("click", () => toggleDrawer());
document.getElementById("btn-close-drawer")?.addEventListener("click", () => toggleDrawer(false));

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

// 真实二次贝塞尔抛物线飞进购物车动画（支持连点并发、GPU transform/opacity、兼容 reduced-motion）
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

// ==================== 明暗双主题切换（Light / Dark，localStorage 持久化） ====================
function applyTheme(nextTheme, persist = true) {
  const mode = nextTheme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = mode;
  if (persist) {
    try { localStorage.setItem("txj_theme", mode); } catch (_) {}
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

["btn-theme-toggle", "btn-theme-toggle-mobile"].forEach((id) => {
  document.getElementById(id)?.addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    applyTheme(cur === "dark" ? "light" : "dark", true);
  });
});

// ==================== 页面 1：今日经营总览 ====================
function renderOverviewSvgChart() {
  const host = document.getElementById("ov-trend-chart");
  if (!host) return;
  const series = state.ledgerReport?.weekly?.daily_series || [];
  const rows = series.length
    ? series.slice(-7).map((d) => ({
        label: String(d.date || "").slice(5),
        inc: Number(d.income_yuan || 0),
        exp: Number(d.expense_yuan || 0),
      }))
    : [
        { label: "周一", inc: 1280, exp: 420 },
        { label: "周二", inc: 1410, exp: 380 },
        { label: "周三", inc: 1360, exp: 410 },
        { label: "周四", inc: 1520, exp: 460 },
        { label: "周五", inc: 1840, exp: 520 },
        { label: "周六", inc: 2180, exp: 640 },
        { label: "今日", inc: Math.max(360, state.orders.reduce((a, o) => a + Number(o.total_yuan || 0), 0)), exp: 310 },
      ];

  const isDark = document.documentElement.dataset.theme === "dark";
  const gridCol = isDark ? "#2C343E" : "#E6E8EC";
  const textCol = isDark ? "#A9B2BE" : "#6b6661";
  const incCol = isDark ? "#34D399" : "#15803d";
  const expCol = isDark ? "#F06A4B" : "#9a3412";

  const W = 560;
  const H = 152;
  const padL = 38;
  const padR = 12;
  const padT = 12;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(200, ...rows.map((r) => Math.max(r.inc, r.exp))) * 1.15;
  const step = plotW / Math.max(1, rows.length);
  const bw = Math.max(10, Math.min(20, step * 0.28));

  const gridLines = [0, 0.5, 1]
    .map((t) => {
      const y = (padT + plotH * (1 - t)).toFixed(1);
      const val = Math.round(maxVal * t);
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${gridCol}" stroke-width="1"/>
        <text x="${padL - 6}" y="${Number(y) + 3.5}" text-anchor="end" font-size="11" fill="${textCol}">${val}</text>`;
    })
    .join("");

  const bars = rows
    .map((r, i) => {
      const cx = padL + i * step + step * 0.5;
      const ih = Math.max(3, (r.inc / maxVal) * plotH);
      const eh = Math.max(3, (r.exp / maxVal) * plotH);
      const iy = (padT + plotH - ih).toFixed(1);
      const ey = (padT + plotH - eh).toFixed(1);
      return `<rect x="${(cx - bw - 1.5).toFixed(1)}" y="${iy}" width="${bw.toFixed(1)}" height="${ih.toFixed(1)}" rx="3" fill="${incCol}" opacity="0.86"><title>${escHtml(r.label)} 营收 ¥${r.inc.toFixed(0)}</title></rect>
        <rect x="${(cx + 1.5).toFixed(1)}" y="${ey}" width="${bw.toFixed(1)}" height="${eh.toFixed(1)}" rx="3" fill="${expCol}" opacity="0.72"><title>${escHtml(r.label)} 支出 ¥${r.exp.toFixed(0)}</title></rect>
        <text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="11" fill="${textCol}">${escHtml(r.label)}</text>`;
    })
    .join("");

  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block;" role="img" aria-label="近7日营收与支出对比图表">${gridLines}${bars}</svg>`;
}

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
  if (revPill) revPill.textContent = ledgerRev > 0 ? `订单 ${fmtMoney(ordersRev)}` : `实时`;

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

  renderOverviewSvgChart();

  // 今日热销菜品（真实 .webp 缩略图 + 热度比例条 + 在售/售罄状态）
  const dishGrid = document.getElementById("ov-hot-dishes");
  if (dishGrid) {
    const qtyByTitle = new Map();
    state.orders.forEach((o) => {
      (o.lines || []).forEach((l) => {
        qtyByTitle.set(l.title, (qtyByTitle.get(l.title) || 0) + Number(l.qty || 1));
      });
    });
    const maxScore = Math.max(1, ...state.menu.map((m, idx) => qtyByTitle.get(m.title) || (8 - idx)));
    dishGrid.innerHTML = state.menu
      .map((it, idx) => {
        const sold = qtyByTitle.get(it.title) || 0;
        const pct = Math.max(22, Math.round(((sold || (8 - idx)) / maxScore) * 100));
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

  // 最新 4 条实时后厨订单
  const recentBox = document.getElementById("ov-recent-orders");
  if (recentBox) {
    const statusMap = { pending: "待接单", processing: "制作中", completed: "已出餐" };
    const latest = state.orders.slice(0, 4);
    if (!latest.length) {
      recentBox.innerHTML = `<div class="state-box">暂无订单，顾客扫码下单后实时同步至此</div>`;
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

document.getElementById("ov-quick-voice-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const inp = document.getElementById("ov-quick-voice-input");
  const txt = (inp?.value || "").trim();
  if (!txt) {
    showToast("请输入记账句，例如：卖招牌面 3 碗 54 元");
    return;
  }
  if (!state.ownerToken) {
    await loginOwnerAccount("owner_tao", "taoxianju2026");
  }
  const weather = document.getElementById("prep-weather")?.value || "降温";
  const res = await api("/api/bookkeeping/voice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: txt, weather }),
  });
  inp.value = "";
  state.ledgerPage = 1;
  await refreshBookkeeping();
  setActiveTab("ledger", true);
  showToast(`已一键记账 ${res.parsed_count} 笔流水并跳转账本`);
});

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

// ==================== 扫码点单与油手菜单台（8 道菜 8 张真实照片） ====================
function renderMenu() {
  const grid = document.getElementById("menu-grid");
  if (grid) {
    grid.innerHTML = "";
    state.menu.forEach((it) => {
      const qty = state.cart.get(it.id) || 0;
      const row = document.createElement("article");
      row.className = `dish-row ${it.sold_out ? "sold-out" : ""}`;
      row.dataset.dishId = String(it.id);
      const mildTag =
        it.spicy === 0
          ? `<span class="dish-tag tag-mild">不辣 · 老人小孩适口</span>`
          : `<span class="dish-tag">微辣现炒</span>`;
      row.innerHTML = `
        <div class="dish-art">${renderDishPhoto(it, false)}</div>
        <div class="dish-body">
          <div class="dish-head-wrap">
            <div class="dish-title-line">
              <span class="dish-title">${escHtml(it.title)}</span>
              ${mildTag}
            </div>
            <div class="dish-sub">${escHtml(it.subtitle)}</div>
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
            showToast(`已撤销，恢复原价 ${fmtMoney(prevPrice)}`);
          },
        });
      } else {
        showToast("菜单新价格已即时广播生效");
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
          nextSoldOut ? `「${it.title}」已标记售罄，顾客端同步拦截` : `「${it.title}」已恢复在售`,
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
              showToast(`已撤销，「${it.title}」恢复${prevSoldOut ? "售罄" : "在售"}`);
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
      <span>${escHtml(it.title)} <small class="muted-sm">${fmtMoney(it.price_yuan)}</small></span>
      <span class="dish-stepper">
        <button type="button" class="btn-ghost btn-sm" data-dec="${id}">−</button>
        <strong class="stepper-qty">${qty}</strong>
        <button type="button" class="btn-ghost btn-sm" data-inc="${id}">+</button>
      </span>
    `;
    list.appendChild(row);
  });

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
      ? `已抵扣优惠券 ¥${(discountCents / 100).toFixed(0)}`
      : totalQty > 0
        ? "点此核对清单与忌口"
        : "请点选菜品或上方大胶囊";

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
  document.getElementById("agent-reply-text").textContent = `${res.reply}（套餐参考合计 ${fmtMoney(res.suggested_bundle_yuan)}）`;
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
  showToast(`已整套加入 ${state.recommendedBundle.length} 款推荐餐品`);
});

document.getElementById("agent-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  askRecommendation(document.getElementById("agent-query").value);
});

document.getElementById("btn-order-voice")?.addEventListener("click", () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showToast("当前浏览器不支持语音问菜，请直接点上方 4 颗免打字胶囊");
    return;
  }
  const rec = new SR();
  rec.lang = "zh-CN";
  rec.onresult = (ev) => {
    askRecommendation(ev.results[0][0].transcript);
  };
  rec.start();
});

async function submitOrder() {
  const lines = [];
  state.cart.forEach((qty, item_id) => {
    if (qty > 0) lines.push({ item_id, qty });
  });
  if (!lines.length) {
    if (isMobileRoute) toggleDrawer(true);
    showError("请先点选菜品，或点上方免打字胶囊一键加购");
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
  state.selectedTastes.clear();
  document.querySelectorAll(".taste-chip").forEach((c) => c.classList.remove("is-on"));
  document.getElementById("taste-note").value = "";
  toggleDrawer(false);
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
      dockSubmit.textContent = "选好了 · 下单";
    }, 1800);
  }
  slot.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "nearest" });
  showToast(`已出单 ${order.order_no}，后厨看板同步响铃接单`);
  loadOrders();
  loadMembers();
}

document.getElementById("btn-submit-order")?.addEventListener("click", submitOrder);
document.getElementById("btn-dock-submit")?.addEventListener("click", submitOrder);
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
  const statusMap = { pending: "待接单", processing: "后厨制作中", completed: "已出餐" };

  if (!pageItems.length) {
    wrap.innerHTML = `<div class="state-box">当前筛选状态下暂无后厨订单</div>`;
  } else {
    pageItems.forEach((o) => {
      const row = document.createElement("div");
      row.className = `kitchen-row ${o.status === "pending" ? "is-pending" : ""}`;
      row.innerHTML = `
        <div class="kitchen-head">
          <span>${escHtml(o.order_no)} · ${escHtml(o.dining_mode === "takeout" ? "打包带走" : o.table_no)}</span>
          <span class="${o.status === "pending" ? "brand-ink" : o.status === "completed" ? "ok-ink" : "amber-ink"}">
            ${statusMap[o.status] || o.status} · ${fmtMoney(o.total_yuan)}
          </span>
        </div>
        <div class="kitchen-items">${o.lines.map((l) => `${escHtml(l.title)} ×${l.qty}`).join("、")}${o.taste_note ? `（备注：${escHtml(o.taste_note)}）` : ""}</div>
        <div class="kitchen-actions">
          ${
            o.status === "pending"
              ? `<button type="button" class="btn-brand-line btn-sm" data-st="processing" data-oid="${o.id}">接单下锅</button>`
              : o.status === "processing"
                ? `<span class="btn-ok-stamp">✓ 已接单 · 制作中</span>`
                : ""
          }
          ${
            o.status !== "completed"
              ? `<button type="button" class="btn-ghost btn-sm" data-st="completed" data-oid="${o.id}">确认出餐</button>`
              : `<span class="btn-ok-stamp">✓ 已完成出餐</span>`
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
        showToast(nextSt === "processing" ? "已接单下锅，后厨同步制作" : "已确认出餐");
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
  const data = await api("/api/orders?limit=100");
  state.orders = data.orders || [];
  renderKitchenOrders();
  renderOverview();
}

document.getElementById("btn-refresh-orders")?.addEventListener("click", loadOrders);
document.getElementById("btn-refresh-menu")?.addEventListener("click", loadMenu);

function connectKitchenSSE() {
  const es = new EventSource("/api/kitchen/stream");
  es.addEventListener("connected", () => {
    const el = document.getElementById("sse-status");
    if (el) el.textContent = "实时推单在线";
  });
  es.addEventListener("new_order", () => loadOrders());
  es.addEventListener("order_status", () => loadOrders());
  es.addEventListener("menu_updated", () => loadMenu());
  es.onerror = () => {
    const el = document.getElementById("sse-status");
    if (el) el.textContent = "本地轮询同步中";
  };
}

// ==================== 页面 4：店主语音记账、收支筛选分页与红黄绿灯备料 ====================
async function loginOwnerAccount(username, password) {
  const res = await api("/api/auth/owner-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  state.ownerToken = res.token;
  state.currentOwnerUser = res.owner.username;
  sessionStorage.removeItem("txj_owner_logged_out");
  localStorage.setItem("txj_owner_token", res.token);
  localStorage.setItem("txj_owner_user", res.owner.username);
  const badge = document.getElementById("owner-badge");
  if (badge) badge.textContent = res.owner.display_name;
  state.ledgerPage = 1;
  await refreshBookkeeping();
}

function renderLedgerTable() {
  const tbody = document.getElementById("ledger-tbody");
  const pager = document.getElementById("ledger-pager");
  if (!tbody) return;

  const rawFiltered = [];
  state.ledgerEntries.forEach((row, origIdx) => {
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
    tbody.innerHTML = `<tr><td colspan="5" class="state-box">${
      state.ledgerEntries.length
        ? "当前收支筛选条件下暂无流水"
        : "当前登录账户名下 0 笔账目（店主私有账本硬隔离生效中）"
    }</td></tr>`;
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
        showToast("已撤回该笔语音流水并重算报表");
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

async function refreshBookkeeping() {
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
    state.ownerToken = "";
    localStorage.removeItem("txj_owner_token");
    if (loginBox) loginBox.hidden = false;
    if (wsBox) wsBox.hidden = true;
    return;
  }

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
  document.getElementById("prep-reason-bar").textContent = `${prep.tomorrow_weather}${prep.tomorrow_is_weekend ? " · 周末客流高峰 (+18%)" : " · 工作日"}：${prep.weather_reason}`;

  const prepBox = document.getElementById("prep-list");
  if (!prep.suggestions.length) {
    prepBox.innerHTML = `<div class="state-box">当前账户暂无历史销量流水，无法跨账户读取陶老板经营数据</div>`;
  } else {
    const maxQty = Math.max(1, ...prep.suggestions.map((s) => Number(s.recommended_qty)));
    prepBox.innerHTML = prep.suggestions
      .map((s) => {
        const light = s.traffic_light || "amber";
        const label = s.light_label || "建议备货";
        const stockText =
          s.shortage_qty > 0
            ? `余 ${s.current_stock_qty}${s.unit} · 需补 ${s.shortage_qty}${s.unit}`
            : `余 ${s.current_stock_qty}${s.unit} · 免采`;
        return `<div class="prep-row">
          <div class="prep-top">
            <span>${escHtml(s.ingredient)} <small class="muted-sm">（明日建议 ${s.recommended_qty}${escHtml(s.unit)}）</small></span>
            <span class="light-badge ${light}">${escHtml(label)} · ${escHtml(stockText)}</span>
          </div>
          <div class="prep-track"><div class="prep-fill ${light}" style="width:${Math.min(100, Math.round((s.recommended_qty / maxQty) * 100))}%"></div></div>
          <div class="prep-why">${escHtml(s.reason)}</div>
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
  const padL = 36, padB = 24, padT = 16, padR = 16;
  const bw = (W - padL - padR) / series.length;

  series.forEach((d, i) => {
    const x = padL + i * bw + 8;
    const barW = Math.max(16, bw - 20);
    const ih = (d.income_yuan / maxVal) * (H - padT - padB);
    const eh = (d.expense_yuan / maxVal) * (H - padT - padB);
    ctx.fillStyle = isDark ? "rgba(52, 211, 153, 0.45)" : "rgba(21, 128, 61, 0.24)";
    ctx.fillRect(x, H - padB - ih, barW * 0.52, ih);
    ctx.fillStyle = isDark ? "rgba(240, 106, 75, 0.48)" : "rgba(200, 16, 46, 0.26)";
    ctx.fillRect(x + barW * 0.54, H - padB - eh, barW * 0.44, eh);
    ctx.fillStyle = isDark ? "#A9B2BE" : "#6e6e77";
    ctx.font = "11px -apple-system, sans-serif";
    ctx.fillText(d.date.slice(5), x, H - 7);
  });
}

document.getElementById("owner-login-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  await loginOwnerAccount(
    document.getElementById("owner-user").value.trim(),
    document.getElementById("owner-pass").value
  );
  showToast("店主私有账本已解锁");
});

document.getElementById("btn-login-isolated")?.addEventListener("click", async () => {
  await loginOwnerAccount("owner_other", "other2026");
  showToast("已登录隔离测试账户：陶老板账目 0 条可见");
});

document.getElementById("btn-switch-owner")?.addEventListener("click", async () => {
  if (state.currentOwnerUser === "owner_tao") {
    await loginOwnerAccount("owner_other", "other2026");
    showToast("已切至隔离测试账号：验证跨账户 0 数据可见");
  } else {
    await loginOwnerAccount("owner_tao", "taoxianju2026");
    showToast("已切回陶老板主账本");
  }
});

document.getElementById("btn-owner-logout")?.addEventListener("click", () => {
  state.ownerToken = "";
  localStorage.removeItem("txj_owner_token");
  sessionStorage.setItem("txj_owner_logged_out", "1");
  refreshBookkeeping();
  showToast("已锁定退出私有账本");
});

document.getElementById("btn-voice-submit")?.addEventListener("click", async () => {
  const txt = document.getElementById("voice-input").value.trim();
  if (!txt) return;
  const wave = document.getElementById("voice-wave");
  wave.hidden = false;
  try {
    const res = await api("/api/bookkeeping/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: txt, weather: document.getElementById("prep-weather").value }),
    });
    document.getElementById("voice-input").value = "";
    state.ledgerPage = 1;
    await refreshBookkeeping();
    showToast(`已拆解入账 ${res.parsed_count} 笔流水`);
  } finally {
    setTimeout(() => { wave.hidden = true; }, 420);
  }
});

document.getElementById("btn-mic")?.addEventListener("click", () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const wave = document.getElementById("voice-wave");
  if (!SR) {
    showToast("当前浏览器未开启麦克风听写，请直接输入或用右侧 15 句口语快输");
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
  showToast("明日菜场采购清单已复制，可直接发给送菜师傅");
});

document.getElementById("prep-weather")?.addEventListener("change", refreshBookkeeping);
document.getElementById("prep-weekend")?.addEventListener("change", refreshBookkeeping);

// ==================== 页面 5：熟客会员搜索、筛选与真实分页 ====================
function renderMemberCard() {
  const m = state.members.find((x) => x.member_code === state.selectedMemberCode) || state.members[0];
  if (!m) return;
  const activeCoupons = (m.coupons || []).filter((c) => c.status === "active");
  document.getElementById("mcard-front").innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <span style="font-size:11.5px;letter-spacing:0.06em;color:#9a3412;font-weight:600;">陶仙居 · 街坊熟客印章卡</span>
      <span style="font-size:12px;color:#6b6661;">${escHtml(m.member_code)}</span>
    </div>
    <div>
      <div style="font-size:16px;font-weight:700;margin-bottom:4px;">${escHtml(m.nickname)}</div>
      <div style="font-size:12px;color:#6b6661;">累计到店 ${m.order_count} 次 · 生日月日 ${escHtml(m.birthday_mmdd)}（免手机号）</div>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:flex-end;">
      <div>
        <span style="font-size:11px;color:#6b6661;">当前可用积分</span>
        <div style="display:flex;align-items:baseline;gap:4px;">
          <span style="font-size:20px;font-weight:700;color:#9a3412;font-variant-numeric:tabular-nums;">${m.points}</span>
          <span style="font-size:12px;color:#6b6661;">分</span>
        </div>
      </div>
      <span style="font-size:12px;color:#15803d;font-weight:600;">有效面券 ${activeCoupons.length} 张 · 点击翻面</span>
    </div>
  `;
  document.getElementById("mcard-back").innerHTML = `
    <div style="font-weight:600;color:#9a3412;">${escHtml(m.nickname)} · 权益核销与防骚扰开关</div>
    <div style="font-size:12px;color:#6b6661;">
      触达权限：<strong>${m.unsubscribed ? "已退订（红线锁定 0 推送，积分保留）" : m.consent_notify ? `顾客主动授权 (${escHtml(m.notify_channel)})` : "未授权（系统 100% 拦截）"}</strong>
    </div>
    <div style="font-size:12px;">有效面券：${activeCoupons.length ? activeCoupons.map((c) => `${escHtml(c.title)}(减${c.discount_yuan}元)`).join("、") : "暂无（满 50 积分可兑 5 元立减券）"}</div>
    <div style="display:flex;gap:8px;margin-top:4px;">
      <button type="button" class="btn-brand-line btn-sm" id="card-redeem-btn">50分兑5元券</button>
      ${!m.unsubscribed ? `<button type="button" class="btn-ghost btn-sm danger-text" id="card-unsub-btn">一步退订打扰</button>` : `<span class="muted-sm">已处退订保护态</span>`}
    </div>
  `;

  document.getElementById("card-redeem-btn")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    await api(`/api/members/${encodeURIComponent(m.member_code)}/redeem`, { method: "POST" });
    await loadMembers();
    showToast("已用 50 积分兑换 5 元立减券");
  });
  document.getElementById("card-unsub-btn")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    await api(`/api/members/${encodeURIComponent(m.member_code)}/unsubscribe`, { method: "POST" });
    await loadMembers();
    showToast(`${m.nickname} 已一步退订，原有积分与券完整保留`);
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
    ctx.fillStyle = isDark ? "#A9B2BE" : "#6b6661";
    ctx.font = '500 12px -apple-system, "PingFang SC", sans-serif';
    ctx.fillText("到店消费频次分布", 18, 22);
    ctx.fillText(`核心复购率走势 (${stats.repurchase_rate_percent})`, 290, 22);

    keys.forEach((k, idx) => {
      const x = 26 + idx * 78;
      const bh = (vals[idx] / maxV) * 82 * ease;
      ctx.fillStyle = idx === 0
        ? (isDark ? "rgba(169, 178, 190, 0.28)" : "rgba(110, 110, 119, 0.2)")
        : (isDark ? "rgba(240, 106, 75, 0.48)" : "rgba(154, 52, 18, 0.28)");
      ctx.fillRect(x, 126 - bh, 42, bh);
      ctx.fillStyle = isDark ? "#EFF2F7" : "#18181b";
      ctx.fillText(`${vals[idx]}人`, x + 8, 120 - bh);
      ctx.fillStyle = isDark ? "#A9B2BE" : "#6b6661";
      ctx.fillText(k, x + 6, 144);
    });

    const curvePts = [0.34, 0.42, 0.49, 0.55, stats.repurchase_rate];
    ctx.strokeStyle = isDark ? "#F06A4B" : "#9a3412";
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
      ctx.fillStyle = "#ffffff";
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
    tbody.innerHTML = `<tr><td colspan="6" class="state-box">没有符合筛选条件的熟客记录</td></tr>`;
  } else {
    pageItems.forEach((m) => {
      const tr = document.createElement("tr");
      const statusText = m.unsubscribed ? "已退订锁定" : m.consent_notify ? "已主动授权" : "未授权拦截";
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
        showToast("已一步退订，后续触达 100% 红线拦截");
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
    state.members.slice(0, 18).forEach((m) => {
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
  state.selectedMemberCode = res.member_code;
  state.memberPage = 1;
  await loadMembers();
  showToast(`一步入会完成：${res.member_code}，赠 20 积分${res.issued_coupon ? "与 8 元生日券" : ""}`);
});

document.getElementById("btn-send-remind")?.addEventListener("click", async () => {
  const msg = document.getElementById("remind-msg").value.trim();
  try {
    const res = await api("/api/members/remind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: msg }),
    });
    const blockedPreview = (res.blocked || [])
      .slice(0, 3)
      .map((b) => `${escHtml(b.nickname)}(${escHtml(b.reason)})`)
      .join("、");
    document.getElementById("remind-result").innerHTML =
      `<span class="ok-ink">✓ 已送达 ${res.sent_count} 位主动授权熟客</span> · ` +
      `<span class="brand-ink">红线自动拦截 ${res.blocked_count} 位（${blockedPreview || "0 骚扰"}）</span>`;
    showToast(`已合规送达 ${res.sent_count} 人，红线硬拦截 ${res.blocked_count} 人`);
  } catch (err) {
    document.getElementById("remind-result").innerHTML = `<span class="brand-ink">红线硬拦截：${escHtml(err.message)}</span>`;
  }
});

async function loadMenu() {
  const data = await api("/api/menu");
  state.menu = data.items || [];
  renderMenu();
  renderCart();
}

async function init() {
  try {
    const samplesRes = await api("/api/bookkeeping/voice-samples", { silentError: true });
    const vSel = document.getElementById("voice-sample-select");
    if (vSel && samplesRes.samples) {
      samplesRes.samples.forEach((s) => {
        const opt = document.createElement("option");
        opt.value = s.text;
        opt.textContent = `${s.id} · ${s.text.slice(0, 18)}…`;
        vSel.appendChild(opt);
      });
      vSel.addEventListener("change", () => {
        if (vSel.value) document.getElementById("voice-input").value = vSel.value;
      });
    }
  } catch {}

  await Promise.all([loadMenu(), loadOrders(), loadMembers()]);

  if (!isMobileRoute) {
    if (!state.ownerToken && sessionStorage.getItem("txj_owner_logged_out") !== "1") {
      await loginOwnerAccount("owner_tao", "taoxianju2026").catch(() => {});
    } else if (state.ownerToken) {
      await refreshBookkeeping().catch(() => {});
    }
  }

  connectKitchenSSE();
}

init();

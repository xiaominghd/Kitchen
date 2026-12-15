(() => {
  'use strict';

  // -------------------------------------------------------------------------
  // Constants
  // -------------------------------------------------------------------------

  const ACTIVE_STATUSES = new Set(['pending', 'accepted', 'cooking']);
  const STATUS_LABEL = {
    pending: '等待接单',
    accepted: '已接单',
    cooking: '烹饪中',
    done: '已开饭',
    cancelled: '已取消'
  };
  const TRACKER_COPY = {
    pending: {
      title: '订单已经递到厨房',
      sub: '等大厨接单，想加菜可以直接挑，会并进这一单。'
    },
    accepted: {
      title: '大厨接单啦',
      sub: '正在备料，马上开火，还可以继续加菜。'
    },
    cooking: {
      title: '灶上正香着',
      sub: '这一单正在做，马上就能开饭。'
    }
  };
  const PROGRESS_LABELS = ['已下单', '已接单', '烹饪中', '开饭'];
  const SERVE_CHOICES = [
    { minutes: 0, label: '尽快开饭' },
    { minutes: 30, label: '30 分钟后' },
    { minutes: 60, label: '1 小时后' },
    { minutes: 90, label: '1.5 小时后' },
    { minutes: 120, label: '2 小时后' }
  ];
  const FAVORITES_KEY = 'xld-order-favorites';
  const CART_KEY = 'xld-order-cart';
  const CELEBRATE_COLORS = ['#E7633C', '#F3C46B', '#6D8B63', '#F3A9A0', '#C9A36A', '#A9C3B0'];
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
  const BASE_TITLE = '小两口食堂 · 今天想吃点什么';
  const FOCUSABLE_SELECTOR = 'a[href], button, input, textarea, select, [tabindex]:not([tabindex="-1"])';

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  const state = {
    menu: null,
    dishMap: new Map(),
    menuSignature: '',
    orders: [],
    booted: false,
    booting: false,
    fatalVisible: false,
    favorites: new Set(),
    cart: new Map(),
    filter: { category: 'all', query: '', favOnly: false },
    sheetOpen: false,
    sheetMode: 'new',
    sheetOrderId: null,
    sheetError: '',
    sheetTrigger: null,
    note: '',
    serveAfterMinutes: 0,
    submitting: false,
    confirmOpen: false,
    confirmTrigger: null,
    confirmCallback: null,
    celebrateOpen: false,
    celebrateTimer: null,
    celebrateTrigger: null,
    actionBusy: false,
    syncing: false,
    lastSyncAt: 0,
    connection: 'connecting',
    eventSource: null
  };

  // -------------------------------------------------------------------------
  // Tiny helpers
  // -------------------------------------------------------------------------

  function $(id) {
    return document.getElementById(id);
  }

  function icon(name, className = '') {
    const paths = {
      plus: '<path d="M12 5v14M5 12h14"/>',
      minus: '<path d="M5 12h14"/>',
      heart: '<path d="M12 20s-7-4.4-7-9.3A3.9 3.9 0 0 1 12 8a3.9 3.9 0 0 1 7 2.7C19 15.6 12 20 12 20Z"/>',
      close: '<path d="M6 6l12 12M18 6 6 18"/>',
      clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.1 1.9"/>',
      bell: '<path d="M6.5 16.5h11l-1.2-1.7V10a4.3 4.3 0 0 0-8.6 0v4.8l-1.2 1.7Z"/><path d="M10 19.5a2 2 0 0 0 4 0"/>',
      refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6L20 8.5M20 4v4.5h-4.5"/>',
      message: '<path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 9 9 0 0 1-3.2-.6L4 20l1.4-4A7.2 7.2 0 0 1 4.5 12a7.5 7.5 0 0 1 8-7.5 7.5 7.5 0 0 1 7.5 7Z"/>',
      info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.8h.01"/>',
      check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
      sparkles: '<path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z"/><path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z"/>',
      arrowRight: '<path d="M5 12h13M13 6l6 6-6 6"/>'
    };
    return `<svg class="icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`;
  }

  function safeGet(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // 无痕模式等场景下存储不可用，不影响点餐。
    }
  }

  function safeRemove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      // 忽略。
    }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[character]));
  }

  function pad2(number) {
    return String(number).padStart(2, '0');
  }

  function timeWord() {
    const hour = new Date().getHours();
    return hour >= 16 || hour < 4 ? '今晚' : '今天';
  }

  function dateLabel(date = new Date()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 · ${WEEKDAYS[date.getDay()]}`;
  }

  function fmtTime(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '--:--';
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  function sameLocalDay(a, b) {
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  }

  function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    if (sameLocalDay(date, now)) return `今天 ${fmtTime(date)}`;
    if (date.getFullYear() === now.getFullYear()) {
      return `${date.getMonth() + 1}月${date.getDate()}日 ${fmtTime(date)}`;
    }
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${fmtTime(date)}`;
  }

  function sortOrders(list) {
    return [...(list || [])].sort((a, b) => {
      const delta = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      return delta !== 0 ? delta : (Number(b.number) || 0) - (Number(a.number) || 0);
    });
  }

  function getActiveOrder(list = state.orders) {
    return (list || []).find((order) => ACTIVE_STATUSES.has(order.status)) || null;
  }

  function getLastDoneOrder() {
    const done = state.orders.filter((order) => order.status === 'done');
    if (done.length === 0) return null;
    done.sort((a, b) => {
      const left = new Date(b.doneAt || b.updatedAt || b.createdAt).getTime();
      const right = new Date(a.doneAt || a.updatedAt || a.createdAt).getTime();
      return left - right;
    });
    return done[0];
  }

  function orderSignature(list) {
    return sortOrders(list)
      .map((order) => {
        const items = (order.items || []).map((item) => `${item.id}x${item.qty}`).join(',');
        return `${order.id}:${order.status}:${order.updatedAt || ''}:${items}`;
      })
      .join('|');
  }

  function sumQty(items) {
    return (items || []).reduce((total, item) => total + (Number(item.qty) || 0), 0);
  }

  function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function isVisibleElement(element) {
    return element instanceof HTMLElement && element.isConnected && element.getClientRects().length > 0;
  }

  function getArtStyle(colors) {
    const first = Array.isArray(colors) && COLOR_RE.test(colors[0] || '') ? colors[0] : '#FFE4D5';
    const second = Array.isArray(colors) && COLOR_RE.test(colors[1] || '') ? colors[1] : '#F4A983';
    return `--art-a:${first};--art-b:${second}`;
  }

  // -------------------------------------------------------------------------
  // Local data (cart + favorites)
  // -------------------------------------------------------------------------

  function persistCart() {
    const serializable = {};
    for (const [id, qty] of state.cart) {
      if (state.dishMap.has(id) && qty > 0) serializable[id] = qty;
    }
    if (Object.keys(serializable).length === 0) {
      safeRemove(CART_KEY);
    } else {
      safeSet(CART_KEY, JSON.stringify(serializable));
    }
  }

  function restoreCart() {
    state.cart.clear();
    const raw = safeGet(CART_KEY);
    if (!raw) return;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      safeRemove(CART_KEY);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      safeRemove(CART_KEY);
      return;
    }
    let changed = false;
    for (const [id, value] of Object.entries(parsed)) {
      const qty = Math.min(9, Math.max(0, Math.floor(Number(value) || 0)));
      if (state.dishMap.has(id) && qty > 0) {
        state.cart.set(id, qty);
      } else {
        changed = true;
      }
    }
    if (changed) persistCart();
  }

  function cartLines() {
    const lines = [];
    for (const [id, qty] of state.cart) {
      const dish = state.dishMap.get(id);
      if (dish && qty > 0) lines.push({ dish, qty });
    }
    return lines;
  }

  function cartCount() {
    let total = 0;
    for (const qty of state.cart.values()) total += qty;
    return total;
  }

  function estimateCartMinutes() {
    const lines = cartLines();
    if (lines.length === 0) return 0;
    const base = Math.max(...lines.map((line) => Number(line.dish.minutes) || 10));
    const extraLines = Math.max(0, lines.length - 1);
    const extraQty = Math.max(0, lines.reduce((total, line) => total + line.qty, 0) - lines.length);
    return base + extraLines * 5 + extraQty * 3;
  }

  function persistFavorites() {
    if (state.favorites.size === 0) {
      safeRemove(FAVORITES_KEY);
    } else {
      safeSet(FAVORITES_KEY, JSON.stringify([...state.favorites]));
    }
  }

  function restoreFavorites() {
    state.favorites.clear();
    const raw = safeGet(FAVORITES_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        safeRemove(FAVORITES_KEY);
        return;
      }
      for (const value of parsed) {
        if (typeof value === 'string' && value.trim()) state.favorites.add(value.trim());
      }
    } catch {
      safeRemove(FAVORITES_KEY);
    }
  }

  function existingFavoriteCount() {
    let total = 0;
    for (const id of state.favorites) {
      if (state.dishMap.has(id)) total += 1;
    }
    return total;
  }

  // -------------------------------------------------------------------------
  // Menu
  // -------------------------------------------------------------------------

  function normalizeMenuPayload(data) {
    const rawCategories = data && Array.isArray(data.categories) ? data.categories : [];
    const rawDishes = data && Array.isArray(data.dishes) ? data.dishes : [];

    const categories = [];
    const categoryIds = new Set();
    for (const raw of rawCategories) {
      if (!raw || typeof raw !== 'object') continue;
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      if (!id || id === 'all' || categoryIds.has(id)) continue;
      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (!name) continue;
      categoryIds.add(id);
      categories.push({
        id,
        name,
        emoji: (typeof raw.emoji === 'string' && raw.emoji.trim()) || '🍽️'
      });
    }
    if (categories.length === 0) {
      categories.push({ id: 'home', name: '家常菜', emoji: '🍚' });
      categoryIds.add('home');
    }

    const dishes = [];
    const dishIds = new Set();
    for (const raw of rawDishes) {
      if (!raw || typeof raw !== 'object') continue;
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (!id || !name || dishIds.has(id)) continue;

      let category = typeof raw.category === 'string' ? raw.category.trim() : '';
      if (!categoryIds.has(category)) category = categories[0].id;

      const minutes =
        Number.isInteger(raw.minutes) && raw.minutes >= 1 && raw.minutes <= 240
          ? raw.minutes
          : 10;
      const colors =
        Array.isArray(raw.colors) &&
        raw.colors.length === 2 &&
        raw.colors.every((color) => typeof color === 'string' && COLOR_RE.test(color.trim()))
          ? raw.colors.map((color) => color.trim())
          : ['#FFE4D5', '#F4A983'];

      dishIds.add(id);
      dishes.push({
        id,
        name,
        emoji: (typeof raw.emoji === 'string' && raw.emoji.trim()) || '🍽️',
        category,
        description: typeof raw.description === 'string' ? raw.description.trim() : '',
        tag: typeof raw.tag === 'string' ? raw.tag.trim() : '',
        minutes,
        difficulty: (typeof raw.difficulty === 'string' && raw.difficulty.trim()) || '简单',
        colors
      });
    }

    return { categories, dishes };
  }

  function menuSignature(menu) {
    return JSON.stringify({
      categories: menu.categories.map((category) => [category.id, category.name, category.emoji]),
      dishes: menu.dishes.map((dish) => [
        dish.id,
        dish.name,
        dish.emoji,
        dish.category,
        dish.description,
        dish.tag,
        dish.minutes,
        dish.difficulty,
        dish.colors
      ])
    });
  }

  function applyMenu(data, options = {}) {
    const source = options.source || 'sse';
    const next = normalizeMenuPayload(data);
    const signature = menuSignature(next);
    if (state.menu && signature === state.menuSignature) return false;

    state.menu = next;
    state.menuSignature = signature;
    state.dishMap = new Map(next.dishes.map((dish) => [dish.id, dish]));

    if (state.filter.category !== 'all' && !next.categories.some((category) => category.id === state.filter.category)) {
      state.filter.category = 'all';
    }

    let favoritesChanged = false;
    for (const id of [...state.favorites]) {
      if (!state.dishMap.has(id)) {
        state.favorites.delete(id);
        favoritesChanged = true;
      }
    }
    if (favoritesChanged) persistFavorites();

    let removedCartCount = 0;
    for (const id of [...state.cart.keys()]) {
      if (!state.dishMap.has(id)) {
        state.cart.delete(id);
        removedCartCount += 1;
      }
    }
    if (removedCartCount > 0) persistCart();

    if (state.booted) {
      renderMenuHeader();
      renderCategories();
      renderFavFilter();
      renderResultBar();
      renderDishGrid();
      renderCartBar();
      if (state.sheetOpen) {
        if (cartCount() === 0) closeSheet();
        else renderSheet();
      }
      if (source === 'sse') {
        if (removedCartCount > 0) {
          showToast(`菜单更新了，购物车里有 ${removedCartCount} 道菜被拿掉了。`, 'info', 4500);
        } else {
          showToast('菜单更新了，看看有没有新菜。', 'info');
        }
      }
    }

    return true;
  }

  function filteredDishes() {
    if (!state.menu) return [];
    const terms = state.filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const categoryNames = new Map(state.menu.categories.map((category) => [category.id, category.name]));
    return state.menu.dishes.filter((dish) => {
      if (state.filter.category !== 'all' && dish.category !== state.filter.category) return false;
      if (state.filter.favOnly && !state.favorites.has(dish.id)) return false;
      if (terms.length > 0) {
        const haystack = [
          dish.name,
          dish.tag,
          dish.description,
          dish.difficulty,
          categoryNames.get(dish.category) || '',
          dish.emoji
        ].join(' ').toLowerCase();
        if (!terms.every((term) => haystack.includes(term))) return false;
      }
      return true;
    });
  }

  // -------------------------------------------------------------------------
  // Requests
  // -------------------------------------------------------------------------

  async function api(path, options = {}) {
    const requestOptions = {
      cache: 'no-store',
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      }
    };
    let response;
    try {
      response = await fetch(path, requestOptions);
    } catch {
      const error = new Error('网络没有连上，再试一次吧。');
      error.code = 'NETWORK_ERROR';
      throw error;
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const error = new Error((payload && payload.error) || '请求没有成功，再试一次吧。');
      error.status = response.status;
      error.code = payload && payload.code;
      throw error;
    }
    return payload;
  }

  // -------------------------------------------------------------------------
  // Chrome / rail
  // -------------------------------------------------------------------------

  function updateClockLabels() {
    const greetingWhen = $('greetingWhen');
    if (greetingWhen) greetingWhen.textContent = timeWord();
    const stamp = $('dateStamp');
    if (stamp) stamp.textContent = dateLabel();
  }

  function setConnection(next) {
    if (!['connecting', 'online', 'offline'].includes(next)) return;
    state.connection = next;
    const node = $('connection');
    const text = $('connectionText');
    if (!node || !text) return;
    node.dataset.state = next;
    if (next === 'online') {
      text.textContent = '实时同步';
      node.title = '已连接，订单和菜单会实时同步';
    } else if (next === 'offline') {
      text.textContent = '重连中…';
      node.title = '连接暂时断开了，正在自动重连';
    } else {
      text.textContent = '连接中';
      node.title = '正在连接小食堂服务';
    }
  }

  function updateDocumentTitle() {
    const active = getActiveOrder();
    let title = BASE_TITLE;
    if (active) {
      if (active.status === 'pending') title = '等待接单 · 小两口食堂';
      else if (active.status === 'accepted') title = '大厨已接单 · 小两口食堂';
      else if (active.status === 'cooking') title = '正在烹饪 · 小两口食堂';
    }
    document.title = title;
  }

  function syncRail() {
    const rail = document.querySelector('.table-rail');
    const layout = document.querySelector('.layout');
    if (!rail || !layout) return;
    const hasRail = Boolean(getActiveOrder() || getLastDoneOrder());
    rail.hidden = !hasRail;
    layout.classList.toggle('has-rail', hasRail);
  }

  // -------------------------------------------------------------------------
  // Rendering: order rail
  // -------------------------------------------------------------------------

  function renderOrderSlot() {
    const slot = $('orderSlot');
    if (!slot) return;
    const order = getActiveOrder();
    if (!order) {
      slot.innerHTML = '';
      return;
    }

    const copy = TRACKER_COPY[order.status] || TRACKER_COPY.pending;
    const statusIndex = Math.max(0, ['pending', 'accepted', 'cooking', 'done'].indexOf(order.status));
    const progress = (statusIndex / (PROGRESS_LABELS.length - 1)) * 100;
    const steps = PROGRESS_LABELS.map((label, index) => {
      const className = index < statusIndex ? 'is-done' : index === statusIndex ? 'is-current' : '';
      return `<div class="p-step ${className}"><span class="p-dot" aria-hidden="true"></span><span>${label}</span></div>`;
    }).join('');
    const items = order.items.map((item) => `
      <li class="order-item">
        <span class="order-item-emoji" aria-hidden="true">${escapeHtml(item.emoji || '🍽️')}</span>
        <span class="order-item-name">${escapeHtml(item.name)}</span>
        <span class="order-item-qty">× ${Number(item.qty) || 1}</span>
      </li>
    `).join('');
    const note = order.note
      ? `<div class="order-note">${icon('message')}<div><strong>给大厨的话</strong><span class="order-note-body">${escapeHtml(order.note)}</span></div></div>`
      : '';
    const cancel = order.status === 'pending'
      ? `<button class="btn btn-quiet btn-sm danger-text" type="button" data-action="cancel-order" data-id="${escapeHtml(order.id)}">取消这一单</button>`
      : '';

    slot.innerHTML = `
      <section class="order-card" tabindex="-1" aria-label="正在进行的订单 ${escapeHtml(order.number)}">
        <div class="order-head">
          <div>
            <p class="eyebrow">正在这一桌</p>
            <div class="order-number">订单 <strong>#${escapeHtml(order.number)}</strong></div>
          </div>
          <span class="status-badge status-${escapeHtml(order.status)}"><i class="status-dot" aria-hidden="true"></i>${escapeHtml(STATUS_LABEL[order.status] || order.status)}</span>
        </div>
        <h2 class="order-headline">${escapeHtml(copy.title)}</h2>
        <p class="order-sub">${escapeHtml(copy.sub)}</p>
        <div class="order-progress" role="img" aria-label="订单进度：${escapeHtml(PROGRESS_LABELS[statusIndex] || '')}">
          <div class="order-progress-track" aria-hidden="true"><span style="width:${progress}%"></span></div>
          <div class="order-progress-steps">${steps}</div>
        </div>
        <ul class="order-items" aria-label="这一单的菜">${items}</ul>
        ${note}
        <div class="order-meta">
          <span>${icon('clock')} ${fmtTime(order.createdAt)} 下单</span>
          <span>${icon('bell')} ${escapeHtml(serveLabel(order))}</span>
        </div>
        <div class="order-actions">
          <button class="btn btn-soft btn-sm" type="button" data-action="browse-menu">${icon('plus')} 继续加菜</button>
          ${cancel}
        </div>
      </section>
    `;
  }

  function renderMemory() {
    const slot = $('memorySlot');
    if (!slot) return;
    const last = getLastDoneOrder();
    if (!last) {
      slot.innerHTML = '';
      return;
    }
    const doneAt = last.doneAt || last.updatedAt || last.createdAt;
    const emojis = last.items
      .slice(0, 3)
      .map((item) => `<span class="memory-emoji" aria-hidden="true">${escapeHtml(item.emoji || '🍽️')}</span>`)
      .join('');
    const extra = last.items.length > 3
      ? `<span class="memory-emoji memory-more" aria-hidden="true">+${last.items.length - 3}</span>`
      : '';
    const names = last.items
      .map((item) => `${item.name}${(Number(item.qty) || 1) > 1 ? ` ×${item.qty}` : ''}`)
      .join('、');
    const active = getActiveOrder();

    slot.innerHTML = `
      <section class="memory-card" aria-label="上次吃得不错">
        <p class="eyebrow">LAST TIME</p>
        <h2>上次吃得不错</h2>
        <p class="memory-sub">${escapeHtml(formatDateTime(doneAt))} 开饭 · ${last.items.length} 道菜</p>
        <div class="memory-emojis">${emojis}${extra}</div>
        <p class="memory-names">${escapeHtml(names)}</p>
        ${active ? '<p class="memory-hint">照旧来一份会先放进购物车，再并进现在这一单。</p>' : ''}
        <button class="btn btn-soft memory-btn" type="button" data-action="reorder" data-order-id="${escapeHtml(last.id)}">${icon('refresh')} 照旧来一份</button>
      </section>
    `;
  }

  function serveLabel(order) {
    if (!order.serveAfterMinutes) return '尽快开饭';
    const created = new Date(order.createdAt).getTime();
    if (Number.isNaN(created)) return `约 ${order.serveAfterMinutes} 分钟后开饭`;
    const target = new Date(created + order.serveAfterMinutes * 60000);
    return `希望 ${fmtTime(target)} 左右开饭`;
  }

  // -------------------------------------------------------------------------
  // Rendering: menu
  // -------------------------------------------------------------------------

  function renderMenuHeader() {
    const summary = $('menuSummary');
    if (!summary) return;
    if (!state.menu) {
      summary.textContent = '正在翻开菜单…';
      return;
    }
    const total = state.menu.dishes.length;
    const categories = state.menu.categories.length;
    summary.textContent = total > 0
      ? `${total} 道菜 · ${categories} 个分类，今天想吃什么？`
      : `${categories} 个分类，菜单还在准备中。`;

    const randomBtn = $('randomBtn');
    if (randomBtn) {
      const pool = filteredDishes();
      randomBtn.disabled = pool.length === 0;
      randomBtn.title = pool.length > 0 ? '从当前筛选结果里随机选一道' : '当前没有可选的菜';
    }
  }

  function renderCategories() {
    const row = $('categoryRow');
    if (!row) return;
    if (!state.menu) {
      row.innerHTML = '';
      return;
    }
    const counts = new Map();
    for (const dish of state.menu.dishes) {
      counts.set(dish.category, (counts.get(dish.category) || 0) + 1);
    }
    const allActive = state.filter.category === 'all';
    const chips = [
      `<button class="cat-chip ${allActive ? 'is-active' : ''}" type="button" data-action="select-category" data-category="all" aria-pressed="${allActive}"><span class="cat-emoji" aria-hidden="true">✨</span><span>全部</span><span class="cat-count">${state.menu.dishes.length}</span></button>`
    ];
    for (const category of state.menu.categories) {
      const active = state.filter.category === category.id;
      chips.push(`<button class="cat-chip ${active ? 'is-active' : ''}" type="button" data-action="select-category" data-category="${escapeHtml(category.id)}" aria-pressed="${active}"><span class="cat-emoji" aria-hidden="true">${escapeHtml(category.emoji || '🍽️')}</span><span>${escapeHtml(category.name)}</span><span class="cat-count">${counts.get(category.id) || 0}</span></button>`);
    }
    row.innerHTML = chips.join('');
  }

  function updateCategoryButtons() {
    const row = $('categoryRow');
    if (!row) return;
    row.querySelectorAll('.cat-chip[data-category]').forEach((chip) => {
      const active = chip.dataset.category === state.filter.category;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function renderFavFilter() {
    const button = $('favFilter');
    if (!button) return;
    const count = existingFavoriteCount();
    button.classList.toggle('is-active', state.filter.favOnly);
    button.setAttribute('aria-pressed', state.filter.favOnly ? 'true' : 'false');
    const countNode = $('favCount');
    if (countNode) countNode.textContent = String(count);
  }

  function renderResultBar() {
    const bar = $('resultBar');
    if (!bar) return;
    const query = state.filter.query.trim();
    const categoryId = state.filter.category;
    const category = state.menu && categoryId !== 'all'
      ? state.menu.categories.find((item) => item.id === categoryId)
      : null;
    const parts = [];
    if (query) parts.push(`搜索「${query}」`);
    if (category) parts.push(category.name);
    if (state.filter.favOnly) parts.push('只看收藏');
    if (parts.length === 0) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    const count = filteredDishes().length;
    bar.innerHTML = `<span>${parts.map(escapeHtml).join(' · ')} · 共 <strong>${count}</strong> 道</span><button class="text-btn" type="button" data-action="reset-filters">清空筛选</button>`;
    bar.hidden = false;
  }

  function captureFocus(container) {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !container.contains(active)) return null;
    const actionNode = active.closest('[data-action]');
    if (!actionNode || !actionNode.dataset.action) return null;
    return {
      action: actionNode.dataset.action,
      id: actionNode.dataset.id || '',
      orderId: actionNode.dataset.orderId || ''
    };
  }

  function restoreFocus(container, info) {
    if (!info) return;
    const nodes = container.querySelectorAll(`[data-action="${info.action}"]`);
    for (const node of nodes) {
      if ((node.dataset.id || '') !== info.id) continue;
      if ((node.dataset.orderId || '') !== info.orderId) continue;
      if (!node.disabled && node.getClientRects().length > 0) {
        node.focus({ preventScroll: true });
      }
      return;
    }
  }

  function renderEmptyState() {
    const info = emptyStateInfo();
    const buttons = info.buttons
      .map((button) => `<button class="btn btn-${button.style}" type="button" data-action="${button.action}">${escapeHtml(button.label)}</button>`)
      .join('');
    return `
      <div class="empty-icon" aria-hidden="true">${escapeHtml(info.glyph)}</div>
      <h3>${escapeHtml(info.title)}</h3>
      <p>${escapeHtml(info.text)}</p>
      <div class="empty-actions">${buttons}</div>
    `;
  }

  function emptyStateInfo() {
    const menu = state.menu;
    const dishes = menu ? menu.dishes : [];
    const query = state.filter.query.trim();
    const categoryId = state.filter.category;
    const favOnly = state.filter.favOnly;
    const favoriteCount = existingFavoriteCount();

    if (dishes.length === 0) {
      return {
        glyph: '🍽️',
        title: '菜单还在准备中',
        text: '大厨还没把菜放进来，稍等一会儿再来看看。',
        buttons: [{ action: 'refresh-menu', label: '刷新菜单', style: 'soft' }]
      };
    }

    if (favOnly && favoriteCount === 0) {
      return {
        glyph: '♡',
        title: '收藏夹还是空的',
        text: '看到心动的菜，点一下卡片上的小爱心，下次就能在这里找到它。',
        buttons: [{ action: 'reset-filters', label: '去看看全部菜品', style: 'primary' }]
      };
    }

    if (query || categoryId !== 'all' || favOnly) {
      const category = menu && categoryId !== 'all'
        ? menu.categories.find((item) => item.id === categoryId)
        : null;
      const labels = [];
      if (category) labels.push(`分类「${category.name}」`);
      if (query) labels.push(`搜索「${query}」`);
      if (favOnly) labels.push('只看收藏');
      return {
        glyph: '🔎',
        title: '没有找到合适的菜',
        text: `${labels.join('、')} 下暂时没有菜，换个关键词或清空筛选再试试。`,
        buttons: [{ action: 'reset-filters', label: '清空筛选', style: 'primary' }]
      };
    }

    return {
      glyph: '🍽️',
      title: '菜单还是空的',
      text: '等大厨加几道菜再来看看吧。',
      buttons: [{ action: 'refresh-menu', label: '刷新菜单', style: 'soft' }]
    };
  }

  function renderDishGrid() {
    const grid = $('dishGrid');
    const empty = $('dishEmpty');
    if (!grid) return;
    const dishes = filteredDishes();
    const focusInfo = captureFocus(grid);
    grid.innerHTML = dishes.map(renderDishCard).join('');
    grid.hidden = dishes.length === 0;
    if (empty) {
      if (dishes.length === 0) {
        empty.innerHTML = renderEmptyState();
        empty.hidden = false;
      } else {
        empty.hidden = true;
        empty.innerHTML = '';
      }
    }
    restoreFocus(grid, focusInfo);
  }

  function renderDishCard(dish) {
    const qty = state.cart.get(dish.id) || 0;
    const favorited = state.favorites.has(dish.id);
    const minutes = Number(dish.minutes) || 10;
    return `
      <article class="dish-card ${qty > 0 ? 'is-chosen' : ''}" data-dish-id="${escapeHtml(dish.id)}" style="${getArtStyle(dish.colors)}">
        <div class="dish-art">
          <span class="dish-emoji" aria-hidden="true">${escapeHtml(dish.emoji || '🍽️')}</span>
          <button class="fav-btn ${favorited ? 'is-active' : ''}" type="button" data-action="toggle-fav" data-id="${escapeHtml(dish.id)}" aria-pressed="${favorited}" aria-label="${favorited ? '取消收藏' : '收藏'}菜品：${escapeHtml(dish.name)}">${icon('heart')}</button>
        </div>
        <div class="dish-info">
          <div class="dish-meta">
            ${dish.tag ? `<span class="dish-tag">${escapeHtml(dish.tag)}</span>` : ''}
            <span class="dish-difficulty">${escapeHtml(dish.difficulty || '简单')}</span>
          </div>
          <h3 class="dish-name">${escapeHtml(dish.name)}</h3>
          ${dish.description ? `<p class="dish-desc">${escapeHtml(dish.description)}</p>` : ''}
          <div class="dish-foot">
            <span class="dish-time">${icon('clock')} 约 ${escapeHtml(minutes)} 分钟</span>
            ${qty > 0 ? stepperMarkup(dish, qty, false) : addButtonMarkup(dish, false)}
          </div>
        </div>
      </article>
    `;
  }

  function stepperMarkup(dish, qty, disabled) {
    const off = disabled ? ' disabled' : '';
    return `
      <div class="stepper" role="group" aria-label="${escapeHtml(dish.name)} 数量">
        <button class="stepper-btn" type="button" data-action="dec-dish" data-id="${escapeHtml(dish.id)}" aria-label="减少一份${escapeHtml(dish.name)}"${off}>${icon('minus')}</button>
        <span class="stepper-qty" aria-live="polite">${qty}</span>
        <button class="stepper-btn" type="button" data-action="add-dish" data-id="${escapeHtml(dish.id)}" aria-label="再加一份${escapeHtml(dish.name)}"${off}>${icon('plus')}</button>
      </div>
    `;
  }

  function addButtonMarkup(dish, disabled) {
    const off = disabled ? ' disabled' : '';
    return `<button class="add-btn" type="button" data-action="add-dish" data-id="${escapeHtml(dish.id)}" aria-label="把${escapeHtml(dish.name)}加入这一单"${off}>${icon('plus')}<span>加入</span></button>`;
  }

  // -------------------------------------------------------------------------
  // Rendering: cart bar + sheet
  // -------------------------------------------------------------------------

  function renderCartBar() {
    const bar = $('cartBar');
    if (!bar) return;
    const count = cartCount();
    const visible = state.booted && count > 0;
    bar.hidden = !visible;
    document.body.classList.toggle('has-cart', visible);
    if (!visible) return;

    const active = getActiveOrder();
    const lines = cartLines().length;
    const estimate = estimateCartMinutes();
    const kicker = $('cartBarKicker');
    const title = $('cartBarTitle');
    const sub = $('cartBarSub');
    const button = $('cartBarBtn');
    if (kicker) kicker.textContent = active ? `加菜 · #${active.number}` : '购物车';
    if (title) title.textContent = `共 ${count} 份`;
    if (sub) sub.textContent = `${lines} 道菜 · 预计约 ${estimate} 分钟`;
    if (button) {
      button.textContent = active ? '加到这一单' : '去确认';
      button.setAttribute(
        'aria-label',
        active ? `把这 ${count} 份菜加到订单 #${active.number}` : `确认这一单，共 ${count} 份`
      );
    }
  }

  function renderSheet() {
    const sheet = $('orderSheet');
    if (!sheet) return;
    const lines = cartLines();
    if (lines.length === 0) {
      closeSheet();
      return;
    }

    const active = getActiveOrder();
    const mode = active ? 'add' : 'new';
    state.sheetMode = mode;
    state.sheetOrderId = active ? active.id : null;

    const count = cartCount();
    const estimate = estimateCartMinutes();
    const focusInfo = captureFocus(sheet);
    const noteFieldBefore = document.activeElement;
    const noteWasFocused = Boolean(noteFieldBefore && noteFieldBefore.id === 'sheetNote');
    let noteStart = null;
    let noteEnd = null;
    if (noteWasFocused) {
      noteStart = noteFieldBefore.selectionStart;
      noteEnd = noteFieldBefore.selectionEnd;
    }

    const linesHtml = lines.map(({ dish, qty }) => `
      <li class="sheet-line">
        <span class="sheet-line-emoji" aria-hidden="true">${escapeHtml(dish.emoji || '🍽️')}</span>
        <div class="sheet-line-info">
          <strong>${escapeHtml(dish.name)}</strong>
          <span>约 ${escapeHtml(Number(dish.minutes) || 10)} 分钟</span>
        </div>
        ${stepperMarkup(dish, qty, state.submitting)}
      </li>
    `).join('');

    const serveHtml = SERVE_CHOICES.map((choice) => {
      const activeChoice = choice.minutes === state.serveAfterMinutes;
      return `<button class="choice-chip ${activeChoice ? 'is-active' : ''}" type="button" data-action="select-serve" data-minutes="${choice.minutes}" aria-pressed="${activeChoice}">${escapeHtml(choice.label)}</button>`;
    }).join('');

    const newOrderFields = mode === 'new'
      ? `
        <fieldset class="sheet-field">
          <legend class="field-label">想什么时候开饭</legend>
          <div class="choice-row">${serveHtml}</div>
        </fieldset>
        <div class="sheet-field">
          <label class="field-label" for="sheetNote">给大厨的话 <small>可选</small></label>
          <textarea class="note-input" id="sheetNote" maxlength="200" rows="3" placeholder="少辣、多放肉、今天想喝点热汤……">${escapeHtml(state.note)}</textarea>
          <div class="char-count"><span id="noteCount">${state.note.length}</span>/200</div>
        </div>
      `
      : '';

    const notice = mode === 'add' && active
      ? `<div class="sheet-notice">${icon('info')}<span>加到订单 #${escapeHtml(active.number)}，原来的备注和开饭时间不变。</span></div>`
      : '';
    const error = state.sheetError
      ? `<div class="form-error" role="alert">${icon('info')}<span>${escapeHtml(state.sheetError)}</span></div>`
      : '';

    sheet.innerHTML = `
      <div class="sheet-grip" aria-hidden="true"></div>
      <header class="sheet-head">
        <div>
          <p class="eyebrow">${mode === 'add' ? 'ADD TO ORDER' : 'YOUR ORDER'}</p>
          <h2 id="sheetTitle">${mode === 'add' ? '再加几道' : '确认这一单'}</h2>
          <p>${mode === 'add' ? '加菜会直接并进现在这一单，不用重新下单。' : '选好了就发送，大厨马上就能收到。'}</p>
        </div>
        <button class="icon-btn" type="button" data-action="close-sheet" aria-label="关闭确认抽屉"${state.submitting ? ' disabled' : ''}>${icon('close')}</button>
      </header>
      <div class="sheet-body">
        ${notice}
        <ul class="sheet-lines" aria-label="已选菜品">${linesHtml}</ul>
        ${newOrderFields}
        ${error}
      </div>
      <footer class="sheet-foot">
        <div class="sheet-total">
          <span>共 ${count} 份 · ${lines.length} 道菜</span>
          <strong>备餐约 ${estimate} 分钟</strong>
        </div>
        <button class="btn btn-primary sheet-submit" type="button" data-action="submit-order"${state.submitting ? ' disabled' : ''}>${state.submitting ? '正在发送…' : mode === 'add' ? '加入这一单' : '发送给大厨'}${state.submitting ? '' : icon('arrowRight')}</button>
      </footer>
    `;

    restoreFocus(sheet, focusInfo);
    if (noteWasFocused) {
      const field = $('sheetNote');
      if (field) {
        field.focus({ preventScroll: true });
        try {
          field.setSelectionRange(
            noteStart == null ? field.value.length : noteStart,
            noteEnd == null ? field.value.length : noteEnd
          );
        } catch {
          // 某些浏览器不支持 selection API 时忽略。
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rendering: full page
  // -------------------------------------------------------------------------

  function renderAll() {
    updateClockLabels();
    renderOrderSlot();
    renderMemory();
    syncRail();
    renderCartBar();
    renderMenuHeader();
    renderCategories();
    renderFavFilter();
    renderResultBar();
    renderDishGrid();
    updateDocumentTitle();
  }

  // -------------------------------------------------------------------------
  // Cart / favorites interactions
  // -------------------------------------------------------------------------

  function refreshAfterCartChange() {
    persistCart();
    renderDishGrid();
    renderCartBar();
    if (state.sheetOpen) {
      if (cartCount() === 0) closeSheet();
      else renderSheet();
    }
  }

  function addDish(id) {
    if (state.submitting) return false;
    const dish = state.dishMap.get(id);
    if (!dish) return false;
    const current = state.cart.get(id) || 0;
    if (current >= 9) {
      showToast(`${dish.name} 每道最多点 9 份哦。`, 'info');
      return false;
    }
    state.cart.set(id, current + 1);
    refreshAfterCartChange();
    return true;
  }

  function decrementDish(id) {
    if (state.submitting) return;
    const current = state.cart.get(id) || 0;
    if (current <= 0) return;
    if (current === 1) state.cart.delete(id);
    else state.cart.set(id, current - 1);
    refreshAfterCartChange();
  }

  function toggleFavorite(id) {
    const dish = state.dishMap.get(id);
    if (!dish) return;
    if (state.favorites.has(id)) {
      state.favorites.delete(id);
      showToast(`已取消收藏：${dish.name}`, 'info');
    } else {
      state.favorites.add(id);
      showToast(`已收藏：${dish.name}`, 'heart');
    }
    persistFavorites();
    renderFavFilter();
    renderResultBar();
    renderMenuHeader();
    renderDishGrid();
  }

  function selectCategory(categoryId) {
    if (!state.menu) return;
    if (categoryId !== 'all' && !state.menu.categories.some((category) => category.id === categoryId)) return;
    if (state.filter.category === categoryId) return;
    state.filter.category = categoryId;
    updateCategoryButtons();
    renderResultBar();
    renderMenuHeader();
    renderDishGrid();
  }

  function toggleFavFilter() {
    state.filter.favOnly = !state.filter.favOnly;
    renderFavFilter();
    renderResultBar();
    renderMenuHeader();
    renderDishGrid();
  }

  function clearSearch() {
    const input = $('searchInput');
    if (input) input.value = '';
    state.filter.query = '';
    updateSearchClear();
    renderResultBar();
    renderMenuHeader();
    renderDishGrid();
    if (input) input.focus({ preventScroll: true });
  }

  function resetFilters() {
    state.filter.category = 'all';
    state.filter.query = '';
    state.filter.favOnly = false;
    const input = $('searchInput');
    if (input) input.value = '';
    updateSearchClear();
    updateCategoryButtons();
    renderFavFilter();
    renderResultBar();
    renderMenuHeader();
    renderDishGrid();
  }

  function updateSearchClear() {
    const button = $('searchClear');
    const input = $('searchInput');
    if (button && input) button.hidden = input.value.length === 0;
  }

  function pickRandomDish() {
    const pool = filteredDishes();
    if (pool.length === 0) {
      showToast('当前条件下没有可选的菜。', 'info');
      return;
    }
    const dish = pool[Math.floor(Math.random() * pool.length)];
    if (addDish(dish.id)) {
      showToast(`就它了：${dish.name}`, 'heart');
      highlightDish(dish.id);
    }
  }

  function highlightDish(id) {
    requestAnimationFrame(() => {
      const cards = document.querySelectorAll('.dish-card');
      let target = null;
      for (const card of cards) {
        if (card.dataset.dishId === id) {
          target = card;
          break;
        }
      }
      if (!target) return;
      target.classList.add('is-picked');
      target.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'center'
      });
      window.setTimeout(() => target.classList.remove('is-picked'), 1800);
    });
  }

  // -------------------------------------------------------------------------
  // Sheet / confirm / celebration
  // -------------------------------------------------------------------------

  function syncBodyLock() {
    document.body.classList.toggle(
      'is-locked',
      Boolean(state.sheetOpen || state.confirmOpen || state.celebrateOpen)
    );
  }

  function openSheet(trigger) {
    if (!state.booted || state.submitting || state.sheetOpen) return;
    if (cartCount() === 0) return;
    const active = getActiveOrder();
    state.sheetMode = active ? 'add' : 'new';
    state.sheetOrderId = active ? active.id : null;
    state.sheetError = '';
    state.sheetTrigger = trigger instanceof HTMLElement
      ? trigger
      : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    state.sheetOpen = true;
    renderSheet();
    const layer = $('sheetLayer');
    if (layer) layer.hidden = false;
    syncBodyLock();
    requestAnimationFrame(() => {
      const sheet = $('orderSheet');
      if (sheet && state.sheetOpen) sheet.focus({ preventScroll: true });
    });
  }

  function closeSheet(options = {}) {
    const { restoreFocus: shouldRestore = true, force = false } = options;
    if (!state.sheetOpen) return;
    if (state.submitting && !force) return;
    const trigger = state.sheetTrigger;
    state.sheetOpen = false;
    state.sheetError = '';
    state.sheetTrigger = null;
    const sheet = $('orderSheet');
    const layer = $('sheetLayer');
    if (sheet) sheet.innerHTML = '';
    if (layer) layer.hidden = true;
    syncBodyLock();
    if (shouldRestore) restoreFocusElement(trigger, 'order');
  }

  function restoreFocusElement(trigger, fallback = '') {
    if (isVisibleElement(trigger) && !trigger.disabled) {
      trigger.focus({ preventScroll: true });
      return;
    }
    if (fallback === 'order') {
      const card = document.querySelector('.order-card');
      if (card) {
        card.focus({ preventScroll: true });
        return;
      }
    }
    const title = $('menuTitle');
    if (title) title.focus({ preventScroll: true });
  }

  function askConfirm(options) {
    if (state.confirmOpen) return;
    const layer = $('confirmLayer');
    if (!layer) return;
    const {
      title,
      text,
      okText = '确定',
      cancelText = '再想想',
      danger = false,
      onOk
    } = options || {};
    state.confirmCallback = typeof onOk === 'function' ? onOk : null;
    state.confirmTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.confirmOpen = true;
    const titleNode = $('confirmTitle');
    const textNode = $('confirmText');
    const okNode = $('confirmOk');
    const cancelNode = $('confirmCancel');
    if (titleNode) titleNode.textContent = title || '再确认一下';
    if (textNode) textNode.textContent = text || '';
    if (okNode) {
      okNode.textContent = okText;
      okNode.classList.toggle('is-danger', Boolean(danger));
    }
    if (cancelNode) cancelNode.textContent = cancelText;
    layer.hidden = false;
    syncBodyLock();
    requestAnimationFrame(() => {
      if (state.confirmOpen) {
        const cancel = $('confirmCancel');
        if (cancel) cancel.focus({ preventScroll: true });
      }
    });
  }

  function closeConfirm(runCallback = false) {
    if (!state.confirmOpen) return;
    const callback = state.confirmCallback;
    const trigger = state.confirmTrigger;
    state.confirmOpen = false;
    state.confirmCallback = null;
    state.confirmTrigger = null;
    const layer = $('confirmLayer');
    if (layer) layer.hidden = true;
    syncBodyLock();
    if (isVisibleElement(trigger) && !trigger.disabled) {
      trigger.focus({ preventScroll: true });
    }
    if (runCallback && callback) callback();
  }

  function showCelebration(order) {
    if (!order) return;
    const layer = $('celebrateLayer');
    if (!layer) return;
    const toastStack = $('toastStack');
    if (toastStack) toastStack.innerHTML = '';

    if (!state.celebrateOpen) {
      state.celebrateTrigger = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    }

    const pieces = Array.from({ length: 26 }, () => {
      const color = CELEBRATE_COLORS[Math.floor(Math.random() * CELEBRATE_COLORS.length)];
      const style = [
        `--x:${(Math.random() * 100).toFixed(1)}%`,
        `--color:${color}`,
        `--rot:${(Math.random() * 140 - 70).toFixed(0)}deg`,
        `--duration:${(2.1 + Math.random() * 1.6).toFixed(2)}s`,
        `--delay:${(Math.random() * 0.5).toFixed(2)}s`,
        `--drift:${(Math.random() * 120 - 60).toFixed(0)}px`
      ].join(';');
      return `<span class="confetti-piece" style="${style}" aria-hidden="true"></span>`;
    }).join('');

    const dishes = order.items.map((item) => {
      const qty = Number(item.qty) || 1;
      return `<span class="celebrate-chip">${escapeHtml(item.emoji || '🍽️')} ${escapeHtml(item.name)}${qty > 1 ? ` ×${qty}` : ''}</span>`;
    }).join('');

    layer.innerHTML = `
      <div class="layer-backdrop" data-action="dismiss-celebration" aria-hidden="true"></div>
      ${pieces}
      <div class="celebrate-card" role="dialog" aria-modal="true" aria-labelledby="celebrateTitle" tabindex="-1">
        <div class="celebrate-mark" aria-hidden="true">🍽️</div>
        <p class="eyebrow">DINNER IS READY</p>
        <h2 id="celebrateTitle">开饭啦！</h2>
        <p>${escapeHtml(timeWord())}的饭桌准备好了，趁热吃。</p>
        <div class="celebrate-dishes">${dishes}</div>
        <button class="btn btn-primary" type="button" data-action="dismiss-celebration">来啦来啦</button>
      </div>
    `;
    layer.hidden = false;
    state.celebrateOpen = true;
    syncBodyLock();
    requestAnimationFrame(() => {
      const card = layer.querySelector('.celebrate-card');
      if (card && state.celebrateOpen) card.focus({ preventScroll: true });
    });

    clearTimeout(state.celebrateTimer);
    state.celebrateTimer = window.setTimeout(() => closeCelebration(true), 12000);
  }

  function closeCelebration(restoreFocus = true) {
    if (!state.celebrateOpen) return;
    const trigger = state.celebrateTrigger;
    state.celebrateOpen = false;
    state.celebrateTrigger = null;
    clearTimeout(state.celebrateTimer);
    state.celebrateTimer = null;
    const layer = $('celebrateLayer');
    if (layer) {
      layer.hidden = true;
      layer.innerHTML = '';
    }
    syncBodyLock();
    if (restoreFocus) restoreFocusElement(trigger, 'order');
  }

  // -------------------------------------------------------------------------
  // Orders + sheet and order status
  // -------------------------------------------------------------------------

  function reconcileSheetWithOrders() {
    if (!state.sheetOpen || state.submitting) return;
    const active = getActiveOrder();
    const mode = active ? 'add' : 'new';
    let error = '';
    if (mode !== state.sheetMode) {
      error = mode === 'new'
        ? '刚刚这一单结束了，要重新下一单吗？'
        : '已经有一单在进行中，可以加到那一单里。';
    } else if (mode === 'add' && active && state.sheetOrderId !== active.id) {
      error = `现在进行的是订单 #${active.number}，加菜会并进这一单。`;
    } else {
      return;
    }
    state.sheetMode = mode;
    state.sheetOrderId = active ? active.id : null;
    state.sheetError = error;
    renderSheet();
  }

  function applyOrders(nextOrders, options = {}) {
    const source = options.source || 'sse';
    const announce = options.announce !== false;
    const next = sortOrders(Array.isArray(nextOrders) ? nextOrders : []);

    if (announce && source !== 'local' && orderSignature(state.orders) === orderSignature(next)) {
      return;
    }

    const effects = [];
    if (announce) {
      const previousActive = getActiveOrder(state.orders);
      const previousAfter = previousActive
        ? next.find((order) => order.id === previousActive.id)
        : null;
      if (previousAfter && previousAfter.status !== previousActive.status) {
        if (previousAfter.status === 'accepted') {
          effects.push({ type: 'toast', message: '大厨接单啦，马上就开火。', tone: 'heart' });
        } else if (previousAfter.status === 'cooking') {
          effects.push({ type: 'toast', message: '厨房里已经香起来啦。', tone: 'heart' });
        } else if (previousAfter.status === 'done') {
          effects.push({ type: 'celebrate', order: previousAfter });
        } else if (previousAfter.status === 'cancelled') {
          if (previousAfter.cancelledBy === 'chef') {
            const reason = previousAfter.cancelReason
              ? `：${previousAfter.cancelReason}`
              : '，要不要重新点一份？';
            effects.push({
              type: 'toast',
              message: `大厨取消了这一单${reason}`,
              tone: 'heart',
              duration: 5000
            });
          } else {
            effects.push({ type: 'toast', message: '这一单已经取消啦。', tone: 'info' });
          }
        }
      }
    }

    state.orders = next;
    renderOrderSlot();
    renderMemory();
    renderCartBar();
    syncRail();
    reconcileSheetWithOrders();
    updateDocumentTitle();

    for (const effect of effects) {
      if (effect.type === 'toast') showToast(effect.message, effect.tone, effect.duration);
      else if (effect.type === 'celebrate') showCelebration(effect.order);
    }
  }

  async function submitOrder() {
    if (state.submitting) return;
    const noteField = $('sheetNote');
    if (noteField) state.note = noteField.value;
    const lines = cartLines();
    if (lines.length === 0) {
      closeSheet();
      return;
    }

    const active = getActiveOrder();
    const mode = active ? 'add' : 'new';
    if (mode !== state.sheetMode) {
      state.sheetMode = mode;
      state.sheetOrderId = active ? active.id : null;
      state.sheetError = mode === 'new'
        ? '刚刚这一单结束了，要重新下一单吗？'
        : '已经有一单在进行中，可以加到那一单里。';
      renderSheet();
      return;
    }

    state.submitting = true;
    state.sheetError = '';
    renderSheet();
    requestAnimationFrame(() => {
      if (!state.sheetOpen || !state.submitting) return;
      const sheet = $('orderSheet');
      if (sheet) sheet.focus({ preventScroll: true });
    });

    try {
      const items = lines.map(({ dish, qty }) => ({ id: dish.id, qty }));
      let payload;
      if (mode === 'add' && active) {
        payload = await api(`/api/orders/${encodeURIComponent(active.id)}/items`, {
          method: 'POST',
          body: JSON.stringify({ items })
        });
      } else {
        payload = await api('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            items,
            note: state.note.trim(),
            serveAfterMinutes: state.serveAfterMinutes
          })
        });
      }

      state.submitting = false;
      state.cart.clear();
      persistCart();
      state.note = '';
      state.serveAfterMinutes = 0;
      state.sheetError = '';
      closeSheet({ restoreFocus: false, force: true });
      renderCartBar();
      renderDishGrid();
      if (payload && Array.isArray(payload.orders)) {
        applyOrders(payload.orders, { source: 'local' });
      } else {
        await syncOrdersSilently();
      }
      showToast(
        mode === 'add' ? '加菜成功，大厨已经看到啦。' : '订单已送到厨房，等大厨接单吧。',
        'success'
      );
      if (mode === 'new') {
        requestAnimationFrame(() => {
          const card = document.querySelector('.order-card');
          if (card) {
            card.scrollIntoView({
              behavior: prefersReducedMotion() ? 'auto' : 'smooth',
              block: 'start'
            });
            card.focus({ preventScroll: true });
          }
        });
      }
    } catch (error) {
      state.submitting = false;
      if (error.code === 'ACTIVE_ORDER_EXISTS') {
        await syncOrdersSilently();
        state.sheetMode = getActiveOrder() ? 'add' : 'new';
        state.sheetOrderId = getActiveOrder() ? getActiveOrder().id : null;
        state.sheetError = '已经有一单在进行中，可以加到那一单里。';
        if (state.sheetOpen) renderSheet();
      } else if (error.code === 'ORDER_NOT_ACTIVE' || error.code === 'ORDER_NOT_FOUND') {
        await syncOrdersSilently();
        const currentActive = getActiveOrder();
        state.sheetMode = currentActive ? 'add' : 'new';
        state.sheetOrderId = currentActive ? currentActive.id : null;
        state.sheetError = '这一单刚刚结束了，要重新下一单吗？';
        if (state.sheetOpen) renderSheet();
      } else if (error.code === 'UNKNOWN_DISH') {
        await syncOrdersSilently();
        await syncMenuSilently();
        state.sheetError = '有菜品刚刚从菜单里移除了，请重新确认这一单。';
        if (state.sheetOpen) renderSheet();
      } else {
        state.sheetError = error.message || '下单没有成功，再试一次吧。';
        if (state.sheetOpen) renderSheet();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Reorder / cancellation / refresh
  // -------------------------------------------------------------------------

  function missingPreview(names) {
    const shown = names.slice(0, 2).map((name) => `「${name}」`).join('、');
    return `${shown}${names.length > 2 ? ' 等' : ''}`;
  }

  function reorderLast(orderId) {
    const order = state.orders.find((item) => item.id === orderId) || getLastDoneOrder();
    if (!order) return;

    const missing = [];
    const nextCart = new Map();
    for (const item of order.items) {
      const dish = state.dishMap.get(item.id);
      if (!dish) {
        missing.push(item.name || '一道菜');
        continue;
      }
      nextCart.set(dish.id, Math.min(9, Math.max(1, Number(item.qty) || 1)));
    }

    if (nextCart.size === 0) {
      showToast('上次点的菜现在菜单里都没有了，换几道新的吧。', 'info');
      return;
    }

    const apply = () => {
      const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      state.cart = nextCart;
      persistCart();
      renderDishGrid();
      renderCartBar();
      const active = getActiveOrder();
      openSheet(trigger);
      if (missing.length > 0) {
        showToast(
          `有 ${missing.length} 道菜已经不在菜单里了（${missingPreview(missing)}），已跳过。${active ? '其余已放进购物车，确认后会并进现在这一单。' : '其余已经放进购物车。'}`,
          'heart',
          5200
        );
      } else {
        showToast(
          active
            ? '已把上次的菜放进购物车，确认后会并进现在这一单。'
            : '上次的菜已经放进购物车了。',
          'heart'
        );
      }
    };

    if (cartCount() > 0) {
      askConfirm({
        title: '替换购物车里的菜？',
        text: `「照旧来一份」会把购物车换成上次那桌的菜${missing.length > 0 ? '，已经不在菜单里的菜会跳过' : ''}。`,
        okText: '替换并打开',
        cancelText: '再想想',
        onOk: apply
      });
    } else {
      apply();
    }
  }

  function askCancelOrder(orderId) {
    if (state.actionBusy) return;
    const order = state.orders.find((item) => item.id === orderId) || getActiveOrder();
    if (!order) return;
    if (order.status !== 'pending') {
      showToast('大厨已经接单，这一单取消不了啦。', 'info');
      return;
    }
    askConfirm({
      title: '取消这一单？',
      text: `订单 #${order.number} 还没被接单，取消后大厨就不会做了；之后可以重新点。`,
      okText: '取消这一单',
      cancelText: '再等等',
      danger: true,
      onOk: () => performCancelOrder(order.id)
    });
  }

  async function performCancelOrder(orderId) {
    if (state.actionBusy) return;
    state.actionBusy = true;
    try {
      const payload = await api(`/api/orders/${encodeURIComponent(orderId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'cancel', by: 'customer' })
      });
      if (payload && Array.isArray(payload.orders)) {
        applyOrders(payload.orders, { source: 'local' });
      } else {
        await syncOrdersSilently();
      }
    } catch (error) {
      showToast(error.message || '取消失败，再试一次吧。', 'info');
      if (error.status === 409 || error.status === 404) {
        await syncOrdersSilently();
      }
    } finally {
      state.actionBusy = false;
      if (state.booted && (!document.activeElement || document.activeElement === document.body)) {
        restoreFocusElement(null, 'order');
      }
    }
  }

  function selectServe(minutes) {
    const value = Number(minutes);
    if (!SERVE_CHOICES.some((choice) => choice.minutes === value)) return;
    state.serveAfterMinutes = value;
    const sheet = $('orderSheet');
    if (!sheet) return;
    sheet.querySelectorAll('.choice-chip[data-minutes]').forEach((chip) => {
      const active = Number(chip.dataset.minutes) === value;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function scrollToMenu() {
    const menu = $('menu');
    if (!menu) return;
    menu.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start'
    });
  }

  async function refreshMenuManual() {
    try {
      const data = await api('/api/menu');
      const changed = applyMenu(data, { source: 'manual' });
      showToast(changed ? '菜单已经刷新。' : '菜单还是最新的。', 'success');
    } catch (error) {
      showToast(error.message || '菜单没有刷新成功，再试一次吧。', 'info');
    }
  }

  // -------------------------------------------------------------------------
  // Realtime sync
  // -------------------------------------------------------------------------

  async function syncOrdersSilently() {
    try {
      const data = await api('/api/state');
      if (data && Array.isArray(data.orders)) {
        applyOrders(data.orders, { source: 'sync' });
        return true;
      }
      return false;
    } catch {
      setConnection('offline');
      return false;
    }
  }

  async function syncMenuSilently() {
    try {
      const data = await api('/api/menu');
      applyMenu(data, { source: 'sync' });
      return true;
    } catch {
      return false;
    }
  }

  async function syncAll() {
    if (!state.booted || state.syncing) return;
    state.syncing = true;
    state.lastSyncAt = Date.now();
    try {
      const [menuData, stateData] = await Promise.all([api('/api/menu'), api('/api/state')]);
      applyMenu(menuData, { source: 'sync' });
      if (stateData && Array.isArray(stateData.orders)) {
        applyOrders(stateData.orders, { source: 'sync' });
      }
    } catch {
      setConnection('offline');
    } finally {
      state.syncing = false;
    }
  }

  function connectEvents() {
    if (!('EventSource' in window)) {
      setConnection('offline');
      window.setInterval(() => {
        if (state.booted) syncAll();
      }, 5000);
      return;
    }

    if (state.eventSource) {
      try {
        state.eventSource.close();
      } catch {
        // 忽略关闭旧连接的异常。
      }
      state.eventSource = null;
    }

    setConnection('connecting');
    const source = new EventSource('/api/events');
    state.eventSource = source;

    source.addEventListener('open', () => {
      if (state.eventSource !== source) return;
      setConnection('online');
      syncAll();
    });

    source.addEventListener('orders', (event) => {
      if (state.eventSource !== source) return;
      setConnection('online');
      try {
        const payload = JSON.parse(event.data);
        if (payload && Array.isArray(payload.orders)) {
          applyOrders(payload.orders, { source: 'sse' });
        }
      } catch {
        // 忽略一条解析失败的推送，下一轮全量同步会修正。
      }
    });

    source.addEventListener('menu', (event) => {
      if (state.eventSource !== source) return;
      setConnection('online');
      try {
        const payload = JSON.parse(event.data);
        if (payload) applyMenu(payload, { source: 'sse' });
      } catch {
        // 忽略一条解析失败的推送，下一轮全量同步会修正。
      }
    });

    source.addEventListener('error', () => {
      if (state.eventSource !== source) return;
      setConnection('offline');
    });
  }

  function requestResync() {
    if (!state.booted) return;
    const now = Date.now();
    if (now - state.lastSyncAt < 1500) return;
    syncAll();
  }

  function handleVisibilityChange() {
    if (document.hidden) return;
    updateClockLabels();
    requestResync();
  }

  function handleWindowFocus() {
    updateClockLabels();
    requestResync();
  }

  // -------------------------------------------------------------------------
  // Toasts
  // -------------------------------------------------------------------------

  function showToast(message, tone = 'info', duration = 3200) {
    const stack = $('toastStack');
    if (!stack || !message) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${tone}`;
    const iconName = tone === 'success' ? 'check' : tone === 'heart' ? 'heart' : 'sparkles';
    toast.innerHTML = `${icon(iconName)}<span>${escapeHtml(message)}</span>`;
    stack.appendChild(toast);
    while (stack.children.length > 3) {
      stack.firstElementChild.remove();
    }
    window.setTimeout(() => {
      toast.classList.add('is-leaving');
      window.setTimeout(() => toast.remove(), 260);
    }, Math.max(2800, Number(duration) || 3200));
  }

  // -------------------------------------------------------------------------
  // Boot / fatal
  // -------------------------------------------------------------------------

  function renderFatal(error) {
    setConnection('offline');
    const panel = $('fatalPanel');
    const appBody = $('appBody');
    if (appBody) appBody.hidden = true;
    if (!panel) return;
    panel.hidden = false;
    panel.innerHTML = `
      <div class="fatal-card">
        <div class="fatal-art" aria-hidden="true">🍳</div>
        <h1>食堂还没开张</h1>
        <p>没有连上小食堂服务。请确认电脑上的食堂已经启动，然后再试一次。</p>
        ${error && error.message ? `<code>${escapeHtml(error.message)}</code>` : ''}
        <button class="btn btn-primary" type="button" data-action="retry-boot">${icon('refresh')} 重新连接</button>
      </div>
    `;
  }

  async function boot() {
    if (state.booting) return;
    state.booting = true;
    setConnection('connecting');

    const panel = $('fatalPanel');
    const appBody = $('appBody');
    if (state.fatalVisible) {
      if (panel) {
        panel.hidden = false;
        panel.innerHTML = '<div class="boot-panel" role="status"><span class="spinner" aria-hidden="true"></span><p>正在重新打开小食堂…</p></div>';
      }
      if (appBody) appBody.hidden = true;
    }

    try {
      const [menuData, stateData] = await Promise.all([api('/api/menu'), api('/api/state')]);
      if (!menuData || !Array.isArray(menuData.categories) || !Array.isArray(menuData.dishes)) {
        throw new Error('菜单数据格式不正确。');
      }
      if (!stateData || !Array.isArray(stateData.orders)) {
        throw new Error('订单数据格式不正确。');
      }

      state.menu = null;
      state.menuSignature = '';
      state.dishMap = new Map();
      state.cart.clear();
      state.favorites.clear();
      restoreFavorites();
      applyMenu({ categories: menuData.categories, dishes: menuData.dishes }, { source: 'initial' });
      restoreCart();
      state.orders = sortOrders(stateData.orders);
      state.booted = true;
      state.fatalVisible = false;

      if (panel) {
        panel.hidden = true;
        panel.innerHTML = '';
      }
      if (appBody) appBody.hidden = false;
      renderAll();
      connectEvents();
      startClock();
    } catch (error) {
      state.booted = false;
      state.fatalVisible = true;
      renderFatal(error);
    } finally {
      state.booting = false;
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  function getTopLayer() {
    if (state.celebrateOpen) return $('celebrateLayer');
    if (state.confirmOpen) return $('confirmLayer');
    if (state.sheetOpen) return $('sheetLayer');
    return null;
  }

  function trapFocus(event, layer) {
    const nodes = [...layer.querySelectorAll(FOCUSABLE_SELECTOR)].filter(
      (node) => !node.disabled && node.tabIndex !== -1 && isVisibleElement(node)
    );
    if (nodes.length === 0) {
      event.preventDefault();
      const dialog = layer.querySelector('[role="dialog"], [role="alertdialog"]');
      if (dialog) dialog.focus({ preventScroll: true });
      return;
    }
    const active = document.activeElement;
    const index = nodes.indexOf(active);
    if (index === -1) {
      event.preventDefault();
      (event.shiftKey ? nodes[nodes.length - 1] : nodes[0]).focus();
      return;
    }
    if (event.shiftKey && index === 0) {
      event.preventDefault();
      nodes[nodes.length - 1].focus();
    } else if (!event.shiftKey && index === nodes.length - 1) {
      event.preventDefault();
      nodes[0].focus();
    }
  }

  function handleClick(event) {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest('[data-action]');
    if (!target) return;

    switch (target.dataset.action) {
      case 'add-dish':
        addDish(target.dataset.id);
        break;
      case 'dec-dish':
        decrementDish(target.dataset.id);
        break;
      case 'toggle-fav':
        toggleFavorite(target.dataset.id);
        break;
      case 'select-category':
        selectCategory(target.dataset.category || 'all');
        break;
      case 'toggle-fav-filter':
        toggleFavFilter();
        break;
      case 'clear-search':
        clearSearch();
        break;
      case 'reset-filters':
        resetFilters();
        break;
      case 'random-dish':
        pickRandomDish();
        break;
      case 'open-sheet':
        openSheet(target);
        break;
      case 'close-sheet':
        closeSheet();
        break;
      case 'submit-order':
        submitOrder();
        break;
      case 'select-serve':
        selectServe(target.dataset.minutes);
        break;
      case 'cancel-order':
        askCancelOrder(target.dataset.id);
        break;
      case 'reorder':
        reorderLast(target.dataset.orderId);
        break;
      case 'browse-menu':
        scrollToMenu();
        break;
      case 'refresh-menu':
        refreshMenuManual();
        break;
      case 'retry-boot':
        boot();
        break;
      case 'close-confirm':
        closeConfirm(false);
        break;
      case 'dismiss-celebration':
        closeCelebration();
        break;
      default:
        break;
    }
  }

  function handleInput(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === 'searchInput') {
      state.filter.query = target.value;
      updateSearchClear();
      renderResultBar();
      renderMenuHeader();
      renderDishGrid();
    } else if (target.id === 'sheetNote') {
      state.note = target.value;
      const count = $('noteCount');
      if (count) count.textContent = String(state.note.length);
    }
  }

  function handleKeydown(event) {
    if (event.key === 'Escape') {
      if (state.celebrateOpen) {
        event.preventDefault();
        closeCelebration();
        return;
      }
      if (state.confirmOpen) {
        event.preventDefault();
        closeConfirm(false);
        return;
      }
      if (state.sheetOpen) {
        event.preventDefault();
        closeSheet();
        return;
      }
      const searchInput = $('searchInput');
      if (document.activeElement === searchInput && searchInput.value) {
        event.preventDefault();
        clearSearch();
      }
      return;
    }
    if (event.key !== 'Tab') return;
    const layer = getTopLayer();
    if (!layer) return;
    trapFocus(event, layer);
  }

  function bindEvents() {
    document.addEventListener('click', handleClick);
    document.addEventListener('input', handleInput);
    document.addEventListener('keydown', handleKeydown);
    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const cancel = $('confirmCancel');
    const ok = $('confirmOk');
    if (cancel) cancel.addEventListener('click', () => closeConfirm(false));
    if (ok) ok.addEventListener('click', () => closeConfirm(true));
  }

  function startClock() {
    if (startClock.timer) return;
    startClock.timer = window.setInterval(updateClockLabels, 60000);
  }

  function init() {
    bindEvents();
    updateClockLabels();
    updateSearchClear();
    boot();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();

(() => {
  'use strict';

  // -------------------------------------------------------------------------
  // Constants
  // -------------------------------------------------------------------------

  const ACTIVE_STATUSES = new Set(['pending', 'accepted', 'cooking']);
  const STATUS_LABEL = {
    pending: '待接单',
    accepted: '已接单',
    cooking: '烹饪中',
    done: '已开饭',
    cancelled: '已取消'
  };
  const HISTORY_LIMIT = 30;
  const MENU_CATEGORY_ALL = 'all';
  const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

  const PRIMARY_ACTIONS = {
    pending: { action: 'accept-order', label: '接单', iconName: 'check' },
    accepted: { action: 'start-order', label: '开始做饭', iconName: 'flame' },
    cooking: { action: 'finish-order', label: '开饭', iconName: 'bell' }
  };

  const COLOR_PRESETS = [
    { name: '番茄暖橙', colors: ['#FFE0D1', '#F3A27B'] },
    { name: '焦糖奶黄', colors: ['#FFE8C7', '#EDB35A'] },
    { name: '清爽青绿', colors: ['#E3F0D5', '#9DBB84'] },
    { name: '海盐薄荷', colors: ['#DDF0E8', '#86BFAE'] },
    { name: '莓果甜粉', colors: ['#FBE4E8', '#F2A9B7'] },
    { name: '紫薯暮色', colors: ['#E9E0F5', '#B69CD8'] }
  ];

  const QUICK_EMOJI = ['🍅', '🍗', '🥘', '🥦', '🍜', '🥟', '🍤', '🍲', '🍳', '🍓', '🥣', '🍚', '🍄', '🥕', '🥬', '🫑'];
  const CATEGORY_EMOJI = ['🍚', '🥬', '🥣', '🍜', '🍓', '🍗', '🥘', '🍳', '🍲', '🥟'];

  const ICON_PATHS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
    flame: '<path d="M12 3c1 3.2-3.6 4.6-3.6 9.2A3.6 3.6 0 0 0 12 16a3.6 3.6 0 0 0 3.6-3.8c0-2.7-1.9-4.1-2.3-6.2-.9 1.5-1.4 2.2-2.2 3.2C11.2 8 11.5 5.4 12 3Z"/>',
    bell: '<path d="M6.5 16.5h11l-1.2-1.7V10a4.3 4.3 0 0 0-8.6 0v4.8l-1.2 1.7Z"/><path d="M10 19.5a2 2 0 0 0 4 0"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.1 1.9"/>',
    cart: '<path d="M3.5 5h2l2 9.4a2 2 0 0 0 2 1.6h7a2 2 0 0 0 1.9-1.4L20 7.2H6.2"/><circle cx="9.2" cy="19.5" r="1.2"/><circle cx="17" cy="19.5" r="1.2"/>',
    edit: '<path d="M4.5 19.5l4.3-.9L19 8.5 15.5 5 5.4 15.2 4.5 19.5Z"/><path d="M13.5 7l3.5 3.5"/>',
    trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.8h.01"/>'
  };

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  const state = {
    orders: [],
    menu: { categories: [], dishes: [] },
    tab: 'orders',
    menuCategory: MENU_CATEGORY_ALL,
    search: '',
    booted: false,
    booting: false,
    eventSource: null,
    lastSyncAt: 0,
    orderBusyId: null,
    historyBusy: false,
    menuBusy: false,
    sheet: null,
    sheetOpener: null,
    confirmOpen: false,
    confirmCallback: null,
    confirmOpener: null
  };

  let noticeTimer = null;

  // -------------------------------------------------------------------------
  // Tiny utilities
  // -------------------------------------------------------------------------

  function $(id) {
    return document.getElementById(id);
  }

  function icon(name, className = '') {
    return `<svg class="k-icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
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

  function sumQty(items) {
    return (Array.isArray(items) ? items : []).reduce(
      (total, item) => total + (Number(item && item.qty) || 0),
      0
    );
  }

  function sortOrders(list) {
    return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
      const delta = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      return delta !== 0 ? delta : (Number(b.number) || 0) - (Number(a.number) || 0);
    });
  }

  function orderSignature(list) {
    return sortOrders(list)
      .map((order) => {
        const items = (Array.isArray(order.items) ? order.items : [])
          .map((item) => `${item.id}*${item.qty}`)
          .join(',');
        return `${order.id}:${order.status}:${order.updatedAt || ''}:${order.createdAt || ''}:${items}`;
      })
      .join('|');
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

  function safeColors(colors) {
    if (
      Array.isArray(colors) &&
      colors.length === 2 &&
      colors.every((color) => typeof color === 'string' && HEX_COLOR.test(color))
    ) {
      return [colors[0], colors[1]];
    }
    return [...COLOR_PRESETS[0].colors];
  }

  function sameColors(a, b) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === 2 &&
      b.length === 2 &&
      String(a[0]).toLowerCase() === String(b[0]).toLowerCase() &&
      String(a[1]).toLowerCase() === String(b[1]).toLowerCase()
    );
  }

  function normalizeMenuSnapshot(payload) {
    const rawCategories =
      payload && Array.isArray(payload.categories) ? payload.categories : [];
    const rawDishes = payload && Array.isArray(payload.dishes) ? payload.dishes : [];

    const categories = rawCategories
      .filter(
        (category) =>
          category &&
          typeof category.id === 'string' &&
          category.id &&
          typeof category.name === 'string' &&
          category.name
      )
      .map((category) => ({
        id: category.id,
        name: category.name,
        emoji: typeof category.emoji === 'string' && category.emoji ? category.emoji : '🍽️'
      }));

    const dishes = rawDishes
      .filter(
        (dish) =>
          dish &&
          typeof dish.id === 'string' &&
          dish.id &&
          typeof dish.name === 'string' &&
          dish.name
      )
      .map((dish) => {
        const minutes = Number(dish.minutes);
        return {
          id: dish.id,
          name: dish.name,
          emoji: typeof dish.emoji === 'string' && dish.emoji ? dish.emoji : '🍽️',
          category: typeof dish.category === 'string' ? dish.category : '',
          description: typeof dish.description === 'string' ? dish.description : '',
          tag: typeof dish.tag === 'string' ? dish.tag : '',
          minutes: Number.isInteger(minutes) && minutes >= 1 && minutes <= 240 ? minutes : 10,
          difficulty:
            typeof dish.difficulty === 'string' && dish.difficulty
              ? dish.difficulty
              : '简单',
          colors: safeColors(dish.colors)
        };
      });

    return { categories, dishes };
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, {
        cache: 'no-store',
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...(options.headers || {})
        }
      });
    } catch {
      const error = new Error('连不上后厨服务，请确认食堂已经启动。');
      error.networkError = true;
      throw error;
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const error = new Error((payload && payload.error) || '请求没有成功，请再试一次。');
      error.status = response.status;
      error.code = payload && payload.code;
      throw error;
    }
    return payload || {};
  }

  function findDish(id) {
    return state.menu.dishes.find((dish) => dish.id === id) || null;
  }

  function findCategory(id) {
    return state.menu.categories.find((category) => category.id === id) || null;
  }

  function serveLabel(order) {
    const minutes = Number(order.serveAfterMinutes) || 0;
    if (!minutes) return '尽快开饭';
    const created = new Date(order.createdAt).getTime();
    if (Number.isNaN(created)) return `约 ${minutes} 分钟后开饭`;
    const target = new Date(created + minutes * 60000);
    return `希望 ${fmtTime(target)} 左右开饭`;
  }

  function updateDocumentTitle() {
    const pending = state.orders.filter((order) => order.status === 'pending').length;
    const active = state.orders.filter((order) => ACTIVE_STATUSES.has(order.status)).length;
    if (pending > 0) {
      document.title = `厨房 · ${pending} 单待接单 · 小两口食堂`;
    } else if (active > 0) {
      document.title = `厨房 · ${active} 单进行中 · 小两口食堂`;
    } else {
      document.title = '后厨操作台 · 小两口食堂';
    }
  }

  // -------------------------------------------------------------------------
  // Connection, toasts, notices
  // -------------------------------------------------------------------------

  function setConnection(next) {
    const node = $('connection');
    const text = $('connectionText');
    if (!node || !text) return;
    node.dataset.state = next;
    if (next === 'online') {
      text.textContent = '实时同步';
      node.title = '已连接，订单和菜单会实时同步';
    } else if (next === 'offline') {
      text.textContent = '重连中…';
      node.title = '连接断开了，正在自动重连';
    } else if (next === 'failed') {
      text.textContent = '未连接';
      node.title = '没有连接到后厨服务';
    } else {
      text.textContent = '连接中';
      node.title = '正在连接后厨服务';
    }
  }

  function showToast(message, type = 'info') {
    const stack = $('toastStack');
    if (!stack) return;
    const toast = document.createElement('div');
    toast.className = `k-toast k-toast-${type}`;
    const iconName = type === 'success' ? 'check' : 'info';
    toast.innerHTML = `${icon(iconName)}<span>${escapeHtml(message)}</span>`;
    stack.appendChild(toast);

    while (stack.children.length > 3) {
      stack.firstElementChild.remove();
    }

    const ttl = type === 'error' ? 4600 : 3200;
    setTimeout(() => {
      toast.classList.add('is-leaving');
      setTimeout(() => toast.remove(), 220);
    }, ttl);
  }

  function showMenuNotice(message, type = 'error') {
    const box = $('menuNotice');
    const text = $('menuNoticeText');
    if (!box || !text) return;
    text.textContent = message;
    box.classList.toggle('is-success', type === 'success');
    box.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = null;
    if (type === 'success') {
      noticeTimer = setTimeout(() => hideMenuNotice(), 3600);
    }
  }

  function hideMenuNotice() {
    const box = $('menuNotice');
    if (box) box.hidden = true;
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }

  function syncBodyLock() {
    const overlay = $('sheetOverlay');
    const sheetOpen = Boolean(state.sheet) && Boolean(overlay) && !overlay.hidden;
    document.body.classList.toggle('no-scroll', sheetOpen || state.confirmOpen);
  }

  function restoreFocus(element) {
    if (
      element &&
      element.isConnected &&
      typeof element.focus === 'function' &&
      !element.disabled
    ) {
      try {
        element.focus({ preventScroll: true });
      } catch {
        // 忽略焦点恢复失败。
      }
    }
  }

  // -------------------------------------------------------------------------
  // Orders rendering
  // -------------------------------------------------------------------------

  function renderOrders() {
    const active = state.orders
      .filter((order) => ACTIVE_STATUSES.has(order.status))
      .sort((a, b) => {
        const delta = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        return delta !== 0 ? delta : (Number(a.number) || 0) - (Number(b.number) || 0);
      });
    const history = state.orders.filter((order) => !ACTIVE_STATUSES.has(order.status));

    const pendingCount = state.orders.filter((order) => order.status === 'pending').length;
    const cookingCount = state.orders.filter(
      (order) => order.status === 'accepted' || order.status === 'cooking'
    ).length;
    const doneToday = state.orders.filter((order) => {
      if (order.status !== 'done' || !order.doneAt) return false;
      return sameLocalDay(new Date(order.doneAt), new Date());
    }).length;

    setStat('statPending', 'statPendingValue', pendingCount, pendingCount > 0);
    setStat('statCooking', 'statCookingValue', cookingCount, cookingCount > 0);
    setStat('statDoneToday', 'statDoneTodayValue', doneToday, false);

    const activeBadge = $('activeBadge');
    if (activeBadge) {
      activeBadge.hidden = active.length === 0;
      activeBadge.textContent = String(active.length);
    }

    const activeSummary = $('activeSummary');
    if (activeSummary) {
      activeSummary.textContent = active.length
        ? `共 ${active.length} 单在手，按先来后到排列。`
        : '暂时没有待处理的订单。';
    }

    const tickets = $('tickets');
    if (tickets) {
      tickets.innerHTML = active.length ? active.map(renderTicket).join('') : renderIdle();
    }

    const historySummary = $('historySummary');
    if (historySummary) {
      if (history.length === 0) {
        historySummary.textContent = '还没有历史记录。';
      } else if (history.length > HISTORY_LIMIT) {
        historySummary.textContent = `共 ${history.length} 单，显示最近 ${HISTORY_LIMIT} 单。`;
      } else {
        historySummary.textContent = `共 ${history.length} 单。`;
      }
    }

    const historyList = $('historyList');
    if (historyList) {
      const shown = history.slice(0, HISTORY_LIMIT);
      historyList.innerHTML = shown.length
        ? shown.map(renderHistoryRow).join('')
        : '<div class="k-history-empty">已经开饭或取消的订单会记在这里。</div>';
    }

    const clearBtn = $('clearHistoryBtn');
    if (clearBtn) {
      clearBtn.disabled = state.historyBusy || history.length === 0;
      clearBtn.textContent = state.historyBusy ? '清空中…' : '清空记录';
    }

    const refreshBtn = $('refreshOrdersBtn');
    if (refreshBtn) refreshBtn.disabled = state.orderBusyId !== null || state.historyBusy;

    updateDocumentTitle();
  }

  function setStat(statId, valueId, value, hot) {
    const stat = $(statId);
    const number = $(valueId);
    if (stat) stat.classList.toggle('is-hot', Boolean(hot));
    if (number) number.textContent = String(value);
  }

  function renderTicket(order) {
    const primary = PRIMARY_ACTIONS[order.status];
    if (!primary) return '';
    const itemRows = (Array.isArray(order.items) ? order.items : [])
      .map(
        (item) => `
          <li class="k-ticket-item">
            <span class="k-ticket-emoji" aria-hidden="true">${escapeHtml(item.emoji || '🍽️')}</span>
            <span class="k-ticket-name">${escapeHtml(item.name || '')}</span>
            <span class="k-ticket-min">约 ${Number(item.minutes) || 10} 分钟</span>
            <span class="k-ticket-qty">× ${Number(item.qty) || 1}</span>
          </li>`
      )
      .join('');

    const isThisBusy = state.orderBusyId === order.id;
    const anyBusy = state.orderBusyId !== null;
    const busyLabel = isThisBusy ? '处理中…' : primary.label;

    return `
      <article class="k-ticket k-ticket--${escapeHtml(order.status)}" aria-label="订单 ${escapeHtml(order.number)}"${isThisBusy ? ' aria-busy="true"' : ''}>
        <span class="k-ticket-tape" aria-hidden="true"></span>
        <header class="k-ticket-head">
          <div class="k-ticket-id"><span class="k-ticket-hash">#</span>${escapeHtml(order.number)}</div>
          <span class="k-status k-status--${escapeHtml(order.status)}">${escapeHtml(STATUS_LABEL[order.status] || order.status)}</span>
        </header>

        <div class="k-ticket-info">
          <span class="k-ticket-meta">${icon('clock')} ${escapeHtml(fmtTime(order.createdAt))} 下单</span>
          <span class="k-ticket-meta">${icon('cart')} 共 ${sumQty(order.items)} 份</span>
          <span class="k-ticket-meta">${icon('bell')} ${escapeHtml(serveLabel(order))}</span>
        </div>

        <div class="k-ticket-rule" aria-hidden="true"></div>

        <ul class="k-ticket-items">${itemRows || '<li class="k-ticket-item"><span class="k-ticket-name">菜品信息为空</span></li>'}</ul>

        ${order.note ? `
          <div class="k-ticket-note">
            <span class="k-ticket-note-label">她的备注</span>
            <p>${escapeHtml(order.note)}</p>
          </div>` : ''}

        <div class="k-ticket-rule" aria-hidden="true"></div>

        <div class="k-ticket-actions">
          <button class="k-btn k-btn-primary k-btn-lg" type="button" data-action="${primary.action}" data-id="${escapeHtml(order.id)}"${anyBusy ? ' disabled' : ''}>
            ${icon(primary.iconName)} ${escapeHtml(busyLabel)}
          </button>
          ${order.status === 'pending' || order.status === 'accepted' ? `
            <button class="k-btn k-btn-paper-danger k-btn-lg" type="button" data-action="cancel-order" data-id="${escapeHtml(order.id)}"${anyBusy ? ' disabled' : ''}>
              ${icon('close')} 今天做不了
            </button>` : ''}
        </div>
      </article>`;
  }

  function renderIdle() {
    return `
      <div class="k-idle">
        <span class="k-idle-art" aria-hidden="true">🍳</span>
        <div class="k-idle-copy">
          <h3 class="k-idle-title">厨房暂时待命</h3>
          <p class="k-idle-text">她一提交订单，小票就会出现在这里。趁现在去整理一下菜单。</p>
        </div>
        <button class="k-btn k-btn-ghost k-btn-sm" type="button" data-action="go-menu">菜单管理</button>
      </div>`;
  }

  function renderHistoryRow(order) {
    const status = order.status === 'done' ? 'done' : 'cancelled';
    const statusLabel = order.status === 'done' ? '已开饭' : '已取消';
    const when = order.doneAt || order.cancelledAt || order.updatedAt || order.createdAt;
    const itemsSummary = (Array.isArray(order.items) ? order.items : [])
      .map((item) => `${item.name}${Number(item.qty) > 1 ? `×${Number(item.qty)}` : ''}`)
      .join('、');

    const extraParts = [];
    if (order.status === 'cancelled') {
      if (order.cancelledBy === 'chef') extraParts.push('大厨取消');
      else if (order.cancelledBy === 'customer') extraParts.push('顾客取消');
      if (order.cancelReason) extraParts.push(order.cancelReason);
    }

    return `
      <div class="k-history-row">
        <span class="k-status k-status--${status}">${statusLabel}</span>
        <div class="k-history-main">
          <div class="k-history-title">${escapeHtml(itemsSummary || '（没有菜品记录）')}</div>
          <div class="k-history-meta">${escapeHtml(formatDateTime(when))}${extraParts.length ? ` · ${escapeHtml(extraParts.join(' · '))}` : ''}</div>
        </div>
        <span class="k-history-number">#${escapeHtml(order.number)}</span>
      </div>`;
  }

  // -------------------------------------------------------------------------
  // Menu rendering
  // -------------------------------------------------------------------------

  function filteredDishes() {
    const keyword = state.search.trim().toLowerCase();
    const categoryId = state.menuCategory;
    return state.menu.dishes.filter((dish) => {
      if (categoryId !== MENU_CATEGORY_ALL && dish.category !== categoryId) return false;
      if (!keyword) return true;
      const category = findCategory(dish.category);
      const haystack = [
        dish.name,
        dish.tag,
        dish.description,
        dish.difficulty,
        dish.emoji,
        category ? category.name : ''
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }

  function renderMenu() {
    renderCategories();
    renderCategoryFilter();
    renderDishList();
    updateDishSummary();
  }

  function renderCategories() {
    const container = $('categoryList');
    if (!container) return;
    const counts = new Map();
    for (const dish of state.menu.dishes) {
      counts.set(dish.category, (counts.get(dish.category) || 0) + 1);
    }

    if (state.menu.categories.length === 0) {
      container.innerHTML = '<div class="k-empty k-empty--slim"><h3>还没有分类</h3><p>先新增一个分类，再把菜品放进去。</p></div>';
      return;
    }

    const disabled = state.menuBusy ? ' disabled' : '';
    container.innerHTML = state.menu.categories
      .map((category) => {
        const count = counts.get(category.id) || 0;
        return `
          <article class="k-category">
            <span class="k-category-emoji" aria-hidden="true">${escapeHtml(category.emoji || '🍽️')}</span>
            <div class="k-category-main">
              <div class="k-category-name">${escapeHtml(category.name)}</div>
              <div class="k-category-count">${count > 0 ? `${count} 道菜` : '暂无菜品'}</div>
            </div>
            <div class="k-category-actions">
              <button class="k-btn k-btn-ghost k-btn-xs" type="button" data-action="edit-category" data-id="${escapeHtml(category.id)}" aria-label="编辑分类 ${escapeHtml(category.name)}"${disabled}>
                ${icon('edit')} 编辑
              </button>
              <button class="k-btn k-btn-danger-ghost k-btn-xs" type="button" data-action="delete-category" data-id="${escapeHtml(category.id)}" aria-label="删除分类 ${escapeHtml(category.name)}"${disabled}>
                ${icon('trash')} 删除
              </button>
            </div>
          </article>`;
      })
      .join('');
  }

  function renderCategoryFilter() {
    const container = $('categoryFilter');
    if (!container) return;

    const counts = new Map();
    for (const dish of state.menu.dishes) {
      counts.set(dish.category, (counts.get(dish.category) || 0) + 1);
    }

    const chips = [
      `<button class="k-chip ${state.menuCategory === MENU_CATEGORY_ALL ? 'is-active' : ''}" type="button" data-action="filter-category" data-category="${MENU_CATEGORY_ALL}" aria-pressed="${state.menuCategory === MENU_CATEGORY_ALL}">
        <span>全部</span><span class="k-chip-count">${state.menu.dishes.length}</span>
      </button>`
    ];

    for (const category of state.menu.categories) {
      const active = state.menuCategory === category.id;
      chips.push(
        `<button class="k-chip ${active ? 'is-active' : ''}" type="button" data-action="filter-category" data-category="${escapeHtml(category.id)}" aria-pressed="${active}">
          <span aria-hidden="true">${escapeHtml(category.emoji || '🍽️')}</span>
          <span>${escapeHtml(category.name)}</span>
          <span class="k-chip-count">${counts.get(category.id) || 0}</span>
        </button>`
      );
    }

    container.innerHTML = chips.join('');
  }

  function updateDishSummary() {
    const node = $('dishSummary');
    if (!node) return;
    const total = state.menu.dishes.length;
    const shown = filteredDishes().length;
    const filtering = state.menuCategory !== MENU_CATEGORY_ALL || state.search.trim() !== '';

    if (total === 0) {
      node.textContent = '菜单里还没有菜品，点右上角「新增菜品」加第一道菜。';
    } else if (filtering) {
      node.textContent = `找到 ${shown} 道菜（共 ${total} 道）。`;
    } else {
      node.textContent = `共 ${total} 道菜 · ${state.menu.categories.length} 个分类。`;
    }
  }

  function renderDishList() {
    const container = $('dishList');
    if (!container) return;

    if (state.menu.dishes.length === 0) {
      container.innerHTML = `
        <div class="k-empty">
          <span class="k-empty-art" aria-hidden="true">🍽️</span>
          <h3>菜单还是空的</h3>
          <p>点「新增菜品」加第一道菜，点餐页马上就能看到。</p>
        </div>`;
      return;
    }

    const dishes = filteredDishes();
    if (dishes.length === 0) {
      container.innerHTML = `
        <div class="k-empty">
          <span class="k-empty-art" aria-hidden="true">🔎</span>
          <h3>没有找到匹配的菜品</h3>
          <p>换个关键词，或者清空当前筛选。</p>
          <button class="k-btn k-btn-ghost k-btn-sm" type="button" data-action="clear-filters">清空筛选</button>
        </div>`;
      return;
    }

    const disabled = state.menuBusy ? ' disabled' : '';

    container.innerHTML = dishes
      .map((dish) => {
        const category = findCategory(dish.category);
        const colors = safeColors(dish.colors);
        return `
          <article class="k-dish">
            <div class="k-dish-art" style="--dish-a:${colors[0]};--dish-b:${colors[1]}" aria-hidden="true">
              <span>${escapeHtml(dish.emoji || '🍽️')}</span>
            </div>
            <div class="k-dish-body">
              <div class="k-dish-top">
                <h3 class="k-dish-name">${escapeHtml(dish.name)}</h3>
                <span class="k-dish-cat">${escapeHtml(category ? `${category.emoji || '🍽️'} ${category.name}` : '未分类')}</span>
              </div>
              ${dish.tag ? `<span class="k-dish-tag">${escapeHtml(dish.tag)}</span>` : ''}
              ${dish.description ? `<p class="k-dish-desc">${escapeHtml(dish.description)}</p>` : ''}
              <div class="k-dish-meta">
                <span class="k-dish-meta-item">${icon('clock')} ${Number(dish.minutes) || 10} 分钟</span>
                <span class="k-dish-meta-item">${escapeHtml(dish.difficulty || '简单')}</span>
              </div>
              <div class="k-dish-actions">
                <button class="k-btn k-btn-ghost k-btn-xs" type="button" data-action="edit-dish" data-id="${escapeHtml(dish.id)}" aria-label="编辑菜品 ${escapeHtml(dish.name)}"${disabled}>
                  ${icon('edit')} 编辑
                </button>
                <button class="k-btn k-btn-danger-ghost k-btn-xs" type="button" data-action="delete-dish" data-id="${escapeHtml(dish.id)}" aria-label="删除菜品 ${escapeHtml(dish.name)}"${disabled}>
                  ${icon('trash')} 删除
                </button>
              </div>
            </div>
          </article>`;
      })
      .join('');
  }

  function selectMenuCategory(categoryId) {
    if (
      categoryId !== MENU_CATEGORY_ALL &&
      !state.menu.categories.some((category) => category.id === categoryId)
    ) {
      return;
    }
    if (state.menuCategory === categoryId) return;
    state.menuCategory = categoryId;
    renderCategoryFilter();
    renderDishList();
    updateDishSummary();
  }

  function clearFilters() {
    state.search = '';
    state.menuCategory = MENU_CATEGORY_ALL;
    const input = $('dishSearch');
    if (input) input.value = '';
    renderCategoryFilter();
    renderDishList();
    updateDishSummary();
  }

  // -------------------------------------------------------------------------
  // Sheet (dish / category form)
  // -------------------------------------------------------------------------

  function openDishSheet(dish) {
    if (state.menuBusy) return;
    if (state.menu.categories.length === 0) {
      showToast('还没有分类，请先新增一个分类。', 'error');
      return;
    }

    state.sheetOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const colors = dish ? safeColors(dish.colors) : [...COLOR_PRESETS[0].colors];
    const matched = COLOR_PRESETS.find((preset) => sameColors(preset.colors, colors));

    state.sheet = {
      type: 'dish',
      mode: dish ? 'edit' : 'create',
      dishId: dish ? dish.id : null,
      dish: dish ? { ...dish, colors: [...colors] } : null,
      colors,
      colorName: matched ? matched.name : dish ? '当前配色' : COLOR_PRESETS[0].name,
      submitting: false
    };
    renderSheet();
  }

  function openCategorySheet(category) {
    if (state.menuBusy) return;
    state.sheetOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.sheet = {
      type: 'category',
      mode: category ? 'edit' : 'create',
      categoryId: category ? category.id : null,
      category: category ? { ...category } : null,
      submitting: false
    };
    renderSheet();
  }

  function renderSheet() {
    const overlay = $('sheetOverlay');
    if (!overlay || !state.sheet) return;
    overlay.innerHTML =
      state.sheet.type === 'dish' ? dishSheetMarkup(state.sheet) : categorySheetMarkup(state.sheet);
    overlay.hidden = false;
    syncBodyLock();
    requestAnimationFrame(() => {
      const sheet = overlay.querySelector('.k-sheet');
      if (sheet) sheet.focus({ preventScroll: true });
    });
  }

  function dishSheetMarkup(sheet) {
    const dish = sheet.dish || {};
    const categories = state.menu.categories;
    const title = sheet.mode === 'edit' ? '编辑菜品' : '新增菜品';
    const subtitle =
      sheet.mode === 'edit'
        ? '保存后点餐页会立刻更新这道菜。'
        : '填好后保存，点餐页马上就能看到这道菜。';
    const defaultCategory =
      dish.category ||
      (sheet.mode === 'create' ? (categories[0] && categories[0].id) || '' : '');
    const categoryExists = categories.some((category) => category.id === defaultCategory);
    const placeholderOption = categoryExists
      ? ''
      : '<option value="" disabled selected>请选择分类</option>';
    const categoryOptions = categories
      .map(
        (category) =>
          `<option value="${escapeHtml(category.id)}"${category.id === defaultCategory ? ' selected' : ''}>${escapeHtml(category.emoji || '🍽️')} ${escapeHtml(category.name)}</option>`
      )
      .join('');

    const colorButtons = COLOR_PRESETS.map((preset, index) => {
      const active = sameColors(preset.colors, sheet.colors);
      return `
        <button class="k-color-option ${active ? 'is-active' : ''}" type="button" data-action="pick-color" data-index="${index}" aria-pressed="${active}">
          <span class="k-color-swatch" style="--sw-a:${preset.colors[0]};--sw-b:${preset.colors[1]}" aria-hidden="true"></span>
          <span class="k-color-name">${escapeHtml(preset.name)}</span>
        </button>`;
    }).join('');

    const emojiChips = QUICK_EMOJI.map(
      (emoji) =>
        `<button class="k-emoji-chip" type="button" data-action="pick-emoji" data-emoji="${escapeHtml(emoji)}" aria-label="使用表情 ${escapeHtml(emoji)}">${escapeHtml(emoji)}</button>`
    ).join('');

    const minutes = dish.minutes != null ? dish.minutes : 10;

    return `
      <div class="k-sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle" tabindex="-1">
        <div class="k-sheet-head">
          <div>
            <h2 id="sheetTitle">${title}</h2>
            <p>${subtitle}</p>
          </div>
          <button class="k-sheet-close" type="button" data-action="close-sheet" aria-label="关闭">${icon('close')}</button>
        </div>
        <form class="k-sheet-form" id="dishForm" novalidate>
          <div class="k-sheet-body">
            <div class="k-field">
              <label class="k-label" for="dishName">菜名 <small>必填，最多 30 字</small></label>
              <input class="k-input" id="dishName" name="name" type="text" maxlength="30" required autocomplete="off" placeholder="比如：番茄牛腩煲" value="${escapeHtml(dish.name || '')}">
            </div>

            <div class="k-field-row">
              <div class="k-field">
                <label class="k-label" for="dishEmoji">表情符号 <small>可选</small></label>
                <input class="k-input" id="dishEmoji" name="emoji" type="text" maxlength="16" autocomplete="off" placeholder="🍅" value="${escapeHtml(dish.emoji || '')}">
                <div class="k-emoji-quick" role="group" aria-label="常用表情">${emojiChips}</div>
              </div>
              <div class="k-field">
                <label class="k-label" for="dishCategory">分类 <small>必填</small></label>
                <select class="k-select" id="dishCategory" name="category" required>
                  ${placeholderOption}${categoryOptions}
                </select>
                <p class="k-hint">要新增或调整分类，请先关闭表单，到上方「分类」区域操作。</p>
              </div>
            </div>

            <div class="k-field">
              <label class="k-label" for="dishDescription">描述 <small>可选，最多 200 字</small></label>
              <textarea class="k-textarea" id="dishDescription" name="description" maxlength="200" placeholder="这道菜是什么味道？">${escapeHtml(dish.description || '')}</textarea>
            </div>

            <div class="k-field">
              <label class="k-label" for="dishTag">标签 <small>可选，最多 20 字</small></label>
              <input class="k-input" id="dishTag" name="tag" type="text" maxlength="20" autocomplete="off" placeholder="比如：大厨拿手 / 快手" value="${escapeHtml(dish.tag || '')}">
            </div>

            <div class="k-field-row">
              <div class="k-field">
                <label class="k-label" for="dishMinutes">做菜时间 <small>1–240 分钟</small></label>
                <div class="k-input-affix">
                  <input class="k-input" id="dishMinutes" name="minutes" type="number" inputmode="numeric" min="1" max="240" step="1" value="${escapeHtml(minutes)}">
                  <span>分钟</span>
                </div>
              </div>
              <div class="k-field">
                <label class="k-label" for="dishDifficulty">难度 <small>最多 12 字</small></label>
                <input class="k-input" id="dishDifficulty" name="difficulty" type="text" maxlength="12" list="difficultyOptions" autocomplete="off" placeholder="简单" value="${escapeHtml(dish.difficulty || '简单')}">
                <datalist id="difficultyOptions">
                  <option value="简单"></option>
                  <option value="进阶"></option>
                  <option value="大厨"></option>
                </datalist>
              </div>
            </div>

            <div class="k-field">
              <span class="k-label" id="colorLabel">配色 <small>选一套渐变</small></span>
              <div class="k-color-preview" aria-live="polite">
                <span class="k-color-preview-art" id="colorPreviewArt" style="--sw-a:${sheet.colors[0]};--sw-b:${sheet.colors[1]}" aria-hidden="true">
                  <span id="colorPreviewEmoji">${escapeHtml(dish.emoji || '🍽️')}</span>
                </span>
                <span class="k-color-preview-text">
                  <strong id="colorPreviewName">${escapeHtml(sheet.colorName)}</strong><br>
                  <span id="colorPreviewHex">${escapeHtml(sheet.colors[0])} → ${escapeHtml(sheet.colors[1])}</span>
                </span>
              </div>
              <div class="k-color-grid" role="group" aria-labelledby="colorLabel">${colorButtons}</div>
            </div>

            <div class="k-form-error" id="sheetError" role="alert" hidden></div>
          </div>
          <div class="k-sheet-foot">
            <button class="k-btn k-btn-ghost" type="button" data-action="close-sheet">取消</button>
            <button class="k-btn k-btn-primary" type="submit" data-sheet-submit data-idle-label="${sheet.mode === 'edit' ? '保存修改' : '添加菜品'}">${sheet.mode === 'edit' ? '保存修改' : '添加菜品'}</button>
          </div>
        </form>
      </div>`;
  }

  function categorySheetMarkup(sheet) {
    const category = sheet.category || {};
    const title = sheet.mode === 'edit' ? '编辑分类' : '新增分类';
    const subtitle =
      sheet.mode === 'edit'
        ? '改名或换表情后，点餐页的分类筛选会同步更新。'
        : '新分类会出现在点餐页的分类筛选里。';
    const emojiChips = CATEGORY_EMOJI.map(
      (emoji) =>
        `<button class="k-emoji-chip" type="button" data-action="pick-emoji" data-emoji="${escapeHtml(emoji)}" aria-label="使用表情 ${escapeHtml(emoji)}">${escapeHtml(emoji)}</button>`
    ).join('');

    return `
      <div class="k-sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle" tabindex="-1">
        <div class="k-sheet-head">
          <div>
            <h2 id="sheetTitle">${title}</h2>
            <p>${subtitle}</p>
          </div>
          <button class="k-sheet-close" type="button" data-action="close-sheet" aria-label="关闭">${icon('close')}</button>
        </div>
        <form class="k-sheet-form" id="categoryForm" novalidate>
          <div class="k-sheet-body">
            <div class="k-field">
              <label class="k-label" for="categoryName">分类名称 <small>必填，最多 16 字</small></label>
              <input class="k-input" id="categoryName" name="name" type="text" maxlength="16" required autocomplete="off" placeholder="比如：下饭菜" value="${escapeHtml(category.name || '')}">
            </div>
            <div class="k-field">
              <label class="k-label" for="categoryEmoji">分类表情 <small>可选</small></label>
              <input class="k-input" id="categoryEmoji" name="emoji" type="text" maxlength="16" autocomplete="off" placeholder="🍚" value="${escapeHtml(category.emoji || '')}">
              <div class="k-emoji-quick" role="group" aria-label="常用表情">${emojiChips}</div>
            </div>
            <p class="k-hint">分类 id 由系统生成，不能修改；改名不会影响已经归类到这里的菜品。</p>
            <div class="k-form-error" id="sheetError" role="alert" hidden></div>
          </div>
          <div class="k-sheet-foot">
            <button class="k-btn k-btn-ghost" type="button" data-action="close-sheet">取消</button>
            <button class="k-btn k-btn-primary" type="submit" data-sheet-submit data-idle-label="${sheet.mode === 'edit' ? '保存修改' : '添加分类'}">${sheet.mode === 'edit' ? '保存修改' : '添加分类'}</button>
          </div>
        </form>
      </div>`;
  }

  function closeSheet() {
    if (!state.sheet || state.sheet.submitting) return;
    const overlay = $('sheetOverlay');
    state.sheet = null;
    if (overlay) {
      overlay.hidden = true;
      overlay.innerHTML = '';
    }
    syncBodyLock();
    const opener = state.sheetOpener;
    state.sheetOpener = null;
    restoreFocus(opener);
  }

  function pickColor(index) {
    if (!state.sheet || state.sheet.type !== 'dish' || state.sheet.submitting) return;
    const preset = COLOR_PRESETS[index];
    if (!preset) return;
    state.sheet.colors = [...preset.colors];
    state.sheet.colorName = preset.name;

    const overlay = $('sheetOverlay');
    if (!overlay) return;
    overlay.querySelectorAll('.k-color-option').forEach((button) => {
      const active = Number(button.dataset.index) === index;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const art = $('colorPreviewArt');
    if (art) {
      art.style.setProperty('--sw-a', preset.colors[0]);
      art.style.setProperty('--sw-b', preset.colors[1]);
    }
    const nameNode = $('colorPreviewName');
    if (nameNode) nameNode.textContent = preset.name;
    const hexNode = $('colorPreviewHex');
    if (hexNode) hexNode.textContent = `${preset.colors[0]} → ${preset.colors[1]}`;
  }

  function pickEmoji(emoji) {
    if (!state.sheet || state.sheet.submitting) return;
    if (state.sheet.type === 'dish') {
      const input = $('dishEmoji');
      if (input) input.value = emoji;
      const preview = $('colorPreviewEmoji');
      if (preview) preview.textContent = emoji || '🍽️';
    } else if (state.sheet.type === 'category') {
      const input = $('categoryEmoji');
      if (input) input.value = emoji;
    }
  }

  function setSheetError(message) {
    const node = $('sheetError');
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
    if (message) {
      try {
        node.scrollIntoView({ block: 'nearest' });
      } catch {
        // 忽略滚动失败。
      }
    }
  }

  function sheetValidation(message, field) {
    setSheetError(message);
    if (field && typeof field.focus === 'function') {
      try {
        field.focus();
      } catch {
        // 忽略聚焦失败。
      }
    }
  }

  function setSheetSubmitting(busy) {
    if (!state.sheet) return;
    state.sheet.submitting = busy;
    const overlay = $('sheetOverlay');
    if (!overlay) return;

    overlay
      .querySelectorAll('.k-sheet-form input, .k-sheet-form select, .k-sheet-form textarea, .k-sheet-form button')
      .forEach((control) => {
        if (busy) {
          control.dataset.prevDisabled = control.disabled ? '1' : '0';
          control.disabled = true;
        } else {
          control.disabled = control.dataset.prevDisabled === '1';
          delete control.dataset.prevDisabled;
        }
      });

    const save = overlay.querySelector('[data-sheet-submit]');
    if (save) {
      save.textContent = busy ? '保存中…' : save.dataset.idleLabel || '保存';
    }
    const form = overlay.querySelector('.k-sheet-form');
    if (form) form.setAttribute('aria-busy', busy ? 'true' : 'false');
    if (busy) setSheetError('');
  }

  // -------------------------------------------------------------------------
  // Sheet submit handlers
  // -------------------------------------------------------------------------

  function applyMenuFromWrite(payload) {
    if (
      payload &&
      Array.isArray(payload.categories) &&
      Array.isArray(payload.dishes)
    ) {
      applyMenu(payload, { source: 'local' });
      return true;
    }
    syncMenuSilently();
    return false;
  }

  async function submitDishForm() {
    if (!state.sheet || state.sheet.type !== 'dish' || state.sheet.submitting) return;

    const nameInput = $('dishName');
    const emojiInput = $('dishEmoji');
    const categoryInput = $('dishCategory');
    const descriptionInput = $('dishDescription');
    const tagInput = $('dishTag');
    const minutesInput = $('dishMinutes');
    const difficultyInput = $('dishDifficulty');
    if (
      !nameInput ||
      !emojiInput ||
      !categoryInput ||
      !descriptionInput ||
      !tagInput ||
      !minutesInput ||
      !difficultyInput
    ) {
      setSheetError('表单没有加载完整，请关闭后重新打开。');
      return;
    }

    const name = nameInput.value.trim();
    if (!name) return sheetValidation('请填写菜名。', nameInput);
    if (name.length > 30) return sheetValidation('菜名最多 30 个字。', nameInput);

    const emoji = emojiInput.value.trim();
    if (emoji.length > 16) return sheetValidation('表情符号最多 16 个字。', emojiInput);

    const category = categoryInput.value;
    if (!category) return sheetValidation('请选择分类。', categoryInput);
    if (!state.menu.categories.some((item) => item.id === category)) {
      return sheetValidation('所选分类已经不存在，请重新选择。', categoryInput);
    }

    const description = descriptionInput.value.trim();
    if (description.length > 200) {
      return sheetValidation('菜品描述最多 200 个字。', descriptionInput);
    }

    const tag = tagInput.value.trim();
    if (tag.length > 20) return sheetValidation('标签最多 20 个字。', tagInput);

    const minutesText = minutesInput.value.trim();
    const minutes = Number(minutesText);
    if (!minutesText || !Number.isInteger(minutes) || minutes < 1 || minutes > 240) {
      return sheetValidation('做菜时间需要是 1 到 240 之间的整数分钟。', minutesInput);
    }

    const difficulty = difficultyInput.value.trim();
    if (difficulty.length > 12) {
      return sheetValidation('难度最多 12 个字。', difficultyInput);
    }

    const payload = {
      name,
      emoji,
      category,
      description,
      tag,
      minutes,
      difficulty: difficulty || '简单',
      colors: safeColors(state.sheet.colors)
    };

    const wasEdit = state.sheet.mode === 'edit';
    const dishId = state.sheet.dishId;

    setSheetSubmitting(true);
    try {
      const result = wasEdit
        ? await api(`/api/menu/dishes/${encodeURIComponent(dishId)}`, {
            method: 'PATCH',
            body: JSON.stringify(payload)
          })
        : await api('/api/menu/dishes', {
            method: 'POST',
            body: JSON.stringify(payload)
          });

      if (!state.sheet) return;
      state.sheet.submitting = false;
      closeSheet();
      applyMenuFromWrite(result);
      hideMenuNotice();
      showToast(wasEdit ? `已保存：${name}` : `已添加：${name}`, 'success');
    } catch (error) {
      if (!state.sheet) return;
      setSheetSubmitting(false);
      setSheetError(error.message || '保存失败，请再试一次。');
      if (error.status === 404 || error.status === 409) {
        syncMenuSilently();
      }
    }
  }

  async function submitCategoryForm() {
    if (!state.sheet || state.sheet.type !== 'category' || state.sheet.submitting) return;

    const nameInput = $('categoryName');
    const emojiInput = $('categoryEmoji');
    if (!nameInput || !emojiInput) {
      setSheetError('表单没有加载完整，请关闭后重新打开。');
      return;
    }

    const name = nameInput.value.trim();
    if (!name) return sheetValidation('请填写分类名称。', nameInput);
    if (name.length > 16) return sheetValidation('分类名称最多 16 个字。', nameInput);

    const emoji = emojiInput.value.trim();
    if (emoji.length > 16) return sheetValidation('分类表情最多 16 个字。', emojiInput);

    const payload = { name, emoji };
    const wasEdit = state.sheet.mode === 'edit';
    const categoryId = state.sheet.categoryId;

    setSheetSubmitting(true);
    try {
      const result = wasEdit
        ? await api(`/api/menu/categories/${encodeURIComponent(categoryId)}`, {
            method: 'PATCH',
            body: JSON.stringify(payload)
          })
        : await api('/api/menu/categories', {
            method: 'POST',
            body: JSON.stringify(payload)
          });

      if (!state.sheet) return;
      state.sheet.submitting = false;
      closeSheet();
      applyMenuFromWrite(result);
      hideMenuNotice();
      showToast(wasEdit ? `已保存分类：${name}` : `已添加分类：${name}`, 'success');
    } catch (error) {
      if (!state.sheet) return;
      setSheetSubmitting(false);
      setSheetError(error.message || '保存失败，请再试一次。');
      if (error.status === 404 || error.status === 409) {
        syncMenuSilently();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Confirm dialog
  // -------------------------------------------------------------------------

  function askConfirm({ title, text, okText = '确定', cancelText = '再想想', danger = true, onOk }) {
    const overlay = $('confirmOverlay');
    if (!overlay) return;
    if (state.confirmOpen) closeConfirm(false);

    const titleNode = $('confirmTitle');
    const textNode = $('confirmText');
    const okBtn = $('confirmOkBtn');
    const cancelBtn = $('confirmCancelBtn');
    if (!titleNode || !textNode || !okBtn || !cancelBtn) return;

    state.confirmOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    titleNode.textContent = title;
    textNode.textContent = text;
    okBtn.textContent = okText;
    cancelBtn.textContent = cancelText;
    okBtn.classList.toggle('k-btn-danger', Boolean(danger));
    okBtn.classList.toggle('k-btn-primary', !danger);
    state.confirmCallback = typeof onOk === 'function' ? onOk : null;
    state.confirmOpen = true;
    overlay.hidden = false;
    syncBodyLock();
    requestAnimationFrame(() => {
      cancelBtn.focus({ preventScroll: true });
    });
  }

  function closeConfirm(runCallback = false) {
    if (!state.confirmOpen) return;
    const callback = runCallback ? state.confirmCallback : null;
    state.confirmOpen = false;
    state.confirmCallback = null;
    const overlay = $('confirmOverlay');
    if (overlay) overlay.hidden = true;
    syncBodyLock();
    const opener = state.confirmOpener;
    state.confirmOpener = null;
    restoreFocus(opener);

    if (callback) {
      try {
        const result = callback();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch {
        // 回调里的异常由各自流程处理，这里只避免弹窗关闭失败。
      }
    }
  }

  // -------------------------------------------------------------------------
  // Order actions
  // -------------------------------------------------------------------------

  async function performOrderAction(orderId, body) {
    if (state.orderBusyId || state.historyBusy) return;
    const order = state.orders.find((item) => item.id === orderId);
    if (!order) {
      showToast('这一单已经不存在了。', 'info');
      syncOrdersSilently();
      return;
    }

    state.orderBusyId = orderId;
    renderOrders();

    let succeeded = false;
    try {
      const payload = await api(`/api/orders/${encodeURIComponent(orderId)}`, {
        method: 'PATCH',
        body: JSON.stringify(body)
      });
      if (payload && Array.isArray(payload.orders)) {
        applyOrders(payload.orders, { source: 'local' });
      }
      succeeded = true;
    } catch (error) {
      showToast(error.message || '操作没有成功，请再试一次。', 'error');
      if (error.status === 404 || error.status === 409) {
        await syncOrdersSilently();
      }
    } finally {
      state.orderBusyId = null;
      if (state.booted) renderOrders();
    }

    if (!succeeded) return;
    if (body.action === 'accept') {
      showToast('已接单，准备开火。', 'success');
    } else if (body.action === 'start') {
      showToast('开始做饭，火候交给你。', 'success');
    } else if (body.action === 'finish') {
      showToast('开饭啦，辛苦啦。', 'success');
    } else if (body.action === 'cancel') {
      showToast('已取消这一单，记得跟她说一声。', 'info');
    }
  }

  function askCancelOrder(orderId) {
    const order = state.orders.find((item) => item.id === orderId);
    if (!order) {
      showToast('这一单已经不存在了。', 'info');
      syncOrdersSilently();
      return;
    }
    askConfirm({
      title: '今天做不了这一单？',
      text: `订单 #${order.number} 会取消，取消后没法恢复。她那边会收到提醒，记得再跟她说一声。`,
      okText: '取消这一单',
      danger: true,
      onOk: () => performOrderAction(orderId, { action: 'cancel', by: 'chef' })
    });
  }

  function askClearHistory() {
    if (state.historyBusy) return;
    const historyCount = state.orders.filter((order) => !ACTIVE_STATUSES.has(order.status)).length;
    if (historyCount === 0) {
      showToast('还没有历史记录可以清空。', 'info');
      return;
    }
    askConfirm({
      title: '清空厨房记录？',
      text: '只会清掉已经开饭和已取消的历史订单，正在进行的这一单不受影响。',
      okText: '清空记录',
      danger: true,
      onOk: clearHistoryNow
    });
  }

  async function clearHistoryNow() {
    if (state.historyBusy) return;
    state.historyBusy = true;
    renderOrders();
    try {
      const payload = await api('/api/orders/history', { method: 'DELETE' });
      if (payload && Array.isArray(payload.orders)) {
        applyOrders(payload.orders, { source: 'local' });
      }
      showToast('历史记录已经清空。', 'success');
    } catch (error) {
      showToast(error.message || '清空失败，请再试一次。', 'error');
      if (error.status === 404 || error.status === 409) {
        await syncOrdersSilently();
      }
    } finally {
      state.historyBusy = false;
      if (state.booted) renderOrders();
    }
  }

  async function refreshAll() {
    if (!state.booted) return;
    const ok = await syncAllSilently();
    showToast(ok ? '已刷新到最新状态。' : '刷新失败，请检查后厨服务。', ok ? 'success' : 'error');
  }

  // -------------------------------------------------------------------------
  // Menu actions
  // -------------------------------------------------------------------------

  function askDeleteDish(dishId) {
    if (state.menuBusy) return;
    const dish = findDish(dishId);
    if (!dish) {
      showToast('这道菜已经不存在了。', 'info');
      syncMenuSilently();
      return;
    }
    askConfirm({
      title: '删除这道菜？',
      text: `「${dish.name}」会从菜单和点餐页同时消失，删除后没法恢复。`,
      okText: '删除菜品',
      danger: true,
      onOk: () => deleteDishNow(dish.id, dish.name)
    });
  }

  async function deleteDishNow(dishId, dishName) {
    if (state.menuBusy) return;
    state.menuBusy = true;
    renderMenu();
    try {
      const payload = await api(`/api/menu/dishes/${encodeURIComponent(dishId)}`, {
        method: 'DELETE'
      });
      applyMenuFromWrite(payload);
      hideMenuNotice();
      showToast(`已删除：${dishName}`, 'success');
    } catch (error) {
      const message = error.message || '删除菜品失败，请再试一次。';
      showMenuNotice(message, 'error');
      showToast(message, 'error');
      if (error.status === 404 || error.status === 409) {
        syncMenuSilently();
      }
    } finally {
      state.menuBusy = false;
      if (state.booted) renderMenu();
    }
  }

  function askDeleteCategory(categoryId) {
    if (state.menuBusy) return;
    const category = findCategory(categoryId);
    if (!category) {
      showToast('这个分类已经不存在了。', 'info');
      syncMenuSilently();
      return;
    }

    const count = state.menu.dishes.filter((dish) => dish.category === category.id).length;
    let text = `「${category.name}」会从菜单和点餐页同时消失。`;
    if (count > 0) {
      text = `「${category.name}」下面还有 ${count} 道菜。有菜品的分类服务端不会允许删除，需要先把这些菜移到别的分类或删除。`;
    } else if (state.menu.categories.length <= 1) {
      text = '这是菜单里最后一个分类。服务端要求至少保留一个分类，所以删除会被拒绝。';
    }

    askConfirm({
      title: '删除这个分类？',
      text,
      okText: '删除分类',
      danger: true,
      onOk: () => deleteCategoryNow(category.id, category.name)
    });
  }

  async function deleteCategoryNow(categoryId, categoryName) {
    if (state.menuBusy) return;
    state.menuBusy = true;
    renderMenu();
    try {
      const payload = await api(`/api/menu/categories/${encodeURIComponent(categoryId)}`, {
        method: 'DELETE'
      });
      applyMenuFromWrite(payload);
      hideMenuNotice();
      showToast(`已删除分类：${categoryName}`, 'success');
    } catch (error) {
      const message = error.message || '删除分类失败，请再试一次。';
      showMenuNotice(message, 'error');
      showToast(message, 'error');
      if (error.status === 404 || error.status === 409) {
        syncMenuSilently();
      }
    } finally {
      state.menuBusy = false;
      if (state.booted) renderMenu();
    }
  }

  // -------------------------------------------------------------------------
  // Realtime sync
  // -------------------------------------------------------------------------

  async function applyMenu(payload, options = {}) {
    const source = options.source || 'sse';
    const next = normalizeMenuSnapshot(payload);
    if (source !== 'local' && menuSignature(next) === menuSignature(state.menu)) {
      return;
    }

    state.menu = next;
    if (
      state.menuCategory !== MENU_CATEGORY_ALL &&
      !next.categories.some((category) => category.id === state.menuCategory)
    ) {
      state.menuCategory = MENU_CATEGORY_ALL;
    }
    if (state.booted) renderMenu();
  }

  function applyOrders(nextOrders, options = {}) {
    const source = options.source || 'sse';
    const next = sortOrders(nextOrders);

    if (source !== 'local' && orderSignature(next) === orderSignature(state.orders)) {
      return;
    }

    if (source !== 'local') {
      const previousActive = state.orders.filter((order) => ACTIVE_STATUSES.has(order.status));
      const previousIds = new Set(previousActive.map((order) => order.id));
      const nextActive = next.filter((order) => ACTIVE_STATUSES.has(order.status));

      const fresh = nextActive.filter((order) => !previousIds.has(order.id));
      if (fresh.length > 0) {
        showToast('有新订单啦，快看看小票。', 'success');
      } else {
        for (const order of nextActive) {
          const previous = previousActive.find((item) => item.id === order.id);
          if (previous && sumQty(order.items) > sumQty(previous.items)) {
            showToast(`订单 #${order.number} 又加菜啦，小票已更新。`, 'info');
            break;
          }
        }
      }
    }

    state.orders = next;
    if (state.booted) renderOrders();
  }

  async function syncOrdersSilently() {
    try {
      const payload = await api('/api/state');
      if (payload && Array.isArray(payload.orders)) {
        applyOrders(payload.orders, { source: 'sync' });
      }
      return true;
    } catch {
      setConnection('offline');
      return false;
    }
  }

  async function syncMenuSilently() {
    try {
      const payload = await api('/api/menu');
      if (
        payload &&
        Array.isArray(payload.categories) &&
        Array.isArray(payload.dishes)
      ) {
        applyMenu(payload, { source: 'sync' });
      }
      return true;
    } catch {
      return false;
    }
  }

  async function syncAllSilently() {
    try {
      const [statePayload, menuPayload] = await Promise.all([
        api('/api/state'),
        api('/api/menu')
      ]);
      state.lastSyncAt = Date.now();
      if (statePayload && Array.isArray(statePayload.orders)) {
        applyOrders(statePayload.orders, { source: 'sync' });
      }
      if (
        menuPayload &&
        Array.isArray(menuPayload.categories) &&
        Array.isArray(menuPayload.dishes)
      ) {
        applyMenu(menuPayload, { source: 'sync' });
      }
      return true;
    } catch {
      setConnection('offline');
      return false;
    }
  }

  function connectSse() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }

    setConnection('connecting');
    const source = new EventSource('/api/events');
    state.eventSource = source;

    source.addEventListener('open', () => {
      if (source !== state.eventSource) return;
      setConnection('online');
      state.lastSyncAt = Date.now();
      syncAllSilently();
    });

    source.addEventListener('orders', (event) => {
      if (source !== state.eventSource) return;
      setConnection('online');
      state.lastSyncAt = Date.now();
      try {
        const payload = JSON.parse(event.data);
        if (payload && Array.isArray(payload.orders)) {
          applyOrders(payload.orders, { source: 'sse' });
        }
      } catch {
        // 忽略一条解析失败的消息，下一次全量同步会修正。
      }
    });

    source.addEventListener('menu', (event) => {
      if (source !== state.eventSource) return;
      setConnection('online');
      state.lastSyncAt = Date.now();
      try {
        const payload = JSON.parse(event.data);
        if (
          payload &&
          Array.isArray(payload.categories) &&
          Array.isArray(payload.dishes)
        ) {
          applyMenu(payload, { source: 'sse' });
        }
      } catch {
        // 忽略一条解析失败的消息，下一次全量同步会修正。
      }
    });

    source.addEventListener('error', () => {
      if (source === state.eventSource) setConnection('offline');
    });
  }

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  function showBootLoading() {
    const screen = $('bootScreen');
    if (screen) {
      screen.hidden = false;
      screen.classList.remove('is-error');
      screen.setAttribute('role', 'status');
    }
    const spinner = $('bootSpinner');
    const art = $('bootArt');
    const text = $('bootText');
    const detail = $('bootDetail');
    const retry = $('bootRetry');
    if (spinner) spinner.hidden = false;
    if (art) art.hidden = true;
    if (text) text.textContent = '正在打开后厨操作台…';
    if (detail) {
      detail.hidden = true;
      detail.textContent = '';
    }
    if (retry) {
      retry.hidden = true;
      retry.disabled = false;
    }
    const ordersPanel = $('panelOrders');
    const menuPanel = $('panelMenu');
    if (ordersPanel) ordersPanel.hidden = true;
    if (menuPanel) menuPanel.hidden = true;
  }

  function showBootError(error) {
    const screen = $('bootScreen');
    if (screen) {
      screen.hidden = false;
      screen.classList.add('is-error');
      screen.setAttribute('role', 'alert');
    }
    const spinner = $('bootSpinner');
    const art = $('bootArt');
    const text = $('bootText');
    const detail = $('bootDetail');
    const retry = $('bootRetry');
    if (spinner) spinner.hidden = true;
    if (art) art.hidden = false;
    if (text) text.textContent = '后厨暂时连不上';
    if (detail) {
      detail.hidden = false;
      detail.textContent = (error && error.message) || '请确认电脑上的食堂服务已经启动，然后再试一次。';
    }
    if (retry) {
      retry.hidden = false;
      retry.disabled = false;
    }
    setConnection('failed');
  }

  function applyTabVisibility() {
    const ordersPanel = $('panelOrders');
    const menuPanel = $('panelMenu');
    if (ordersPanel) ordersPanel.hidden = state.tab !== 'orders';
    if (menuPanel) menuPanel.hidden = state.tab !== 'menu';
  }

  async function boot() {
    if (state.booting) return;
    state.booting = true;
    state.booted = false;
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }

    showBootLoading();
    setConnection('connecting');

    try {
      const [statePayload, menuPayload] = await Promise.all([
        api('/api/state'),
        api('/api/menu')
      ]);
      if (!statePayload || !Array.isArray(statePayload.orders)) {
        throw new Error('订单数据格式不正确。');
      }
      if (
        !menuPayload ||
        !Array.isArray(menuPayload.categories) ||
        !Array.isArray(menuPayload.dishes)
      ) {
        throw new Error('菜单数据格式不正确。');
      }

      state.orders = sortOrders(statePayload.orders);
      state.menu = normalizeMenuSnapshot(menuPayload);
      if (
        state.menuCategory !== MENU_CATEGORY_ALL &&
        !state.menu.categories.some((category) => category.id === state.menuCategory)
      ) {
        state.menuCategory = MENU_CATEGORY_ALL;
      }
      state.booted = true;
      state.lastSyncAt = Date.now();

      const screen = $('bootScreen');
      if (screen) screen.hidden = true;
      applyTabVisibility();
      renderOrders();
      renderMenu();
      connectSse();
    } catch (error) {
      state.booted = false;
      showBootError(error);
    } finally {
      state.booting = false;
    }
  }

  // -------------------------------------------------------------------------
  // Tabs and events
  // -------------------------------------------------------------------------

  function selectTab(tab) {
    if (tab !== 'orders' && tab !== 'menu') return;
    if (state.tab === tab) return;
    state.tab = tab;

    document.querySelectorAll('.k-tab').forEach((button) => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
    });

    if (!state.booted) return;
    applyTabVisibility();
    if (tab === 'orders') renderOrders();
    else renderMenu();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function trapFocus(event) {
    const container = state.confirmOpen
      ? document.querySelector('.k-confirm')
      : state.sheet
        ? document.querySelector('.k-sheet')
        : null;
    if (!container) return;

    const focusable = Array.from(
      container.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )
    ).filter((element) => element.getClientRects().length > 0);

    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const activeIndex = focusable.indexOf(document.activeElement);

    if (activeIndex === -1) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (event.shiftKey && activeIndex === 0) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && activeIndex === focusable.length - 1) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleKeydown(event) {
    if (event.key === 'Escape') {
      if (state.confirmOpen) {
        event.preventDefault();
        closeConfirm(false);
        return;
      }
      if (state.sheet) {
        event.preventDefault();
        closeSheet();
        return;
      }
      return;
    }

    if (event.key === 'Tab') {
      trapFocus(event);
      return;
    }

    const target = event.target instanceof Element ? event.target : null;
    if (!target || !target.classList.contains('k-tab')) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;

    const tabs = Array.from(document.querySelectorAll('.k-tab'));
    const currentIndex = tabs.indexOf(target);
    if (currentIndex === -1) return;

    let nextIndex = currentIndex;
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else nextIndex = tabs.length - 1;

    event.preventDefault();
    const nextTab = tabs[nextIndex];
    if (!nextTab) return;
    selectTab(nextTab.dataset.tab || 'orders');
    nextTab.focus();
  }

  function handleClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const tabButton = target.closest('.k-tab');
    if (tabButton) {
      selectTab(tabButton.dataset.tab || '');
      return;
    }

    if (target.id === 'confirmOverlay') {
      closeConfirm(false);
      return;
    }
    if (target.id === 'sheetOverlay') {
      closeSheet();
      return;
    }

    const actionElement = target.closest('[data-action]');
    if (!actionElement) return;
    const action = actionElement.dataset.action;
    const id = actionElement.dataset.id || '';

    switch (action) {
      case 'boot-retry':
        boot();
        break;
      case 'confirm-cancel':
        closeConfirm(false);
        break;
      case 'confirm-ok':
        closeConfirm(true);
        break;
      case 'accept-order':
        performOrderAction(id, { action: 'accept' });
        break;
      case 'start-order':
        performOrderAction(id, { action: 'start' });
        break;
      case 'finish-order':
        performOrderAction(id, { action: 'finish' });
        break;
      case 'cancel-order':
        askCancelOrder(id);
        break;
      case 'clear-history':
        askClearHistory();
        break;
      case 'refresh':
        refreshAll();
        break;
      case 'go-menu':
        selectTab('menu');
        break;
      case 'add-dish':
        openDishSheet(null);
        break;
      case 'edit-dish':
        openDishSheet(findDish(id));
        break;
      case 'delete-dish':
        askDeleteDish(id);
        break;
      case 'add-category':
        openCategorySheet(null);
        break;
      case 'edit-category':
        openCategorySheet(findCategory(id));
        break;
      case 'delete-category':
        askDeleteCategory(id);
        break;
      case 'filter-category':
        selectMenuCategory(actionElement.dataset.category || MENU_CATEGORY_ALL);
        break;
      case 'clear-filters':
        clearFilters();
        break;
      case 'dismiss-notice':
        hideMenuNotice();
        break;
      case 'close-sheet':
        closeSheet();
        break;
      case 'pick-color':
        pickColor(Number(actionElement.dataset.index));
        break;
      case 'pick-emoji':
        pickEmoji(actionElement.dataset.emoji || '');
        break;
      default:
        break;
    }
  }

  function handleInput(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.id === 'dishSearch') {
      state.search = target.value;
      renderDishList();
      updateDishSummary();
      return;
    }
    if (target.id === 'dishEmoji') {
      const preview = $('colorPreviewEmoji');
      if (preview) preview.textContent = target.value.trim() || '🍽️';
    }
  }

  function handleSubmit(event) {
    const form = event.target instanceof Element ? event.target : null;
    if (!form) return;
    if (form.id === 'dishForm') {
      event.preventDefault();
      submitDishForm();
    } else if (form.id === 'categoryForm') {
      event.preventDefault();
      submitCategoryForm();
    }
  }

  function handleFocus() {
    if (!state.booted) return;
    if (Date.now() - state.lastSyncAt < 1500) return;
    state.lastSyncAt = Date.now();
    syncAllSilently();
  }

  function handleVisibility() {
    if (document.hidden || !state.booted) return;
    if (Date.now() - state.lastSyncAt < 1500) return;
    state.lastSyncAt = Date.now();
    syncAllSilently();
  }

  function bindEvents() {
    document.addEventListener('click', handleClick);
    document.addEventListener('input', handleInput);
    document.addEventListener('submit', handleSubmit);
    document.addEventListener('keydown', handleKeydown);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
  }

  // -------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------

  function init() {
    bindEvents();
    boot();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();

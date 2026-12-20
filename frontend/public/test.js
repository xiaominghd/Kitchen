/* HelloKitchen · /test 展示页交互
 * 纯前端内存演示：不请求接口，不读写 localStorage，刷新即重置。
 */
(function () {
  'use strict';

  var DISHES = [
    {
      id: 'tomato-beef',
      name: '番茄牛腩煲',
      emoji: '🍅',
      tag: '大厨拿手',
      minutes: 40,
      desc: '牛腩炖到软烂，番茄汤汁拌饭一绝。',
      art: ['#FFE0D1', '#F3A27B']
    },
    {
      id: 'cola-wings',
      name: '可乐鸡翅',
      emoji: '🍗',
      tag: '下饭',
      minutes: 25,
      desc: '甜咸挂汁，出锅前再撒一把白芝麻。',
      art: ['#FFE8C7', '#EAA35F']
    },
    {
      id: 'garlic-broccoli',
      name: '蒜蓉西兰花',
      emoji: '🥦',
      tag: '清爽',
      minutes: 8,
      desc: '大火快炒，脆嫩刚好，蒜香很足。',
      art: ['#E3F0D5', '#9DBB84']
    },
    {
      id: 'rice',
      name: '白米饭',
      emoji: '🍚',
      tag: '主食',
      minutes: 25,
      desc: '颗颗分明，拌着汤汁能吃两碗。',
      art: ['#F9F2E3', '#E3D1B4']
    }
  ];

  var DISH_BY_ID = new Map(DISHES.map(function (dish) { return [dish.id, dish]; }));

  var STATUS = {
    pending: {
      label: '待接单',
      title: '等大厨接单',
      copy: '订单已经送到厨房。大厨接单后，这里会马上更新。',
      action: 'accept',
      actionLabel: '接单'
    },
    accepted: {
      label: '已接单',
      title: '大厨接单啦',
      copy: '正在准备食材，等不及要看大厨开火了。',
      action: 'start',
      actionLabel: '开始做饭'
    },
    cooking: {
      label: '烹饪中',
      title: '厨房里正香着',
      copy: '这一单正在做，很快就可以开饭了。',
      action: 'finish',
      actionLabel: '开饭啦'
    },
    done: {
      label: '已开饭',
      title: '开饭啦',
      copy: '订单已经做好，趁热吃。',
      action: null,
      actionLabel: null
    }
  };

  var STEP_KEYS = ['pick', 'pending', 'accepted', 'cooking', 'done'];

  var HINTS = {
    pick: '点击菜品旁的 + 加点想吃的，然后点底部的「发送给大厨」。',
    pending: '小票已经出现在右边的接单页了，去点「接单」。',
    accepted: '大厨已经接单，在接单页点「开始做饭」。',
    cooking: '最后一步：在接单页点「开饭啦」，看看点餐页的反应。',
    done: '完成！点「重新演示」可以再来一遍。'
  };

  var CONFETTI = [
    { x: '8%', c: '#E7633C', r: '14deg', t: '2.6s', delay: '-0.2s' },
    { x: '17%', c: '#F1CA91', r: '-22deg', t: '3.1s', delay: '-1.4s' },
    { x: '27%', c: '#87A987', r: '35deg', t: '2.4s', delay: '-0.7s' },
    { x: '36%', c: '#E7633C', r: '10deg', t: '2.9s', delay: '-2.1s' },
    { x: '46%', c: '#F1CA91', r: '-16deg', t: '2.2s', delay: '-0.5s' },
    { x: '56%', c: '#D8945E', r: '28deg', t: '3s', delay: '-1.8s' },
    { x: '66%', c: '#87A987', r: '-9deg', t: '2.7s', delay: '-1s' },
    { x: '77%', c: '#E7633C', r: '21deg', t: '3.2s', delay: '-2.5s' },
    { x: '86%', c: '#F1CA91', r: '-28deg', t: '2.5s', delay: '-0.3s' },
    { x: '93%', c: '#D8945E', r: '17deg', t: '2.9s', delay: '-1.6s' }
  ];

  var LOGO = ''
    + '<svg viewBox="0 0 48 48" aria-hidden="true">'
    + '<rect width="48" height="48" rx="14" fill="#E7633C"/>'
    + '<path d="M17.5 14c-2-2 2-3 0-5M24 15c-2-2 2-3 0-5M30.5 14c-2-2 2-3 0-5" fill="none" stroke="#FFF6E8" stroke-width="2" stroke-linecap="round" opacity=".9"/>'
    + '<path d="M10.5 23h27c-.5 7-5.5 12.5-13.5 12.5S11 30 10.5 23Z" fill="#FFF6E8"/>'
    + '<path d="M21.4 28.7c-2.2-1.4-3.5-2.6-3.5-4a1.85 1.85 0 0 1 3.5-.75 1.85 1.85 0 0 1 3.5.75c0 1.4-1.3 2.6-3.5 4Z" fill="#E7633C"/>'
    + '</svg>';

  var state = {
    cart: new Map(),
    order: null,
    nextNumber: 1001
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function cartCount() {
    var count = 0;
    state.cart.forEach(function (qty) {
      count += qty;
    });
    return count;
  }

  function cartItems() {
    var items = [];
    state.cart.forEach(function (qty, id) {
      var dish = DISH_BY_ID.get(id);
      if (!dish) return;
      items.push({
        id: id,
        name: dish.name,
        emoji: dish.emoji,
        qty: qty
      });
    });
    return items;
  }

  function totalOrderQty(order) {
    return order.items.reduce(function (sum, item) { return sum + item.qty; }, 0);
  }

  function orderHeaderMarkup() {
    return ''
      + '<header class="d-header">'
      + '  <div class="d-brand">'
      + '    <span class="d-brand-mark">' + LOGO + '</span>'
      + '    <span class="d-brand-copy"><strong>HelloKitchen</strong><small>点餐页</small></span>'
      + '  </div>'
      + '  <span class="d-live"><i></i>实时同步</span>'
      + '</header>';
  }

  function kitchenHeaderMarkup() {
    return ''
      + '<header class="dk-header">'
      + '  <div class="dk-brand">'
      + '    <span class="dk-brand-mark">' + LOGO + '</span>'
      + '    <span class="dk-brand-copy"><strong>HelloKitchen</strong><small>接单页</small></span>'
      + '  </div>'
      + '  <span class="dk-live"><i></i>实时同步</span>'
      + '</header>';
  }

  function dishMarkup(dish) {
    var qty = state.cart.get(dish.id) || 0;
    var control = qty > 0
      ? '<div class="d-stepper" role="group" aria-label="' + dish.name + '数量">'
        + '<button class="d-step-btn" type="button" data-demo-action="dec" data-id="' + dish.id + '" aria-label="减少' + dish.name + '">−</button>'
        + '<span class="d-step-qty" aria-live="polite">' + qty + '</span>'
        + '<button class="d-step-btn" type="button" data-demo-action="add" data-id="' + dish.id + '" aria-label="增加' + dish.name + '">+</button>'
        + '</div>'
      : '<button class="d-add" type="button" data-demo-action="add" data-id="' + dish.id + '" aria-label="加入' + dish.name + '">+</button>';

    return ''
      + '<article class="d-dish">'
      + '  <span class="d-art" style="--a:' + dish.art[0] + ';--b:' + dish.art[1] + '" aria-hidden="true">'
      + '    <span class="d-art-emoji">' + dish.emoji + '</span>'
      + '  </span>'
      + '  <div class="d-info">'
      + '    <div class="d-name-row"><strong>' + dish.name + '</strong><span class="d-tag">' + dish.tag + '</span></div>'
      + '    <p class="d-desc">' + dish.desc + '</p>'
      + '    <span class="d-min">约 ' + dish.minutes + ' 分钟</span>'
      + '  </div>'
      + '  ' + control
      + '</article>';
  }

  function orderMenuMarkup() {
    var count = cartCount();
    var title = count > 0 ? '已选 ' + count + ' 份' : '先挑几道想吃的';
    var sub = count > 0 ? '选好后发给大厨' : '点 + 号加入';
    return ''
      + '<div class="d-app">'
      + orderHeaderMarkup()
      + '<div class="d-scroll">'
      + '  <section class="d-greeting">'
      + '    <span class="d-greeting-eyebrow">TODAY\'S TABLE</span>'
      + '    <h2>今晚，<br>想吃点什么？</h2>'
      + '    <p>点好菜，剩下的交给大厨。</p>'
      + '  </section>'
      + '  <div class="d-menu-head"><h3>今日菜单</h3><span>' + DISHES.length + ' 道家常菜</span></div>'
      + '  <div class="d-dish-list">' + DISHES.map(dishMarkup).join('') + '</div>'
      + '</div>'
      + '<div class="d-cart">'
      + '  <div class="d-cart-copy"><strong class="d-cart-title">' + title + '</strong><span class="d-cart-sub">' + sub + '</span></div>'
      + '  <button class="d-send" type="button" data-demo-action="submit"' + (count === 0 ? ' disabled' : '') + '>发送给大厨</button>'
      + '</div>'
      + '</div>';
  }

  function progressMarkup(currentIndex) {
    var labels = ['已下单', '已接单', '烹饪中', '开饭'];
    return labels.map(function (label, index) {
      return ''
        + '<div class="d-pstep' + (index < currentIndex ? ' is-done' : '') + (index === currentIndex ? ' is-current' : '') + '">'
        + '  <i class="d-pdot"></i>'
        + '  <span>' + label + '</span>'
        + '</div>';
    }).join('');
  }

  function orderStatusMarkup(order) {
    var meta = STATUS[order.status];
    var currentIndex = { pending: 0, accepted: 1, cooking: 2 }[order.status];
    if (currentIndex === undefined) currentIndex = 0;

    var items = order.items.map(function (item) {
      return ''
        + '<div class="d-active-item">'
        + '  <span class="d-item-emoji" aria-hidden="true">' + item.emoji + '</span>'
        + '  <span class="d-item-name">' + item.name + '</span>'
        + '  <span class="d-item-qty">× ' + item.qty + '</span>'
        + '</div>';
    }).join('');

    return ''
      + '<div class="d-app">'
      + orderHeaderMarkup()
      + '<div class="d-scroll d-scroll--active">'
      + '  <section class="d-active is-' + order.status + '">'
      + '    <div class="d-active-top">'
      + '      <span class="d-active-label">正在进行</span>'
      + '      <span class="d-active-number">#' + order.number + '</span>'
      + '    </div>'
      + '    <h2>' + meta.title + '</h2>'
      + '    <p>' + meta.copy + '</p>'
      + '    <div class="d-progress" aria-label="订单进度">' + progressMarkup(currentIndex) + '</div>'
      + '    <div class="d-active-items">' + items + '</div>'
      + '    <div class="d-active-note"><strong>她的话</strong>' + order.note + '</div>'
      + '    <div class="d-active-meta"><span>' + totalOrderQty(order) + ' 份</span><span>' + order.serveAfterMinutes + ' 分钟后开饭</span></div>'
      + '  </section>'
      + '</div>'
      + '</div>';
  }

  function orderDoneMarkup(order) {
    var confetti = CONFETTI.map(function (piece) {
      return '<i style="--x:' + piece.x + ';--c:' + piece.c + ';--r:' + piece.r + ';--t:' + piece.t + ';--delay:' + piece.delay + '"></i>';
    }).join('');

    var items = order.items.map(function (item) {
      return '<span class="d-celebrate-chip">' + item.emoji + ' ' + item.name + ' × ' + item.qty + '</span>';
    }).join('');

    return ''
      + '<div class="d-app">'
      + orderHeaderMarkup()
      + '<div class="d-scroll d-scroll--done">'
      + '  <section class="d-celebrate">'
      + '    <div class="d-confetti" aria-hidden="true">' + confetti + '</div>'
      + '    <span class="d-celebrate-emoji" aria-hidden="true">🍽️</span>'
      + '    <span class="d-celebrate-overline">DINNER IS READY</span>'
      + '    <h2>开饭啦！</h2>'
      + '    <p>订单 #' + order.number + ' 已经做好，<br>趁热吃，辛苦啦。</p>'
      + '    <div class="d-celebrate-items">' + items + '</div>'
      + '    <button class="d-again" type="button" data-demo-action="reset">再演示一次</button>'
      + '  </section>'
      + '</div>'
      + '</div>';
  }

  function statsMarkup() {
    var status = state.order ? state.order.status : null;
    var pending = status === 'pending' ? 1 : 0;
    var busy = status === 'accepted' || status === 'cooking' ? 1 : 0;
    var done = status === 'done' ? 1 : 0;
    return ''
      + '<div class="dk-stats">'
      + '  <div class="dk-stat' + (pending ? ' is-hot' : '') + '"><strong>' + pending + '</strong><span>待接单</span></div>'
      + '  <div class="dk-stat"><strong>' + busy + '</strong><span>正在做</span></div>'
      + '  <div class="dk-stat"><strong>' + done + '</strong><span>今日开饭</span></div>'
      + '</div>';
  }

  function kitchenEmptyMarkup() {
    return ''
      + '<div class="dk-app">'
      + kitchenHeaderMarkup()
      + statsMarkup()
      + '<div class="dk-body">'
      + '  <div class="dk-empty">'
      + '    <div class="dk-pan" aria-hidden="true">🍳</div>'
      + '    <h3>厨房暂时待命</h3>'
      + '    <p>她在点餐页点好后，<br>这里就会出现小票。</p>'
      + '  </div>'
      + '</div>'
      + '</div>';
  }

  function kitchenTicketMarkup(order) {
    var meta = STATUS[order.status];
    var items = order.items.map(function (item) {
      return ''
        + '<li class="dk-item">'
        + '  <span class="dk-item-emoji" aria-hidden="true">' + item.emoji + '</span>'
        + '  <span class="dk-item-name">' + item.name + '</span>'
        + '  <span class="dk-item-qty">× ' + item.qty + '</span>'
        + '</li>';
    }).join('');

    return ''
      + '<div class="dk-app">'
      + kitchenHeaderMarkup()
      + statsMarkup()
      + '<div class="dk-body">'
      + '  <article class="dk-ticket">'
      + '    <div class="dk-ticket-head">'
      + '      <div><span class="dk-order-label">ORDER</span><strong class="dk-order-number">#' + order.number + '</strong></div>'
      + '      <span class="dk-status is-' + order.status + '">' + meta.label + '</span>'
      + '    </div>'
      + '    <div class="dk-sub"><span>' + totalOrderQty(order) + ' 份</span><span>' + order.serveAfterMinutes + ' 分钟后开饭</span></div>'
      + '    <div class="dk-rule"></div>'
      + '    <ul class="dk-items">' + items + '</ul>'
      + '    <div class="dk-note"><span>她的话</span>' + order.note + '</div>'
      + '    <button class="dk-action" type="button" data-demo-action="' + meta.action + '">' + meta.actionLabel + '</button>'
      + '  </article>'
      + '</div>'
      + '</div>';
  }

  function kitchenDoneMarkup() {
    return ''
      + '<div class="dk-app">'
      + kitchenHeaderMarkup()
      + statsMarkup()
      + '<div class="dk-body">'
      + '  <div class="dk-done">'
      + '    <div class="dk-done-check" aria-hidden="true">✓</div>'
      + '    <h3>这一单开饭啦</h3>'
      + '    <p>辛苦啦，点餐页那边正在庆祝。</p>'
      + '    <button class="dk-again" type="button" data-demo-action="reset">再演示一遍</button>'
      + '  </div>'
      + '</div>'
      + '</div>';
  }

  function renderOrderApp() {
    var root = byId('demoOrderApp');
    if (!root) return;
    var oldScroll = root.querySelector('.d-scroll');
    var oldScrollTop = oldScroll ? oldScroll.scrollTop : 0;

    if (!state.order) {
      root.innerHTML = orderMenuMarkup();
      var nextScroll = root.querySelector('.d-scroll');
      if (nextScroll) nextScroll.scrollTop = oldScrollTop;
      return;
    }

    root.innerHTML = state.order.status === 'done'
      ? orderDoneMarkup(state.order)
      : orderStatusMarkup(state.order);
  }

  function renderKitchenApp() {
    var root = byId('demoKitchenApp');
    if (!root) return;
    if (!state.order) {
      root.innerHTML = kitchenEmptyMarkup();
      return;
    }
    root.innerHTML = state.order.status === 'done'
      ? kitchenDoneMarkup()
      : kitchenTicketMarkup(state.order);
  }

  function renderAll() {
    renderOrderApp();
    renderKitchenApp();
  }

  function updateGuidance() {
    var key = state.order ? state.order.status : 'pick';
    var activeIndex = STEP_KEYS.indexOf(key);
    if (activeIndex < 0) activeIndex = 0;

    var steps = document.querySelectorAll('#demoSteps li');
    steps.forEach(function (step, index) {
      step.classList.toggle('is-done', index < activeIndex);
      step.classList.toggle('is-active', index === activeIndex);
    });

    var hint = byId('demoHint');
    if (hint) hint.textContent = HINTS[key];
  }

  function scrollOnMobile(id) {
    if (!window.matchMedia('(max-width: 860px)').matches) return;
    var target = byId(id);
    if (!target) return;
    var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.setTimeout(function () {
      target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    }, 140);
  }

  function submitOrder() {
    if (state.order || cartCount() === 0) return;

    state.order = {
      number: state.nextNumber,
      status: 'pending',
      items: cartItems(),
      note: '少辣，多放一点汤汁。',
      serveAfterMinutes: 30
    };
    state.nextNumber += 1;
    state.cart.clear();

    renderAll();
    updateGuidance();
    scrollOnMobile('demoKitchenCol');
  }

  function resetDemo() {
    state.cart.clear();
    state.order = null;
    state.nextNumber = 1001;
    renderAll();
    updateGuidance();
  }

  document.addEventListener('click', function (event) {
    var trigger = event.target.closest('[data-demo-action]');
    if (!trigger) return;

    var action = trigger.dataset.demoAction;

    if (action === 'add' || action === 'dec') {
      if (state.order) return;
      var dishId = trigger.dataset.id;
      if (!DISH_BY_ID.has(dishId)) return;

      var nextQty = (state.cart.get(dishId) || 0) + (action === 'add' ? 1 : -1);
      if (nextQty <= 0) state.cart.delete(dishId);
      else state.cart.set(dishId, Math.min(nextQty, 9));

      renderOrderApp();
      return;
    }

    if (action === 'submit') {
      submitOrder();
      return;
    }

    if (action === 'accept') {
      if (state.order && state.order.status === 'pending') {
        state.order.status = 'accepted';
        renderAll();
        updateGuidance();
      }
      return;
    }

    if (action === 'start') {
      if (state.order && state.order.status === 'accepted') {
        state.order.status = 'cooking';
        renderAll();
        updateGuidance();
      }
      return;
    }

    if (action === 'finish') {
      if (state.order && state.order.status === 'cooking') {
        state.order.status = 'done';
        renderAll();
        updateGuidance();
        scrollOnMobile('demoOrderCol');
      }
      return;
    }

    if (action === 'reset') {
      resetDemo();
    }
  });

  renderAll();
  updateGuidance();
})();

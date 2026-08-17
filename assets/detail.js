/* 详情栏：点击带 data-detail 的条目，在右侧展示深入讲解（代码 / 流程图） */
(function () {
  var page = document.body.dataset.page || 'index';
  var all = window.DSH_DETAILS || {};
  var details = all[page] || {};

  var main = document.querySelector('main');
  if (!main) return;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  var pane = el('div', '', null); pane.id = 'detail-pane';
  pane.setAttribute('role', 'complementary');
  pane.setAttribute('aria-label', '详情');

  var head = el('div', 'dp-head');
  var title = el('div', 'dp-title', '详情');
  var closeBtn = el('button', 'dp-close', '✕');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '关闭详情');
  head.appendChild(title); head.appendChild(closeBtn);

  var body = el('div', 'dp-body');
  pane.appendChild(head); pane.appendChild(body);
  main.appendChild(pane);

  var overlay = el('div', '', null); overlay.id = 'detail-overlay';
  document.body.appendChild(overlay);

  var activeEl = null;
  var WIDE = function () { return matchMedia('(min-width: 1200px)').matches; };

  function placeholder() {
    title.textContent = '详情';
    body.innerHTML = '<div class="dp-empty">点击左侧带 › 标记的条目（分层、术语、事件行），<br>这里会显示对应的深入讲解、源码与流程图。</div>';
  }

  function renderDiagrams() {
    if (!window.mermaid) return;
    var nodes = body.querySelectorAll('pre.mermaid, .mermaid:not([data-processed])');
    if (!nodes.length) return;
    try {
      window.mermaid.run({ nodes: Array.prototype.slice.call(nodes) }).catch(function () {});
    } catch (e) { /* 渲染失败不影响文字内容 */ }
  }

  function open(key, sourceEl) {
    var d = details[key];
    if (!d) return;
    if (activeEl) activeEl.classList.remove('detail-active');
    activeEl = sourceEl;
    if (activeEl) activeEl.classList.add('detail-active');
    title.textContent = d.title || key;
    body.innerHTML = d.html;
    body.scrollTop = 0;
    pane.classList.add('open');
    if (!WIDE()) overlay.classList.add('show');
    renderDiagrams();
  }

  function close() {
    pane.classList.remove('open');
    overlay.classList.remove('show');
    if (activeEl) { activeEl.classList.remove('detail-active'); activeEl = null; }
  }

  document.addEventListener('click', function (ev) {
    var t = ev.target.closest ? ev.target.closest('[data-detail]') : null;
    if (!t) return;
    // 条目内部的链接仍然跳转，不拦截
    if (ev.target.closest('a')) return;
    ev.preventDefault();
    open(t.getAttribute('data-detail'), t);
  });

  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', close);
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') close();
  });
  matchMedia('(min-width: 1200px)').addEventListener('change', function () {
    overlay.classList.remove('show');
    if (!WIDE() && activeEl) overlay.classList.add('show');
  });

  placeholder();
})();

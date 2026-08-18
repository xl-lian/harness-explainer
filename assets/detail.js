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
  var WIDE = function () { return matchMedia('(min-width: 1080px)').matches; };

  function placeholder() {
    title.textContent = '详情';
    body.innerHTML = '<div class="dp-empty">点击左侧带 › 标记的条目（分层、术语、事件行），<br>这里会显示对应的深入讲解、源码与流程图。</div>';
  }

  // 详情 html 里大量图被写成一行，用 &lt;br/&gt; 当换行。
  // innerHTML 之后变成字面量 "<br/>"，mermaid 不认它当语句分隔符，必须先还原成真正的换行。
  function mermaidSource(node) {
    // 不用 innerText：它会按 CSS white-space 折叠 pre 里的真换行。
    var src = '';
    (function walk(n) {
      if (n.nodeType === 3) src += n.nodeValue;
      else if (n.nodeName === 'BR') src += '\n';
      else if (n.childNodes) for (var i = 0; i < n.childNodes.length; i++) walk(n.childNodes[i]);
    })(node);
    src = src.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    var out = '';
    var inQuote = false;
    for (var i = 0; i < src.length; ) {
      var ch = src.charAt(i);
      if (ch === '"' || ch === "'") { inQuote = !inQuote; out += ch; i++; continue; }
      if (!inQuote && src.slice(i, i + 5).toLowerCase() === '<br/>') { out += '\n'; i += 5; continue; }
      if (!inQuote && src.slice(i, i + 4).toLowerCase() === '<br>') { out += '\n'; i += 4; continue; }
      out += ch; i++;
    }
    return out.replace(/\n[ \t]+\n/g, '\n').trim();
  }

  var mermaidSeq = 0;
  function renderDiagrams() {
    if (!window.mermaid) return;
    var nodes = body.querySelectorAll('pre.mermaid, .mermaid:not([data-processed])');
    Array.prototype.forEach.call(nodes, function (node) {
      var src = mermaidSource(node);
      if (!src) return;
      var id = 'dp-mmd-' + (++mermaidSeq);
      var fail = function (err) {
        var pre = document.createElement('pre');
        pre.className = 'mermaid-error';
        pre.textContent = '图表未能渲染' + (err && err.message ? '：' + err.message : '');
        node.replaceWith(pre);
      };
      var ok = function (svg) {
        var wrap = document.createElement('div');
        wrap.className = 'mermaid mermaid-rendered';
        wrap.innerHTML = svg;
        node.replaceWith(wrap);
      };
      try {
        var ret = window.mermaid.render(id, src);
        if (ret && typeof ret.then === 'function') {
          ret.then(function (out) { ok(out.svg || out); }).catch(fail);
        } else if (ret && ret.svg) {
          ok(ret.svg);
        } else if (typeof ret === 'string') {
          ok(ret);
        }
      } catch (err) {
        // 旧版 mermaid.render(id, src, cb)
        try {
          window.mermaid.render(id, src, function (svg) { ok(svg); });
        } catch (err2) { fail(err2 || err); }
      }
    });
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
  matchMedia('(min-width: 1080px)').addEventListener('change', function () {
    overlay.classList.remove('show');
    if (!WIDE() && activeEl) overlay.classList.add('show');
  });

  placeholder();
})();

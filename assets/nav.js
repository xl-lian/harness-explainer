/* 共享侧边栏导航：按 data-page 高亮当前页，data-base 修正相对路径 */
(function () {
  var NAV = [
    { group: null, items: [
      { id: 'index', label: '首页 · 总体架构', href: 'index.html' },
    ]},
    { group: '核心脊柱', items: [
      { id: 'session',       label: '① 会话日志 session',        href: 'modules/session.html' },
      { id: 'system-prompt', label: '② 系统提示词 system-prompt', href: 'modules/system-prompt.html' },
      { id: 'llm',           label: '③ LLM 适配 llm',            href: 'modules/llm.html' },
      { id: 'tools',         label: '④ 工具 tools',              href: 'modules/tools.html' },
      { id: 'agent',         label: '⑤ Agent 接口与作用域',      href: 'modules/agent.html' },
      { id: 'agent-loop',    label: '⑥ 主循环 agent-loop',       href: 'modules/agent-loop.html' },
    ]},
    { group: '记忆链（session 的延伸）', items: [
      { id: 'persistence',   label: '⑦ 持久化 persistence',      href: 'modules/persistence.html' },
      { id: 'compaction',    label: '⑧ 压缩 compaction',          href: 'modules/compaction.html' },
      { id: 'session-query', label: '⑨ 检索 session-query',       href: 'modules/session-query.html' },
    ]},
  ];

  var page = document.body.dataset.page || 'index';
  var base = document.body.dataset.base || '';

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text !== undefined) n.textContent = text;
    return n;
  }

  var sidebar = document.getElementById('sidebar');
  if (!sidebar) return;

  var brand = el('div', { class: 'brand' });
  brand.appendChild(el('span', { class: 'mark' }, 'DS'));
  var bt = el('div', {});
  bt.appendChild(el('div', { class: 'name' }, 'Harness 讲解'));
  bt.appendChild(el('div', { class: 'sub' }, 'DeepSeek Harness · 逐模块详解'));
  brand.appendChild(bt);
  sidebar.appendChild(brand);

  NAV.forEach(function (group) {
    if (group.group) {
      sidebar.appendChild(el('div', { class: 'group-label' }, group.group));
    }
    group.items.forEach(function (item) {
      var a = el('a', { href: base + item.href }, item.label);
      if (item.id === page) a.classList.add('active');
      sidebar.appendChild(a);
    });
  });

  var note = el('div', { class: 'note' });
  note.textContent = '本讲解站独立于仓库 docs/，面向「看懂」而非 API 参考。图用 Mermaid 渲染，离线可用。';
  sidebar.appendChild(note);

  // 夜间模式切换：写入 localStorage 后刷新，让 mermaid 用对应主题重渲染
  var toggle = el('button', { id: 'theme-toggle', type: 'button' });
  function syncLabel() {
    var dark = document.documentElement.dataset.theme === 'dark';
    toggle.textContent = dark ? '☀️ 切换到日间模式' : '🌙 切换到夜间模式';
  }
  toggle.addEventListener('click', function () {
    var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', next);
    document.documentElement.dataset.theme = next;
    location.reload();
  });
  syncLabel();
  sidebar.appendChild(toggle);
})();

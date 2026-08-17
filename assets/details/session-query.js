window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['session-query'] = {
  "layer-0": {
    title: "它是「查历史」的词汇",
    html: `<p>存住（session + persistence）之后要能查，但「查」这件事被拆成了两个层次：<b>词汇</b>（查什么、怎么描述查询）与<b>实现</b>（谁真正做全文索引）。session-query 这一层只定义词汇，provider 无关——列会话、过滤事件、全文搜索、血统追踪、有界读取，都是一组类型和纯函数，不假设后端是 jsonl 还是 sqlite。</p><p>这样做的动机和「能力三件套」一脉相承：查询的<b>定义</b>固定，<b>实现</b>可换。SQLite provider 只负责「全文索引」这一件它真正擅长的事，其余过滤、surface 分类、lineage 追踪都留在定义层。</p><p class="src">出处：packages/session-query/session-query/src/types.ts</p>`
  },
  "layer-1": {
    title: "live-preferred 语料",
    html: `<p>同一个会话 id 可能同时存在于两处：<b>活内存</b>（<code>ctx.sessions</code>，正在跑）和<b>持久化后端</b>（已落盘）。查询时以哪个为准？答案是<b>活内存优先</b>——只要 id 在活内存里，就绝不查持久化。</p><p>这保证了一个关键性质：持久化后端临时挂掉，<b>不会让当前正在进行的会话读不出来</b>。下面是 <code>SessionCorpus.load()</code> 的核心判断：先看活内存，命中了直接返回快照，永不 fallback 到后端。</p><pre><code>async load(sessionId: SessionId, signal?: AbortSignal): Promise&lt;LogicalSession&gt; {
  signal?.throwIfAborted()
  const live = this._ctx.sessions.get(sessionId)
  if (live !== undefined) {
    const snapshot = snapshotLive(live)
    signal?.throwIfAborted()
    return snapshot
  }
  const persistence = this._persistence
  if (persistence === undefined) throw notFound(sessionId)
  // … 只有活内存没有，才去查持久化后端
}</code></pre><p class="src">出处：packages/session-query/session-query/src/corpus.ts</p>`
  },
  "layer-2": {
    title: "每个事件有 surface 分类",
    html: `<p>检索不是对着原始日志一条条翻，而是先给每个事件贴一个 <b>surface</b> 标签，分成三类：<code>current</code>（当前模型上下文）、<code>shadowed</code>（被 replace 遮蔽，比如 compaction 之后的旧节点）、<code>log-only</code>（纯日志：turn/step、chunk、request/header 等结构事件）。</p><p>分类用的正是派生历史那同一个 <code>foldSurface()</code>——也就是说，「模型现在看到什么」和「查询时这条事件属于哪一类」是<b>同一套折叠逻辑</b>，不会出现两个口径打架。shadowed 节点虽然不进派生历史，检索仍能命中，这正是「查历史」比「喂模型」更宽的地方。</p><pre class="mermaid">flowchart TD
  LOG["完整日志"] --> CUR["current：当前模型上下文"]
  LOG --> SHA["shadowed：被 replace 遮蔽"]
  LOG --> LON["log-only：纯日志（结构事件/chunk）"]
  CUR --> HIST["派生历史用 current"]
  SHA -.->|"不进派生历史，但可被检索"| Q["检索命中"]
  LON -.->|"部分贡献语义文本"| Q</pre><p class="src">出处：packages/session-query/session-query/src/types.ts（SessionEventSurface）</p>`
  },
  "layer-3": {
    title: "过滤器 AND / OR",
    html: `<p>过滤的语义很统一：<b>过滤器数组之间是 AND</b>（每个子句都要满足），<b>一个 list 子句内部的 values 是 OR</b>（命中任一即可）。区间都是闭区间，<code>from</code>/<code>to</code> 均包含端点，<code>from > to</code> 直接报校验错误。</p><p>这套语义在类型层面写死：<code>SessionResultFilter</code> 是一个判别联合，<code>id</code>/<code>cwd</code>/<code>parent</code>/<code>availability</code> 是 <code>values</code> 数组（OR），<code>created-at</code> 是闭区间。下面是区间的匹配实现，注意两端都是 <code>&lt;=</code>/<code>&gt;=</code>：</p><pre><code>function matchesRange(value: number, range: SessionResultRange): boolean {
  return (range.from === undefined || value &gt;= range.from)
    &amp;&amp; (range.to === undefined || value &lt;= range.to)
}</code></pre><p class="src">出处：packages/session-query/session-query/src/filters.ts</p>`
  },
  "layer-4": {
    title: "全文搜索 + 游标分页",
    html: `<p>全文搜索有两条铁律：第一，<b>query 永远当「数据」解释</b>，绝不当作可执行的 FTS 语法——用户输入 <code>foo OR bar</code> 搜的就是字面 "foo OR bar"，不会变成布尔查询（防注入）。第二，分页用一个 <b>opaque 游标</b>，绑定到「规范化查询 + 元数据过滤器 + limit」这个整体，而不是「第几页」。</p><p>游标是 provider 私有的不透明字符串，通过 <code>Branded</code> 类型打上身份，调用方看不到也改不了内部编码：</p><pre><code>/** Provider-owned opaque continuation token returned by session search. */
export type SessionSearchCursor = Branded&lt;'SessionSearchCursor'&gt;

export function SessionSearchCursor(value: string): SessionSearchCursor {
  return value as SessionSearchCursor
}</code></pre><pre class="mermaid">flowchart LR
  REQ["请求：query + filters + limit"] --> NORM["规范化请求"]
  NORM --> IDX["SQLite provider 全文索引"]
  IDX --> PAGE["结果页 + nextCursor"]
  PAGE -->|"nextCursor 原样带回"| NORM</pre><p class="src">出处：packages/session-query/session-query/src/cursor.ts</p>`
  },
  "term-SessionEventSurface": {
    title: "SessionEventSurface",
    html: `<p>事件的 surface 三分类，是检索时区分「这条事件处于什么状态」的唯一依据。它只有三个取值，闭合到类型层：</p><pre><code>/** Whether an event is current model context, replaced context, or raw-log-only. */
export type SessionEventSurface = 'current' | 'shadowed' | 'log-only'</code></pre><p><code>current</code> 是未被遮蔽、能进派生历史的 surface 节点；<code>shadowed</code> 是被 <code>replace</code> 遮蔽的旧节点（compaction 之后常见），仍可被检索；<code>log-only</code> 是 turn/step、chunk、request/header 这类纯结构事件。分类本身由 <code>foldSurface()</code> 计算，与派生历史共用同一逻辑。</p><p class="src">出处：packages/session-query/session-query/src/types.ts</p>`
  },
  "term-SessionRecord": {
    title: "SessionRecord",
    html: `<p>一个<b>逻辑会话</b>的轻量身份 + 源可用性，是「列举会话」这一操作的返回单元。它不携带事件，只带三个字段：</p><pre><code>export interface SessionRecord {
  /** Cloned session header selected from the live-preferred corpus. */
  header: SessionHeader
  /** Whether the id currently exists in ctx.sessions. */
  live: boolean
  /** Whether the active persistence backend currently materializes the id. */
  persisted: boolean
}</code></pre><p>注意 <code>live</code> 和 <code>persisted</code> 是两个独立的布尔——一个会话可以同时 live 且 persisted（正在跑且已落盘）。<code>listSessions()</code> 先把持久化后端的所有 header 铺进 Map（<code>live: false</code>），再用活内存里的会话覆盖成 <code>live: true</code>，同时保留 <code>persisted</code> 标记。</p><p class="src">出处：packages/session-query/session-query/src/types.ts</p>`
  },
  "term-SessionSearchCursor": {
    title: "SessionSearchCursor",
    html: `<p>全文搜索分页的<b>不透明续页令牌</b>，由 provider 生成并拥有。它不是一个「页码」或「偏移量」，而是 provider 私有的编码，绑定到发出它的那次规范化请求。</p><p>因为是 branded 类型，普通 <code>string</code> 不能混进来，调用方只能「原样带回」，不能构造或篡改。末页不返回 <code>nextCursor</code>，这本身就是「没有更多了」的信号——所以调用方的分页循环只看游标是否存在，不需要额外查总数。</p><pre><code>export interface SessionSearchPage&lt;T&gt; {
  items: readonly T[]
  /** Opaque continuation cursor, absent on the final page. */
  nextCursor?: SessionSearchCursor
}</code></pre><p class="src">出处：packages/session-query/session-query/src/cursor.ts</p>`
  },
  "term-语义文本": {
    title: "语义文本",
    html: `<p>「可搜索文本」不是把事件的 JSON 原样 dump 进去，而是按事件类型<b>逐字段提取</b>的第一方语义文本。核心函数 <code>extractSessionEventText()</code> 用一个 switch 精确决定哪些事件贡献文本：</p><pre><code>switch (event.type) {
  case 'user/message':
    return contentText(event.data.content)
  case 'assistant/message':
    return contentText(event.data.message.content)
  case 'tool/call':
    return joinText([event.data.name, event.data.arguments])
  case 'tool/result':
    return joinText([contentText(event.data.message.content), event.data.error?.name ?? '', …])
  case 'todo/write':
    return joinText(event.data.todos.flatMap(todo =&gt; [todo.status, todo.content]))
  case 'turn/start': case 'step/start': case 'step/end':
  case 'assistant/chunk': case 'request/header':
    return ''
}</code></pre><p>结构事件和流 chunk 明确返回空串——它们不贡献可搜索文本。未知的（merge-extensible）事件默认也是空，直到它的 owner 定义语义。这保证了「搜到什么」和「谁贡献了文本」是一一对应的、可预测的。</p><p class="src">出处：packages/session-query/session-query/src/extraction.ts</p>`
  },
  "term-错误码": {
    title: "错误码",
    html: `<p>session-query 的失败用一个<b>闭合的</b> 17 个码分类，全部以 <code>SESSION_QUERY_*</code> 为前缀。因为闭合，调用方可以穷举处理，不会遇到未知码。</p><pre><code>export type SessionQueryErrorCode =
  | 'SESSION_QUERY_ABORTED'
  | 'SESSION_QUERY_CORRUPT_SESSION'
  | 'SESSION_QUERY_EVENT_NOT_FOUND'
  | 'SESSION_QUERY_INDEX_FAILED'
  | 'SESSION_QUERY_INVALID_CONFIG'
  | 'SESSION_QUERY_INVALID_CURSOR'
  | 'SESSION_QUERY_INVALID_FILTER'
  | 'SESSION_QUERY_INVALID_LIMIT'
  | 'SESSION_QUERY_INVALID_QUERY'
  | 'SESSION_QUERY_INVALID_LINEAGE'
  | 'SESSION_QUERY_INVALID_SURFACE'
  | 'SESSION_QUERY_INVALID_WINDOW'
  | 'SESSION_QUERY_PERSISTENCE_FAILED'
  | 'SESSION_QUERY_SEARCH_DISABLED'
  | 'SESSION_QUERY_SESSION_NOT_FOUND'
  | 'SESSION_QUERY_STALE_CURSOR'
  | 'SESSION_QUERY_SOURCE_CONFLICT'</code></pre><p>大致分几类：<b>请求校验</b>（INVALID_FILTER / INVALID_LIMIT / INVALID_QUERY / INVALID_WINDOW…）、<b>缺失目标</b>（SESSION_NOT_FOUND / EVENT_NOT_FOUND）、<b>数据损坏</b>（CORRUPT_SESSION / INVALID_SURFACE）、<b>可选后端失败</b>（PERSISTENCE_FAILED / SEARCH_DISABLED）、<b>跨源冲突</b>（SOURCE_CONFLICT，活内存与持久化的 header 对不上）。</p><p class="src">出处：packages/session-query/session-query/src/config.ts</p>`
  },
  "row-id / cwd / parent（list，OR）": {
    title: "id / cwd / parent（list，OR）",
    html: `<p>这三个会话过滤器都是 <b>list 子句</b>——每个子句内部 values 是 OR 关系，传多个值就是「命中任一即可」。语义是精确匹配：</p><pre><code>case 'id':
  return record =&gt; filter.values.includes(record.header.id)
case 'cwd':
  return record =&gt; filter.values.includes(record.header.cwd ?? null)
case 'parent':
  return record =&gt; filter.values.includes(record.header.parentSession ?? null)</code></pre><p>值得注意：<code>cwd</code> 和 <code>parent</code> 的值可以是 <code>null</code>（<code>cwd</code> 表示「未设工作目录」，<code>parent</code> 表示「根会话，无父」）。所以想查「所有根会话」，就传 <code>parent: [null]</code>——这是 OR 语义允许 <code>null</code> 值的直接体现。事件侧的 <code>type</code>/<code>surface</code> 也是同一种 list-OR 结构。</p><p class="src">出处：packages/session-query/session-query/src/filters.ts</p>`
  },
  "row-created-at（闭区间）": {
    title: "created-at（闭区间）",
    html: `<p><code>created-at</code> 是<b>闭区间</b>过滤器，<code>from</code>/<code>to</code> 均包含端点，两个边界都可省略。事件侧的 <code>seq</code>/<code>time</code> 用的是同一套区间语义。</p><pre><code>function matchesRange(value: number, range: SessionResultRange): boolean {
  return (range.from === undefined || value &gt;= range.from)
    &amp;&amp; (range.to === undefined || value &lt;= range.to)
}</code></pre><p>区间校验在进入异步边界之前就完成：<code>from</code>/<code>to</code> 必须是有限数，且 <code>from &lt;= to</code>，否则抛 <code>SESSION_QUERY_INVALID_FILTER</code>。注意事件侧的区间字段是 <code>seq</code>/<code>time</code>，不是 created-at——两者各自独立，分别过滤事件序号和时间戳。</p><p class="src">出处：packages/session-query/session-query/src/filters.ts</p>`
  },
  "row-availability（live/persisted）": {
    title: "availability（live/persisted）",
    html: `<p><code>availability</code> 按「源可用性」过滤：只查活内存（<code>live</code>）、只查已落盘（<code>persisted</code>），或两者都查。它映射到 <code>SessionRecord</code> 的两个独立布尔字段：</p><pre><code>case 'availability':
  assertAllowedValues(filter.kind, filter.values, ['live', 'persisted'])
  return record =&gt; filter.values.some(value =&gt; value === 'live' ? record.live : record.persisted)</code></pre><p>两个细节：一是 values 先经过白名单校验，出现 <code>live</code>/<code>persisted</code> 之外的取值立即抛错；二是谓词里用的是 <code>some</code>（OR）——传 <code>['live', 'persisted']</code> 就是「任一可用即可」，不是要求同时满足。这和其他 list 子句的 OR 语义保持一致。</p><p class="src">出处：packages/session-query/session-query/src/filters.ts</p>`
  }
};

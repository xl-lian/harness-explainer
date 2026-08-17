window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['session'] = {
  "layer-0": {
    title: "它是一本流水账",
    html: `<p>「只追加、不修改、不删除」不是风格偏好，而是整个架构的地基。一旦承认「历史可以被涂改」，模型看到的、UI 显示的、磁盘上存的三份记忆就会慢慢漂移；而把日志定成不可变，其它一切都只是<b>同一份事实的不同投影</b>，投影随时可以重算，漂移从根上被消灭。</p>
<p>这就是事件溯源（event sourcing）：不存「现在的对话状态」，只存「发生过什么」。会话状态、模型历史、UI 转录全是派生物，唯一的写入入口就是 <code>append()</code>。</p>
<p>「定格」是靠强制手段保证的：事件进账前先做一次无损 JSON 快照（顺便校验可序列化），再整体深冻结。写入方事后想改自己刚写的内容也改不动。</p>
<pre><code>append&lt;T extends SessionEventType&gt;(
  type: T,
  data: SessionEventMap[T],
  ...opts: T extends SurfaceEventType ? [opts: SurfaceIntent] : []
): SessionEvent&lt;T&gt; {
  const dataSnapshot = snapshotJsonValue(data)
  if (dataSnapshot === undefined) {
    throw new Error(\`session event "\${type}" carries non-JSON-serializable data\`)
  }
  // …
  const event = deepFreeze({
    type,
    seq: this.log.length,
    time: Date.now(),
    data: dataSnapshot,
    ...(surfaceMetadataSnapshot as { surfaceOp?: unknown; sourceEventSeqs?: unknown }),
  } as unknown as SessionEvent&lt;T&gt;)
  this.surfaceManager.validateNext(event as SessionEvent)
  // … 校验通过后才入 log
  this.log.push(event as SessionEvent)</code></pre>
<p class="src">出处：packages/core/session/src/index.ts（Session.append）</p>`
  },
  "layer-1": {
    title: "每行是一条「类型化事件」",
    html: `<p>一条事件 = 信封 + 内容。信封是固定的四个字段：<code>type</code>、<code>seq</code>、<code>time</code>、<code>data</code>；<code>data</code> 的形状由 <code>type</code> 决定，整张映射表就是 <code>SessionEventMap</code>。</p>
<p>关键设计是<b>判别联合（discriminated union）</b>：不是「type 一个联合、data 一个联合」两个独立的东西，而是按 type 键值展开的映射类型，所以 <code>switch (event.type)</code> 走到哪个分支，TypeScript 就把 <code>event.data</code> 收窄成哪种 payload，全程零 cast。</p>
<p><code>seq</code> 就是日志长度，从 0 开始连续递增——种子事件入账时也会校验 <code>seq === index</code>。这个「序号即下标」的约定让回放、按 seq 引用、surface 折叠都变成 O(1) 的数组操作。</p>
<pre><code>export type SessionEvent&lt;T extends SessionEventType = SessionEventType&gt; = {
  [K in SessionEventType]: {
    type: K
    /** Monotonic sequence number within the session. */
    seq: number
    /** Unix epoch milliseconds. */
    time: number
    data: SessionEventMap[K]
    ignorable?: true
  } & (K extends SurfaceEventType ? {
    sourceEventSeqs?: number[]
    /** How this event entered the surface; absent for non-surface events. */
    surfaceOp?: SurfaceOp
  } : object)
}[T]</code></pre>
<p class="src">出处：packages/core/session/src/types.ts</p>`
  },
  "layer-2": {
    title: "事件分三类",
    html: `<p>所有事件按「对派生历史有没有贡献」分三类。<b>边界标记</b>（turn/start、turn/end、step/start、step/end）只为结构服务：回放修账、UI 分段、fork 校验用它们。<b>消息面</b>（user/message、assistant/message、tool/result）是唯一会投影成模型消息的三种。<b>日志专用</b>（assistant/chunk、tool/call、todo/write、request/header…）只服务回放、审计和 UI。</p>
<p>这个分类不是注释里的口头约定，而是类型层面强制的：<code>SurfaceEventType</code> 只有三个成员，而 <code>surfaceOp</code>、<code>sourceEventSeqs</code> 这两个字段通过条件类型只挂在这三个类型上。你想给 <code>turn/start</code> 塞一个 <code>surfaceOp</code>，编译器直接拒绝；运行时 surface 折叠器还会再查一遍。</p>
<pre><code>export type SurfaceEventType =
  | 'user/message'
  | 'assistant/message'
  | 'tool/result'

// …
function surfaceOpOf(event: SessionEvent): SurfaceOp | undefined {
  const raw = event as SessionEvent & { surfaceOp?: unknown; sourceEventSeqs?: unknown }
  if (!isSurfaceEligibleType(event.type)) {
    if (raw.surfaceOp !== undefined) {
      throw new Error(\`session event "\${event.type}" is not surface-eligible and cannot carry surfaceOp\`)
    }
    // …
    return
  }
  // …</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/core/session/src/surface.ts</p>`
  },
  "layer-3": {
    title: "历史是「投影」出来的",
    html: `<p>模型每次请求拿到的 <code>Message[]</code>，是 <code>deriveMessages()</code> 现场从 surface 折叠出来的，不存在另一份「对话历史副本」。投影规则非常窄：<code>user/message</code> 原样过；<code>assistant/message</code> 空内容跳过（那种事件只是 max-tokens 截断时用来挂 usage 的）；<code>tool/result</code> 取它的 message；其余一律返回 null。</p>
<p>带缓存但不带状态风险：每个 surface 节点只在第一次出现时投影一次，代价是 O(新增节点）；一旦发生 <code>replace</code>（<code>replaceGeneration</code> 变了），缓存整体作废重建。返回的数组是新鲜快照，里面的 Message 对象则是共享的、早已深冻结的事件内嵌数据——缓存不用再克隆一遍，消费者也改不动它。</p>
<pre><code>export function deriveEventMessage(event: SessionEvent): Message | null {
  switch (event.type) {
    case 'user/message': {
      return event.data
    }
    case 'assistant/message': {
      // Skip an empty-content assistant/message: it exists only to host a
      // max-tokens step's usage and must not inject a content-less assistant
      // turn into the provider transcript.
      if (event.data.message.content.length === 0) return null
      return event.data.message
    }
    case 'tool/result': {
      return event.data.message
    }
    default:
      return null
  }
}</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  LOG["日志 events[]"] --&gt; SURF["surface.nodes（seq 序列）"]&lt;br/&gt;  SURF --&gt; PROJ["deriveEventMessage 逐节点投影"]&lt;br/&gt;  PROJ --&gt; MSGS["Message[]（缓存 + 深冻结）"]&lt;br/&gt;  GEN{"replaceGeneration 变了？"} --&gt;|"是：整缓存重建"| PROJ</pre>
<p class="src">出处：packages/core/session/src/surface.ts（deriveEventMessage）、packages/core/session/src/index.ts（deriveMessages）</p>`
  },
  "layer-4": {
    title: "「改变」过去 = 遮蔽，不是删除",
    html: `<p>日志不可删，但模型历史确实需要「忘掉」一些东西（压缩、重写工具结果）。做法是往日志<b>追加</b>一条带 <code>{ op: 'replace', start, end }</code> 的 surface 事件：它在 surface 上把 seq 从 start 到 end 的一段节点替换成自己，旧节点从此不出现在派生历史里，但日志行原封不动。</p>
<p>这不是改个标记就完事：折叠器会校验 start/end 确实在当前 surface 上、顺序正确，还要求新节点的 <code>sourceEventSeqs</code> 必须<b>覆盖每一个被遮蔽的节点</b>——遮蔽一段历史必须声明「我取代了谁」，出处链条永远完整。</p>
<p>还有一个专门的护栏：<code>tool/result</code> 的 replace 只允许改结果内容本身（遮蔽恰好一个节点、除 content 外深比较相等），防止有人借 replace 偷偷改 callId 或元数据。</p>
<pre><code>const range = replacementRange(state, surfaceOp)
assertProvenance(event, range.shadowedSeqs)
assertToolResultRewrite(event, range.shadowedSeqs, events, baseSeq)
return {
  kind: 'replace',
  seq: event.seq,
  start: surfaceOp.start,
  end: surfaceOp.end,
  ...range,
}
// …
} else if (plan?.kind === 'replace') {
  state.nodes.splice(plan.startIdx, plan.endIdx - plan.startIdx + 1, plan.seq)
  state.replaceGeneration += 1
}</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  A["surface: [u1, a1, t1, u2, a2]"] --&gt;|"追加 replace 节点 c1（遮蔽 a1..u2）"| B["surface: [u1, c1, a2]"]&lt;br/&gt;  B --&gt; C["日志：旧行仍在，只是不在 surface 上"]</pre>
<p class="src">出处：packages/core/session/src/surface.ts（planSurfaceEvent / applySurfacePlan）</p>`
  },
  "layer-5": {
    title: "两条铁律",
    html: `<p>第一条：<b>模型可见 ⟺ 已入账</b>。任何会进模型请求的东西，都必须能从日志重建出来——这就是为什么连请求信封（request/header）、注入上下文（user/message）都要入账。想加一个新的模型可见输入？先加一个新的事件类型，没有例外。</p>
<p>第二条：<b>未知事件默认拒绝重建</b>。读日志时遇到不认识的事件类型，宁可整个拒读也不静默跳过——因为一个你没见过的 required 事件可能改变后续所有事件的解释方式（比如一种新的 replace）。只有写入方明确标了 <code>ignorable: true</code> 的纯信息事件才能被安全略过。</p>
<p>两条合起来的效果：日志永远足以重建模型所见，而重建器永远「要么读对，要么不读」。配套的格式版本常量被钉在 0：词汇表扩张靠 ignorable 兜住，只有信封、surface 机制这类结构性变化才升版本。</p>
<pre><code>/**
 * Every SessionEventMap member declared in this repository — the event
 * vocabulary this build understands. The persistence read path refuses to
 * interpret a log containing a type outside this set unless the event
 * carries the envelope's ignorable marker …
 */
export const KNOWN_SESSION_EVENT_TYPES: ReadonlySet&lt;string&gt; = new Set([
  'agent-preset/selected',
  'agent/inbox/spliced',
  'approval/asked',
  // …
  'turn/end',
  'turn/start',
  'user/message',
  'web/deepseek-search-llm-request',
])</code></pre>
<p class="src">出处：packages/core/session/src/known-event-types.ts</p>`
  },

  "term-SessionEvent": {
    title: "SessionEvent",
    html: `<p>日志里一行的类型。它是一个<b>按 type 展开的映射类型</b>：<code>[K in SessionEventType]</code> 把每个事件类型各生成一个变体，<code>data</code> 字段精确对应 <code>SessionEventMap[K]</code>。所以它是真正的判别联合——<code>switch (event.type)</code> 里每个 case 拿到的 <code>data</code> 都是收窄后的具体类型。</p>
<p>条件部分更讲究：<code>surfaceOp</code> 和 <code>sourceEventSeqs</code> 只在 surface 三类型上存在（<code>K extends SurfaceEventType ? … : object</code>），非 surface 事件在编译期就没有这两个字段可写。</p>
<p><code>seq</code> 的约定是「= log.length」，连续且从 0 开始。整个系统（surface 折叠、sourceEventSeqs 引用、fork 边界）都靠这个不变式把「序号」当「数组下标」用。</p>
<pre><code>export type SessionEvent&lt;T extends SessionEventType = SessionEventType&gt; = {
  [K in SessionEventType]: {
    type: K
    /** Monotonic sequence number within the session. */
    seq: number
    /** Unix epoch milliseconds. */
    time: number
    data: SessionEventMap[K]
    ignorable?: true
  } & (K extends SurfaceEventType ? {
    sourceEventSeqs?: number[]
    surfaceOp?: SurfaceOp
  } : object)
}[T]</code></pre>
<p class="src">出处：packages/core/session/src/types.ts</p>`
  },
  "term-深冻结": {
    title: "深冻结",
    html: `<p>「不可变」在这里不是团队公约，而是运行时强制：事件在入账那一刻被 <code>Object.freeze</code> 递归冻到叶子。之后无论 cast、扩展运算符还是任何普通 JS 手段，都无法改写已提交的历史——strict 模式下写入会直接抛 TypeError。</p>
<p>两条互补的路径：活写入走 <code>deepFreeze(snapshotJsonValue(data))</code>——先快照（顺便完成 JSON 校验）再冻；从磁盘恢复的已拥有对象走 <code>freezeRestoredObject</code>——一个不用递归的迭代式冻结，避免深日志撑爆调用栈。</p>
<p>为什么值得这么做？因为派生历史、UI、回放共享的是<b>同一份对象引用</b>（缓存里的 Message 直接复用事件内嵌数据）。只要任何一个消费者能改它，所有视图就一起被污染；冻结让「共享零拷贝」和「不可变」同时成立。</p>
<pre><code>/** Deep-freeze one acyclic JSON tree without consuming the JavaScript call stack. */
function freezeRestoredObject&lt;T extends object&gt;(value: T): T {
  const pending: object[] = [value]
  while (pending.length &gt; 0) {
    const current = pending.pop()!
    Object.freeze(current)
    for (const key in current) {
      const child = (current as Record&lt;string, unknown&gt;)[key]
      if (child !== null &amp;&amp; typeof child === 'object') pending.push(child)
    }
  }
  return value
}</code></pre>
<p class="src">出处：packages/core/session/src/index.ts（freezeRestoredObject、append）</p>`
  },
  "term-SurfaceEventType": {
    title: "SurfaceEventType",
    html: `<p>能进入「有序消息面」的事件类型，只有三种：<code>user/message</code>、<code>assistant/message</code>、<code>tool/result</code>。这三种是派生模型历史的唯一原料，别的任何事件（chunk、边界、todo、请求头）都没有 surface 资格。</p>
<p>资格是双向强制的：类型层通过条件类型只给这三种挂上 <code>surfaceOp</code>/<code>sourceEventSeqs</code>；运行时的 <code>surfaceOpOf</code> 再查一遍——非 surface 类型带 surfaceOp 直接抛错，surface 类型缺 surfaceOp 也抛错。也就是说，每条能产出消息的事件<b>必须声明</b>自己怎么进入有序面。</p>
<pre><code>export type SurfaceEventType =
  | 'user/message'
  | 'assistant/message'
  | 'tool/result'

const SURFACE_EVENT_TYPES = new Set&lt;string&gt;([
  'user/message',
  'assistant/message',
  'tool/result',
])

export function isSurfaceEvent(event: SessionEvent): event is SurfaceEvent {
  if (!SURFACE_EVENT_TYPES.has(event.type)) return false
  return (event as SessionEvent&lt;SurfaceEventType&gt;).surfaceOp !== undefined
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/core/session/src/surface.ts</p>`
  },
  "term-sourceEventSeqs": {
    title: "sourceEventSeqs",
    html: `<p>一条 surface 事件的「出处清单」：它由哪些更早的事件推导而来。最典型的例子：<code>assistant/message</code> 列出组装它的那些 <code>assistant/chunk</code> 的 seq；compaction 的 replace 节点列出它遮蔽的每一个 surface 节点。</p>
<p>校验相当严格：必须是数组、元素必须是不重复的合法 seq、<b>必须全部小于当前事件的 seq</b>（只能引用过去）；做 replace 时还必须覆盖所有被遮蔽节点，缺一个就拒账。唯一例外是 <code>assistant/message</code> 允许空数组——表示「已知这个 provider 流就是空的」。</p>
<p>这个字段让日志自带「血缘图」：任何一条模型可见的消息都能一路追溯回它的原始原料，审计和调试不用猜。</p>
<pre><code>if (raw.length === 0 &amp;&amp; event.type !== 'assistant/message') {
  throw new Error('sourceEventSeqs must not be empty except on assistant/message')
}
// …
if (nonEarlierSource !== undefined) {
  throw new Error(\`sourceEventSeqs must reference earlier events: \${nonEarlierSource} &gt;= current seq \${event.seq}\`)
}
// …
const missing = shadowedSeqs.filter(seq =&gt; !sources.has(seq))
if (missing.length &gt; 0) {
  throw new Error(\`surface replace: sourceEventSeqs must include every shadowed surface node; missing \${missing.join(', ')}\`)
}</code></pre>
<p class="src">出处：packages/core/session/src/surface.ts（assertProvenance）</p>`
  },
  "term-ignorable": {
    title: "ignorable",
    html: `<p>事件信封上的「可读可不读」标记，取值只有 <code>true</code>（没有 false——缺省就是 required）。语义不对称是故意的：写入方忘了标，后果是读取方「过度拒绝」（不方便但安全）；如果默认可跳过，后果是拿一份被掏空的日志静默续跑（灾难）。</p>
<p>读取规则：遇到不认识的事件类型，且没带 <code>ignorable: true</code>，重建器必须拒绝整个会话，而不是悄悄丢那一条。因为你不知道那条事件是不是会改变后续解释（比如一种新的 surface 操作）。</p>
<p>写入侧的约束也写死了：只有「丢了也不影响重建」的纯信息事件（标题、遥测之类）才配标 true。这条机制和 <code>SESSION_FORMAT_VERSION</code> 分工明确：词汇表扩张靠 ignorable，结构变化才升版本。</p>
<pre><code>/**
 * Marks an event a reader may safely skip when it does not recognize
 * type. Absent means required: a reader meeting an unrecognized type
 * without this marker MUST refuse to reconstruct the session instead of
 * silently dropping the event, because an unrecognized required event may
 * change how the rest of the log is interpreted. …
 */
ignorable?: true</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionEvent.ignorable）</p>`
  },
  "term-firstLiveSeq / end-seed": {
    title: "firstLiveSeq / end-seed",
    html: `<p>一个会话的日志可能由两段拼成：前段是「种子」（上次运行的存档、fork 来的父会话前缀），后段是本次进程真正写的。<code>firstLiveSeq</code> 就是这条分界线的内存形态——等于构造时种子的长度，seq 小于它的事件都不是本进程写的（也就没在 <code>session/event</code> 上广播过）。</p>
<p><code>session/end-seed</code> 是这条线在磁盘上的投影：构造函数在种子后面自动追加一条，这样下次从存储读日志也能分清「继承的历史」和「活写」。注意要取<b>最后一条</b> end-seed——已经以它结尾的种子不会重复标记，所以反复打开一个没动过的会话不会每次长一行。</p>
<p>别把它和 <code>header.seedLength</code> 混了：后者是 fork 血缘边界（持久化的「从父会话继承了多少条」），resume 时构造种子是整份存档，和 seedLength 不相等很正常。</p>
<pre><code>this.firstLiveSeq = this.log.length
this.header = restoredHeader ?? snapshotSessionHeader(id, header)
// Appended here so the marker is already in events when a backend
// captures the creation seed: no load-time write. Re-marking is skipped
// because a cold session is resumed on first touch, so repeatedly opening
// one must not grow its log per open.
if (seed !== undefined &amp;&amp; this.log.at(-1)?.type !== 'session/end-seed') {
  this.append('session/end-seed', {})
}</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  SEED["种子事件 seq 0..N-1（继承）"] --&gt; MARK["session/end-seed seq N"]&lt;br/&gt;  MARK --&gt; LIVE["活写事件 seq N+1..（本次进程）"]&lt;br/&gt;  LIVE -.->|"firstLiveSeq = N"| MARK</pre>
<p class="src">出处：packages/core/session/src/index.ts（Session 构造函数）</p>`
  },
  "term-fork": {
    title: "fork",
    html: `<p><code>ctx.sessions.fork(source, boundary?, childSessionId?)</code> 从某个活会话切出一段前缀（到 boundary 为止，含），深拷贝成新会话的种子，生成一个独立的活子会话。子会话的 header 会记下 <code>parentSession</code> 和 <code>seedLength</code>，血缘永远可查。</p>
<p>最关键的一条校验：<b>边界不许落在开放回合内部</b>。它会回看前缀里最后一个 turn 边界，如果是 <code>turn/start</code>（回合没关）就抛 <code>OPEN_TURN</code>——否则子会话一出生就背着半个回合，派生历史和回放全都会畸形。</p>
<p>错误是带码的类型化错误（<code>SessionForkError</code>）：源不存在、源不是本 store 的活实例、子 id 撞车、边界越界或不连续、开放回合，各有专属 code，调用方可以精确处理。</p>
<pre><code>const lastTurnBoundary = events.slice(0, boundary + 1)
  .findLast(event =&gt; event.type === 'turn/start' || event.type === 'turn/end')
if (lastTurnBoundary?.type === 'turn/start') {
  throw new SessionForkError(
    \`fork boundary \${boundary} in session "\${session.id}" ends inside open turn \${lastTurnBoundary.data.turn}\`,
    'OPEN_TURN',
  )
}
return events.slice(0, boundary + 1)</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  SRC["源会话 events[0..N]"] --&gt;|"取前缀 0..boundary"| CHECK{"最后 turn 边界是 end？"}&lt;br/&gt;  CHECK --&gt;|"否：OPEN_TURN 拒绝"| X["抛错"]&lt;br/&gt;  CHECK --&gt;|"是"| CHILD["子会话：seed=前缀 + end-seed + 活写"]</pre>
<p class="src">出处：packages/core/session/src/index.ts（SessionStore.fork / _forkSeed）</p>`
  },
  "term-model-visible ⟺ logged": {
    title: "model-visible ⟺ logged",
    html: `<p>整个 harness 的核心不变式：<b>凡是到达模型请求的东西，都必须能从会话日志重建</b>；反过来，想新增任何模型可见的输入，就必须先新增一个会话事件类型。这不是建议，是贯穿仓库的硬约定（写在仓库根 AGENTS.md 里）。</p>
<p>它解释了事件表里几个看似多余的设计：为什么注入上下文要走 <code>user/message</code> 入账（因为它会进请求）；为什么请求信封要记 <code>request/header</code>（system prompt、工具 schema 也是模型输入的一部分）；为什么 usage 挂在 <code>assistant/message</code> 上一起走（模型输出和它的记账同生共死）。</p>
<p>有了这条不变式，「重放任意一次历史请求」变成纯函数问题：fold surface → deriveMessages → fold requestHeader，三份投影都来自同一本账。</p>
<pre><code>/**
 * The merge-extensible, append-only source of truth for an agent interaction.
 * Message history is derived from this log. Every event is lossless JSON and
 * sequence numbers stay contiguous, including raw chunks, so persistence can
 * store the canonical log verbatim.
 */
export interface SessionEventMap {
  // …
  'user/message': UserMessage
  'assistant/chunk': { turn: number; step: number; chunk: StreamChunk }
  'assistant/message': { turn: number; step: number; message: AssistantMessage; usage?: TokenUsage }
  // …
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionEventMap）</p>`
  },

  "row-turn/start": {
    title: "turn/start — 开一个回合",
    html: `<p>回合是 agent 的最高层节奏单位：一次「认领输入 → 若干步模型调用 → 给出结论」。<code>turn/start</code> 在 loop 认领队列输入<b>之前</b>就入账，所以即使输入被拒、被取消、第一步就失败，日志里也有一个完整的回合括号。</p>
<p>payload 只有一个 <code>turn</code> 序号。它是边界类事件：不进 surface、不产生消息，但回放修账和 fork 校验都靠它定位回合边界。</p>
<pre><code>/**
 * Opens turn \`turn\` before the loop claims queued input or runs pre-step.
 * Rejection, empty input, cancellation, or failure may close it with no
 * step; otherwise the following identified \`user/message\` event or batch
 * records the messages entering the step.
 */
'turn/start': { turn: number }</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionEventMap['turn/start']）</p>`
  },
  "row-turn/end": {
    title: "turn/end — 关回合，带原因",
    html: `<p>回合的闭括号，payload 多一个 <code>reason: TurnEndReason</code>——一个可合并扩展的和类型（completed / aborted / blocked / error / max-tokens / interrupted，插件还能往里并）。回合结束原因是审计和 UI 的一手材料，「为什么停」永远有据可查。</p>
<p>注意文档里的耐久性约定：loop 在回合边界<b>不</b>等落盘——每个请求的落盘检查点由 checkpoint 策略插件负责，读存储的消费者自己 flush。回合关闭是「提交」，不是「落盘」。</p>
<pre><code>'turn/end': { turn: number; reason: TurnEndReason }

export interface TurnEndReasonMap {
  completed: { kind: 'completed' }
  aborted: { kind: 'aborted'; reason: TurnEndCancelCause }
  blocked: { kind: 'blocked' }
  error: { kind: 'error'; error: LlmFailure }
  'max-tokens': { kind: 'max-tokens' }
  interrupted: { kind: 'interrupted' }
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts</p>`
  },
  "row-step/start": {
    title: "step/start — 开一步",
    html: `<p>一步 = 一次模型调用 + 它请求的所有工具执行，是回合内部的循环单位。payload 是 <code>{ turn, step }</code> 双序号，让每条 step 内的事件都能同时回答「哪个回合的第几步」。</p>
<p>一个回合可以有零步（输入被拒、被取消）或多步（工具循环）。<code>step/start</code> 之后通常跟着 <code>request/header</code>（本步请求的信封快照）、assistant/chunk 流、tool/call 与 tool/result。</p>
<pre><code>/** Opens step \`step\` of turn \`turn\` — one model call plus the tool executions it requested. */
'step/start': { turn: number; step: number }</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  T["turn/start"] --&gt; S1["step/start"]&lt;br/&gt;  S1 --&gt; B["chunk… / message / tool·call·result"]&lt;br/&gt;  B --&gt; E1["step/end"]&lt;br/&gt;  E1 --&gt;|"还要再调模型"| S2["step/start（step+1）"]&lt;br/&gt;  E1 --&gt;|"收尾"| TE["turn/end"]</pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionEventMap['step/start']）</p>`
  },
  "row-step/end": {
    title: "step/end — 关一步",
    html: `<p>步的闭括号，payload 同样是 <code>{ turn, step }</code>。它标志着「这次模型调用及其工具执行全部了结」——之后要么开下一步（模型又要说话），要么关回合。</p>
<p>修账时这个括号很关键：崩溃恢复的 <code>interruptedTurnClosers</code> 如果发现日志尾部悬着一个没关的 step，会先补一条合成的 <code>step/end</code> 再补 <code>turn/end</code>，因为「回合关闭时还有开着的步」本身就是不变式违规。</p>
<pre><code>/** Closes step \`step\` of turn \`turn\`. */
'step/end': { turn: number; step: number }

// repair.ts 中的补记逻辑：
if (openStep !== null) {
  closers.push({ type: 'step/end', seq: seq++, time, data: { turn: openTurn, step: openStep } })
}
closers.push({ type: 'turn/end', seq: seq++, time, data: { turn: openTurn, reason: { kind: 'interrupted' } } })</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/core/session/src/repair.ts</p>`
  },
  "row-user/message": {
    title: "user/message — 用户消息（含注入上下文）",
    html: `<p>消息面三成员之一，payload 直接就是一条 <code>UserMessage</code>。但它不只装「人类敲的提示词」：合成注入的上下文（文件变更通知、子目录 AGENTS.md、skill 内容、cron 通知……）和 goal 续跑轮次也走这个事件，靠 message 里的 <code>source</code> 区分来源。</p>
<p>投影规则是<b>原样透传</b>：<code>deriveEventMessage</code> 直接返回 <code>event.data</code>，不在这里加任何框架包裹（比如 &lt;context&gt; 标签）。包裹是生产方的责任——谁注入谁把格式烧进 content，投影层保持 verbatim，这样磁盘上看到的和模型看到的逐字节一致。</p>
<pre><code>/**
 * A user-role message on the model-visible surface: a direct human prompt
 * (the queued message claimed for this turn), a synthetic \`agent.inject()\`
 * context (file-change notices, subdir AGENTS.md, skill content, cron
 * notifications, …), or an entered goal continuation round. All three
 * project their \`content\` verbatim; \`source\` tells them apart.
 */
'user/message': UserMessage</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionEventMap['user/message']）</p>`
  },
  "row-assistant/chunk": {
    title: "assistant/chunk — 原始流 chunk",
    html: `<p>模型流式输出的原始增量，一个 token（或一个工具调参数片段）一条，payload 是 <code>{ turn, step, chunk }</code>，chunk 是 provider 给的原始 <code>StreamChunk</code>。</p>
<p>它是<b>日志专用</b>事件：不进 surface、不进派生历史——组装好的 <code>assistant/message</code> 才是权威。那留着干嘛？token 级回放保真：UI 可以原速重演「打字机效果」，崩溃后也能从 chunk 精确重建「模型说到哪了」。这也是为什么「seq 连续」的要求把 chunk 也算在内——持久化要逐字节存下正典日志。</p>
<pre><code>/** Raw stream chunk — token-level replay fidelity. */
'assistant/chunk': { turn: number; step: number; chunk: StreamChunk }</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionEventMap['assistant/chunk']）</p>`
  },
  "row-assistant/message": {
    title: "assistant/message — 组装后的助手消息",
    html: `<p>一步流式输出组装完毕后的成品，消息面三成员之一，<b>派生历史只认它</b>。payload 带 <code>turn</code>/<code>step</code> 双序号、组装好的 <code>AssistantMessage</code>，以及可选的 <code>usage</code>——adapter 报了 token 记账就挂在这里，模型输出和它的记账同生共死，不存在单独的 usage 记录。</p>
<p>它的 <code>sourceEventSeqs</code> 通常列出组装它的那些 <code>assistant/chunk</code> 的 seq（血缘可追溯）；已知的空 provider 流则允许空数组。</p>
<p>边界情况：max-tokens 截断时仍会记一条 <b>content 为空的</b> assistant/message 来保住 usage，但 <code>deriveEventMessage</code> 会把它投影成 null——不给 provider 转录注入一个空助手回合。</p>
<pre><code>/**
 * Assembled assistant message for one step (derived history uses this).
 * Carries the step's \`usage\` when the adapter reported token accounting, so
 * the model output and its accounting travel together …
 */
'assistant/message': { turn: number; step: number; message: AssistantMessage; usage?: TokenUsage }

// surface.ts 投影规则：
case 'assistant/message': {
  if (event.data.message.content.length === 0) return null
  return event.data.message
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/core/session/src/surface.ts</p>`
  },
  "row-tool/call": {
    title: "tool/call — 模型要调工具",
    html: `<p>模型发出一次工具调用请求时入账。注意 <code>arguments</code> 是<b>原始 JSON 字符串</b>——模型吐出来的原文，不解析、不校验。解析失败是工具执行阶段的的事，日志只负责保真存档。</p>
<p><code>callId</code> 是配对键：之后的 <code>tool/result</code> 靠它认领这次调用。崩溃修复也用它——<code>interruptedTurnClosers</code> 扫到悬空的 call，会给它补一条带 <code>TOOL_NOT_STARTED</code> 或 <code>TOOL_OUTCOME_UNKNOWN</code> 错误码的合成 result。</p>
<p>它是日志专用事件：真正的模型可见结果是 <code>tool/result</code> 那条，call 本身只为回放、UI 和修账服务。</p>
<pre><code>/**
 * The model requested one tool invocation: \`name\` with the raw \`arguments\`
 * JSON string exactly as the model produced it (unparsed). \`callId\` pairs the
 * call with its \`tool/result\`.
 */
'tool/call': { turn: number; step: number; callId: CallId; name: string; arguments: string }</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionEventMap['tool/call']）</p>`
  },
  "row-tool/result": {
    title: "tool/result — 工具的模型可见结果",
    html: `<p>工具执行完毕后的模型可见结果，消息面三成员之一。<code>message</code> 是一条 <code>ToolResultMessage</code>（role 为 user、content 是 tool-result 块），投影进历史的就是它；可选的 <code>error</code> 是内部失败身份（name + code），<code>meta</code> 是工具私有的展示负载（对核心不透明，但必须是 JSON 可序列化的——<code>append</code> 会在源头拒掉不可序列化的 meta）。</p>
<p>它是 replace 操作的一个特殊主体：surface 允许 <code>tool/result</code> 被<b>恰好一个</b>新 result 遮蔽，且除 content 外其它字段深比较必须相等——也就是说「重写工具结果」只能改结果内容，不能偷换 callId 或元数据。</p>
<pre><code>'tool/result': {
  turn: number
  step: number
  message: ToolResultMessage
  error?: { name: string; code: string }
  meta?: JsonValue
}

// surface.ts 的专属性校验：
if (shadowedSeqs.length !== 1) {
  throw new Error('tool/result surface replacement must rewrite exactly one current node')
}
// …
if (!isDeepEqualJson(originalRest, replacementRest)) {
  throw new Error('tool/result surface replacement may change only content')
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/core/session/src/surface.ts（assertToolResultRewrite）</p>`
  },
  "row-todo/write": {
    title: "todo/write — 待办清单快照",
    html: `<p>agent 待办清单的<b>整表快照</b>：每次写入都是全量替换，回放时 last-write-wins。所以 <code>TodoItem</code> 刻意极简——一行 <code>content</code> 加三态 <code>status</code>，没有 id、优先级；条目不需要稳定身份，因为整表永远被换掉。</p>
<p>纯日志专用的 UI 状态：永不进派生历史（待办给模型看是另一回事，由工具消息承担），但回放和 UI 恢复时读最后一条快照就能还原清单。</p>
<pre><code>/** Whole-list snapshot; latest write wins on replay. Log-only UI state; never derived history. */
'todo/write': { todos: TodoItem[] }

export interface TodoItem {
  /** What this task is — a short imperative line shown in the UI. */
  content: string
  /** Lifecycle state. \`in_progress\` marks a task being worked now; parallel work may mark several. */
  status: 'pending' | 'in_progress' | 'completed'
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts</p>`
  },
  "row-request/header": {
    title: "request/header — 请求信封",
    html: `<p>下一步模型请求的完整信封：<code>EpochHeader</code> = 调用配置（provider/model/采样参数）+ adapter 落实的默认项 + 渲染好的 system prompt + 组装好的工具 schema。它在本步派发<b>之前</b>入账，是「模型可见 ⟺ 已入账」铁律的直接体现——system prompt 和工具定义也是模型输入，必须留档。</p>
<p><code>reason</code> 三态说明为什么记这条：<code>'initial'</code>（日志第一条 header）、<code>'resume'</code>（进程重启/分叉后第一次请求）、<code>'change'</code>（header 变了才再记）。重建请求状态时对 header 事件做 fold，最新一份快照生效。</p>
<pre><code>export interface EpochHeader {
  /** The conversation's call configuration (provider, model, reasoning effort, and sampling scalars). */
  config: LlmCallConfig
  /** Effective config fields materialized from the exact adapter rather than proposed by a caller. */
  adapterDefaults?: LlmCallConfigAdapterDefaults
  /** Rendered system prompt text; absent for a system-less request. */
  system?: string
  /** Assembled tool schemas; absent for a tool-less request. */
  tools?: ToolSchema[]
}

'request/header': { header: EpochHeader; reason: RequestHeaderReason }</code></pre>
<p class="src">出处：packages/core/session/src/types.ts</p>`
  },
  "row-request/context": {
    title: "request/context — 路由容量元数据",
    html: `<p>一条解析后的模型路由元数据：provider、model、以及 provider 宣称的 <code>contextWindow</code>（上下文窗口 token 上限）。只在路由或容量<b>变化</b>时入账，不参与请求重建、不参与 header 相等比较。</p>
<p>它和 request/header 分工：header 回答「这次请求发了什么」，context 回答「这条路由的容量边界是什么」——compaction 之类的组件靠它决定什么时候该压缩历史。消费侧用 <code>requestContext()</code> 增量 fold，每条事件只折一次。</p>
<pre><code>/** Registration-bound metadata for one resolved model route. */
export interface RequestContext {
  /** Registered provider route the metadata belongs to. */
  provider: string
  /** Provider-owned model id the metadata belongs to. */
  model: string
  /** Maximum combined request and response context in tokens, when advertised. */
  contextWindow?: number
}

'request/context': RequestContext</code></pre>
<p class="src">出处：packages/core/session/src/types.ts</p>`
  },
  "row-session/end-seed": {
    title: "session/end-seed — 种子结束标记",
    html: `<p>一条 payload 为空（<code>Record&lt;string, never&gt;</code>）的标记事件：「在这之前的事件全是种子（resume/fork/replay 继承来的），本次进程一条都没写」。位置和 time 本身就承载了全部语义，所以不需要数据。</p>
<p>写入方只有一个：<code>Session</code> 的构造函数。不变式守卫刻意对它不加约束，但文档警告：插件若擅自追加一条，会把之前所有活写静默地重新归类为种子历史。读的时候要找<b>最后一条</b>——已经以它结尾的种子不会被重复标记。</p>
<p>典型读者：崩溃修复和 compaction 这类关心「开放括号归属」的组件——end-seed 之前悬着的开括号属于上一个已结束的生命周期，不管它是怎么没的。</p>
<pre><code>/**
 * Marks the end of a constructor seed. Events before it have smaller seq
 * values and came from the seed (resume, fork, or replay); this lifecycle
 * produced none of them. This log-only event is the durable projection of
 * \`Session.firstLiveSeq\`. Its payload is empty — position and \`time\`
 * carry the meaning.
 *
 * Locate the LAST one in stored history. …
 */
'session/end-seed': Record&lt;string, never&gt;</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionEventMap['session/end-seed']）</p>`
  },

  "row-completed": {
    title: "completed — 干净完成",
    html: `<p>最普通的结局：回合内所有步骤跑完，模型给出收尾回答，没有任何截断、取消或失败。<code>turn/end</code> 带着 <code>{ kind: 'completed' }</code> 入账，回合括号正常闭合。</p>
<p>注意它和 <code>max-tokens</code> 的优先级关系：只要回合里有一步撞过输出上限，最终原因就记 max-tokens 而不是 completed——即使插件让回合继续跑完了。「被截断过」这个事实赢过「后来跑完了」。</p>
<pre><code>export interface TurnEndReasonMap {
  completed: { kind: 'completed' }
  // …
  /** At least one step reached its output-token ceiling, even if a plugin continued the turn. */
  'max-tokens': { kind: 'max-tokens' }
  // …
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（TurnEndReasonMap）</p>`
  },
  "row-aborted": {
    title: "aborted — 被取消打断",
    html: `<p>取消请求中断了活着的回合。payload 带一个 <code>reason: TurnEndCancelCause</code>，区分取消来源：<code>user</code>（用户按了停止）、<code>parent</code>（父 agent 撤了）、<code>hook</code>（钩子取消，附原因字符串）、<code>disposed</code>（宿主被销毁），外加 <code>legacy</code> 兜住那些原始记录没写原因的老导入日志。</p>
<p>aborted 是「外部意愿」的结局，和 error（出了故障）严格分开——审计时「谁叫停的」和「哪儿坏的」是两类完全不同的问题。</p>
<pre><code>export type AgentCancelCause =
  | { readonly kind: 'user' }
  | { readonly kind: 'parent' }
  | { readonly kind: 'hook'; readonly reason: string }
  | { readonly kind: 'disposed' }

/** Durable cancellation cause, including imports whose original coarse record carried no cause. */
export type TurnEndCancelCause = AgentCancelCause | { readonly kind: 'legacy' }

aborted: { kind: 'aborted'; reason: TurnEndCancelCause }</code></pre>
<p class="src">出处：packages/core/session/src/types.ts</p>`
  },
  "row-blocked": {
    title: "blocked — 被策略阻断",
    html: `<p>回合被策略（policy）拦下：不是出错，也不是被取消，而是某个守卫插件判定「这一步不许走」。payload 只有 <code>{ kind: 'blocked' }</code>，不带额外信息。</p>
<p>它和 aborted 的区分在于主体：aborted 是「有人/有东西要求停」，blocked 是「规则说不行」。审计视角下前者是意愿记录，后者是合规记录。</p>
<pre><code>export interface TurnEndReasonMap {
  completed: { kind: 'completed' }
  /** A cancellation request interrupted the live turn. */
  aborted: { kind: 'aborted'; reason: TurnEndCancelCause }

  blocked: { kind: 'blocked' }
  // …
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（TurnEndReasonMap）</p>`
  },
  "row-error": {
    title: "error — 失败（结构化）",
    html: `<p>回合失败，但失败不是一个黑箱字符串：<code>error</code> 字段永远是结构化的 <code>LlmFailure</code>。两种来源：LlmError 的事实原样保留（provider、状态码、可重试性等），其它任何错误被压平成 <code>{ message: errorChain(error), code: 'UNKNOWN' }</code>——把整条 cause 链揉进 message，不丢上下文。</p>
<p>结构化失败的意义在于可编程消费：UI 可以按 code 分类展示，重试策略可以按「可重试吗」决策，而不是去 parse 一段英文报错。</p>
<pre><code>/**
 * The turn failed. \`error\` is always a structured failure: the \`LlmError\`
 * facts verbatim, or \`{ message: errorChain(error), code: 'UNKNOWN' }\`
 * flattened from any other error.
 */
error: { kind: 'error'; error: LlmFailure }</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（TurnEndReasonMap['error']）</p>`
  },
  "row-max-tokens": {
    title: "max-tokens — 触到输出上限",
    html: `<p>回合里至少有一步撞到了输出 token 天花板。即使某个插件接住截断、让回合继续跑下去，最终 <code>turn/end</code> 也记 <code>max-tokens</code> 而不是 <code>completed</code>——「被截断过」这个<b>事实</b>赢过「后来又续上了」。</p>
<p>为什么如此较真？因为截断意味着模型的某个回答不完整，下游消费者（UI、审计、续跑决策）必须知道「这段历史里有半成品」。配套的日志行为：被截断的步仍记一条空内容的 <code>assistant/message</code> 来保住 usage，但它不进派生历史。</p>
<pre><code>/** At least one step reached its output-token ceiling, even if a plugin continued the turn. */
'max-tokens': { kind: 'max-tokens' }

// 配套的投影护栏（surface.ts）：
case 'assistant/message': {
  // Skip an empty-content assistant/message: it exists only to host a
  // max-tokens step's usage and must not inject a content-less assistant
  // turn into the provider transcript.
  if (event.data.message.content.length === 0) return null
  return event.data.message
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/core/session/src/surface.ts</p>`
  },
  "row-interrupted": {
    title: "interrupted — 崩溃恢复的合成标记",
    html: `<p>loop 自己<b>永远不发</b>这个 reason。它只由持久化后端在重新加载时发现「回合括号没合上」（进程崩了）而由修复器合成：崩溃前记的事件原样保留，缺口由合成事件补上。</p>
<p>修复器 <code>interruptedTurnClosers</code> 的逻辑：扫一遍日志定位悬空的 turn/step 和没收到的 tool call；先给每个悬空 call 补一条带 <code>TOOL_NOT_STARTED</code>（没记到 call）或 <code>TOOL_OUTCOME_UNKNOWN</code>（记了 call 没记结果）错误码的合成 tool/result（文案还会提示模型「有副作用的操作先核实外部状态，别盲目重试」）；再补 step/end；最后补 <code>turn/end(interrupted)</code>。时间戳复用最后一条真实事件，保证确定性、不编造「未来时间」。</p>
<pre><code>/**
 * A persistence backend closed a crash-orphaned turn on reload. The loop never
 * emits this marker, and the events recorded before the crash remain intact.
 */
interrupted: { kind: 'interrupted' }

// repair.ts 的补记顺序：
if (openStep !== null) {
  closers.push({ type: 'step/end', seq: seq++, time, data: { turn: openTurn, step: openStep } })
}
closers.push({ type: 'turn/end', seq: seq++, time, data: { turn: openTurn, reason: { kind: 'interrupted' } } })</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  LOAD["重载日志"] --&gt; SCAN{"尾部回合括号闭合？"}&lt;br/&gt;  SCAN --&gt;|"闭合：不动"| OK["原样恢复"]&lt;br/&gt;  SCAN --&gt;|"悬空"| FIX["补合成 tool/result（悬空 call）"]&lt;br/&gt;  FIX --&gt; S["补 step/end"]&lt;br/&gt;  S --&gt; T["补 turn/end(interrupted)"]</pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/core/session/src/repair.ts（interruptedTurnClosers）</p>`
  },
};

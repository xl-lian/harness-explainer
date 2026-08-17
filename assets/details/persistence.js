window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['persistence'] = {
  "layer-0": {
    title: "它把内存日志存到盘上",
    html: `<p>session 模块的日志只活在内存里：进程一退，一切归零。persistence 的职责就一句话——把同一份 <code>SessionEvent</code> 日志变成「重启后还在」的东西。注意它<b>不定义新的事件类型</b>：盘上存的就是内存里那本账，一行对一行。</p>
<p>契约里最要紧的两条写在类注释上：<code>append</code> 只有在<b>真的落盘之后</b>才返回（durability，不是「进了缓冲区」），<code>load</code> 负责把崩坏的尾巴修复成平衡日志，而且绝不改写已经提交的事件。换句话说，这个接缝对上层承诺的是「存得住、读得回、读回来的还是原来那本账」。</p>
<p>为什么叫「接缝（seam）」：因为 <code>ctx.sessionPersistence</code> 是一个抽象服务，JSONL 和 SQLite 两个后端实现同一个抽象类，上层（loop、compaction、session-query）只跟这个抽象打交道，换掉后端一行业务代码都不用动。</p>
<pre><code>export abstract class SessionPersistence extends Service {
  abstract locate(meta: SessionHeader): SessionLocation | undefined
  abstract create(meta: SessionHeader): Promise&lt;void&gt;
  /** Durably persist a batch of events. Honors the append-only and
   *  contiguous-seq contracts … */
  abstract append(id: SessionId, events: readonly SessionEvent[]): Promise&lt;void&gt;
  /** Load an immutable balanced logical view and commit any required
   *  cold recovery … */
  abstract load(id: SessionId): Promise&lt;SessionInspection&gt;
  abstract inspect(id: SessionId, signal?: AbortSignal): Promise&lt;SessionInspection&gt;
  abstract readFrom(id: SessionId, fromSeq: number, signal?: AbortSignal):
    Promise&lt;{ meta: SessionHeader; events: SessionEvent[] }&gt;
  abstract list(signal?: AbortSignal): Promise&lt;SessionHeader[]&gt;
  abstract listSnapshots(signal?: AbortSignal): Promise&lt;SessionPersistenceSnapshot[]&gt;
}</code></pre>
<p class="src">出处：packages/session/session-persistence/src/index.ts</p>`
  },
  "layer-1": {
    title: "它是「接缝」，两个后端",
    html: `<p>服务通过 cordis 的 declaration merging 挂到上下文上：任何插件写 <code>ctx.sessionPersistence</code>，TypeScript 就知道它有 locate/create/append/load/inspect/readFrom/list 这一整套方法。这就是「能力接缝」的 Definition 角色。</p>
<p>关键决策是<b>复用 <code>SessionEvent</code></b>，不发明第二种「持久化事件」。这样做省掉了一整套「内存事件 ↔ 磁盘事件」的翻译层，也消灭了翻译出错的可能：盘上读回来的东西可以直接喂回 Session 构造函数做回放。</p>
<p>代价是持久化层必须处理「活」与「冷」两种来源：同一个 id 可能正被一个活 Session 占用（这时 <code>load</code> 返回内存快照而不是读盘），也可能是纯粹的冷日志（这时才走修复流程）。</p>
<pre><code>declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionPersistence: SessionPersistence
  }
}

/** Lightweight immutable source identity returned without loading a full log. */
export interface SessionPersistenceSnapshot {
  /** Detached metadata for one materialized session. */
  header: SessionHeader
  /** Opaque source-qualified token that changes whenever this stored log changes. */
  revision: SessionPersistenceRevision
}</code></pre>
<p class="src">出处：packages/session/session-persistence/src/index.ts</p>`
  },
  "layer-2": {
    title: "写是异步批处理的",
    html: `<p>热路径的规则是「拷贝 + 排队，然后立刻返回」。<code>session/event</code> 是同步通知，持久化插件在监听器里把事件 <code>structuredClone</code> 一份塞进 per-session 的 <code>SessionWriteBehind</code> 队列——拷贝是为了让持久化拥有自己那份，写入方之后怎么折腾都不影响落盘内容。</p>
<p>批处理窗口是<b>固定的</b>：队列从空到非空的那一刻开一个定时器（默认 200ms，<code>DEFAULT_WRITE_BATCH_MAX_DELAY_MS</code>），之后到达的事件只入队、<b>不重置截止时间</b>。这样写放大有界：再密集的事件流，最多每 200ms 落一批，而不是每个事件刷一次盘。</p>
<p>到期时如果上一批还在写，就记一个 <code>deadlineExpired</code> 标记，等上一批写完立刻接着写下一批——绝不并发写同一个会话。</p>
<pre><code>enqueue(event: SessionEvent): void {
  const wasEmpty = this.pending.length === 0
  this.pending.push(structuredClone(event))
  if (this.barrier !== undefined) return
  if (this.automaticPaused) {
    this.automaticPaused = false
    this.deadlineExpired = false
    this.armTimer()
  } else if (wasEmpty) {
    this.armTimer()
  }
}

/** Start the one fixed window for the current pending prefix. */
private armTimer(): void {
  this.timer = setTimeout(() =&gt; { this.onDeadline() }, this.options.maxDelayMs)
}</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  E["session/event（同步通知）"] --&gt;|"structuredClone 入队"| Q["pending 队列"]&lt;br/&gt;  Q --&gt;|"第一个事件开启固定窗口"| T["定时器 maxDelayMs"]&lt;br/&gt;  T --&gt;|"到期"| W["落一批（后台写）"]&lt;br/&gt;  E2["窗口内后续事件"] --&gt;|"只入队，不重置截止"| Q&lt;br/&gt;  W --&gt;|"写入期间到达的事件"| N["下一批自己的窗口"]</pre>
<p class="src">出处：packages/session/session-persistence/src/write-behind.ts、packages/session/session-persistence/src/coordinator.ts（DEFAULT_WRITE_BATCH_MAX_DELAY_MS = 200）</p>`
  },
  "layer-3": {
    title: "崩溃不截断，补一个「中断」标记",
    html: `<p>崩在 turn 中间的日志长这样：有 <code>turn/start</code>，后面跟了一些 step、工具调用，然后没了——没有 <code>turn/end</code>。朴素的恢复策略是把这截尾巴砍掉，但那意味着丢数据：已经落盘的工具结果（可能很贵、可能有副作用）就这么没了。</p>
<p>这里反过来做：<b>保留完整的尾巴，合成缺失的边界</b>。<code>interruptedTurnClosers()</code> 扫描日志，给没收到结果的 tool-call 补一条带错误码的 <code>tool/result</code>（区分「调用已开始但结果未知」<code>TOOL_OUTCOME_UNKNOWN</code> 和「根本没开始」<code>TOOL_NOT_STARTED</code>），再补 <code>step/end</code>，最后补 <code>turn/end { reason: { kind: 'interrupted' } }</code>。补出来的事件 seq 接着日志往下排，时间戳复用最后一条真实事件——不发明「未来的时间」。</p>
<p>为什么要补齐配对：模型 API 拒绝「assistant 发了 tool-call 却没有对应 tool-result」的转录。补齐后日志重新可回放、可续跑，而 <code>interrupted</code> 这个原因是 loop 正常路径从不发的——看到它就知道这里崩过一次。</p>
<pre><code>// Close calls before their step: providers reject dangling assistant calls,
for (const [callId, { step, callSeq }] of pendingCalls) {
  const started = callSeq !== undefined
  const message: ToolResultMessage = freezeMessage({ /* …合成错误结果… */ })
  closers.push({
    type: 'tool/result',
    seq: seq++,
    time,
    data: { turn: openTurn, step, message, error: started
      ? { name: 'ToolOutcomeUnknownError', code: TOOL_OUTCOME_UNKNOWN }
      : { name: 'ToolNotStartedError', code: TOOL_NOT_STARTED } },
    surfaceOp: 'append',
    ...started ? { sourceEventSeqs: [callSeq] } : {},
  })
}
if (openStep !== null) {
  closers.push({ type: 'step/end', seq: seq++, time, data: { turn: openTurn, step: openStep } })
}
closers.push({ type: 'turn/end', seq: seq++, time, data: { turn: openTurn, reason: { kind: 'interrupted' } } })</code></pre>
<pre class="mermaid">flowchart TD&lt;br/&gt;  L["重载日志"] --&gt; S{"结尾有未配对 turn/start？"}&lt;br/&gt;  S --&gt;|"否：已平衡"| OK["直接返回"]&lt;br/&gt;  S --&gt;|"是（冷会话）"| C1["补 tool/result（错误结果）"]&lt;br/&gt;  C1 --&gt; C2["补 step/end"]&lt;br/&gt;  C2 --&gt; C3["补 turn/end · interrupted"]&lt;br/&gt;  C3 --&gt; D["commitRepair 落盘，前后事件不动"]</pre>
<p class="src">出处：packages/core/session/src/repair.ts（interruptedTurnClosers）、packages/session/session-persistence/src/coordinator.ts（prepareCore / commitPrepared）</p>`
  },
  "layer-4": {
    title: "元数据与事件分开",
    html: `<p><code>SessionHeader</code> 是「存储关注点」的集合：格式版本、id、创建时间、cwd、fork 血统、seed 边界、委托深度、agent preset。这些东西描述的是「这份日志怎么来的、该怎么读」，不是「会话里发生了什么」，所以不进事件日志、不参与回放、不出现在派生历史里。</p>
<p>分开的好处是读取路径可以只看元数据：<code>list()</code> 只解析 header（JSONL 后端只读每个文件的第一行），不用整本日志回放一遍。列举一千个会话的代价和日志大小无关。</p>
<p>header 一旦创建就不可变（immutable validated），后端在读回时会重新校验。fork 出的子会话有自己独立的 header——<code>parentSession</code> 记血统，<code>seedLength</code> 记「前多少个事件是继承来的」。</p>
<pre><code>/** Immutable validated storage metadata, kept outside the conversation event log. */
export interface SessionHeader {
  readonly version: number
  readonly id: SessionId
  readonly createdAt: number
  readonly cwd?: string
  readonly parentSession?: SessionId
  readonly seedLength?: number
  readonly origin?: 'subagent'
  readonly delegationDepth?: number
  readonly agentPreset?: string
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionHeader）</p>`
  },
  "layer-5": {
    title: "版本不符就拒绝",
    html: `<p>「读不懂」有两种：格式版本不对（太新或太旧），或者日志里出现一个本构建不认识的<b>必读</b>事件类型。两种都抛 <code>SessionFormatUnsupportedError</code>——注意它和「损坏」是两回事：日志本身完好，只是这个 runtime 没本事忠实地解释它。</p>
<p>错误信息按方向区分：版本超前（日志是更新版 harness 写的）就明说「升级 harness 再打开」；版本落后且本构建没有升级路径，也明说。绝不「猜着读」—— silently 跳过不认识的内容会重建出一个<b>错误但不报错</b>的会话，那比拒绝可怕得多。</p>
<p>逃生门在事件信封上：作者可以把事件标成 <code>ignorable: true</code>，声明「不认识我也能正确重建」，这类事件才能被旧构建跳过。所以普通新增事件类型不需要 bump 版本号，只有结构性变更才 bump。</p>
<pre><code>export function sessionFormatVersionRefusal(id: string, version: number): string {
  return version &gt; SESSION_FORMAT_VERSION
    ? \`session "\${id}" uses log format v\${version}, but this harness reads only v\${SESSION_FORMAT_VERSION}: the log was written by a newer harness — upgrade the harness to open it\`
    : \`session "\${id}" uses log format v\${version}, older than the supported v\${SESSION_FORMAT_VERSION}, and this build ships no upgrade path for it\`
}
// …
private assertEventsSupported(meta: SessionHeader, events: readonly SessionEvent[]): void {
  for (const event of events) {
    if (KNOWN_SESSION_EVENT_TYPES.has(event.type) || event.ignorable === true) continue
    throw this.unsupported(meta, \`session "\${meta.id}" contains event type "\${event.type}" … not marked ignorable; refusing to interpret the log\`)
  }
}</code></pre>
<p class="src">出处：packages/session/session-persistence/src/coordinator.ts</p>`
  },
  "term-SessionPersistence": {
    title: "SessionPersistence",
    html: `<p>这是整个持久化能力的 Service Definition：一个 cordis <code>Service</code> 抽象类，挂在 <code>ctx.sessionPersistence</code> 上。两个第一方后端（jsonl、sqlite）通过共享的 <code>PersistenceCoordinator</code> 实现它，第三方后端也可以直接实现这个抽象类。</p>
<p>方法分三组。<b>定位与注册</b>：<code>locate</code>（只算路径，不创建文件）、<code>create</code>（登记元数据，可懒物化）。<b>写</b>：<code>append</code>（耐久才返回，seq 必须连续）。<b>读</b>：<code>load</code>（提交修复后的平衡视图）、<code>inspect</code>（只读不修复）、<code>readFrom</code>（从某个 seq 往后读，给投影缓存这类「从水位线续读」的读模型用）、<code>list</code>/<code>listSnapshots</code>（只读元数据的轻量列举）。</p>
<p>几个容易忽略的边界：<code>create</code> 允许懒物化——创建了但从没 append 过的会话可以不出现在 <code>list</code> 里，「被遗弃的会话什么都不留下」；<code>load</code> 不许修复一个仍绑定活 Session 的身份——活会话回合还开着时会直接拒绝。</p>
<pre><code>/**
 * Durable append-only session storage. Implementations preserve contiguous,
 * losslessly JSON-serializable events; {@link append} resolves only after
 * durability, and {@link load} balances a complete interrupted tail without
 * rewriting committed events.
 */
export abstract class SessionPersistence extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sessionPersistence')
  }
  // … locate / create / append / prepare / load / inspect / readFrom / list / listSnapshots
}</code></pre>
<p class="src">出处：packages/session/session-persistence/src/index.ts</p>`
  },
  "term-flush": {
    title: "flush",
    html: `<p>flush 是「都写完了吗」的显式检查点。它做三件事：取消还在等的批处理定时器、等正在写的批次写完、然后循环 drain 直到队列彻底空（静止点）。并发调用同一个 flush 会 join 到同一个 barrier 上，不会重复 drain。</p>
<p>loop 在认领下一个普通回合前调用 <code>session/flush</code>，用途有二：一是<b>排序</b>——保证回合边界之前的事件已经按序落盘；二是<b>错误观察</b>——后台写失败默认只警告不重试，flush 是把这些失败变成「调用方能看见的 rejection」的地方。</p>
<p>失败后的事件不丢：<code>startWrite</code> 的 catch 把整批塞回 <code>pending</code> 头部并暂停自动路径（<code>automaticPaused</code>），等新事件开新窗口或显式 flush 立即重试。后台路径的失败通过 <code>reportBackgroundFailure</code> 走 logger 警告，绝不让生产者被磁盘拖死。</p>
<pre><code>flush(): Promise&lt;void&gt; {
  if (this.barrier !== undefined) return this.barrier
  this.cancelTimer()
  this.deadlineExpired = false
  this.automaticPaused = false
  const barrier = Promise.withResolvers&lt;void&gt;()
  this.barrier = barrier.promise
  void this.drainBarrier(barrier.resolve, barrier.reject)
  return barrier.promise
}
// … startWrite 失败时：
//   this.pending = batch.concat(this.pending)   // 事件原序保留
//   this.automaticPaused = true                 // 暂停自动重试
//   if (background) this.options.reportBackgroundFailure(error)</code></pre>
<pre class="mermaid">sequenceDiagram&lt;br/&gt;  participant L as loop&lt;br/&gt;  participant W as SessionWriteBehind&lt;br/&gt;  participant D as 后端（磁盘）&lt;br/&gt;  L-&gt;&gt;W: flush()&lt;br/&gt;  W-&gt;&gt;W: 取消定时器&lt;br/&gt;  W-&gt;&gt;D: drain pending 到空&lt;br/&gt;  D--&gt;&gt;W: 耐久完成 / 失败&lt;br/&gt;  W--&gt;&gt;L: resolve / reject（此时才暴露错误）</pre>
<p class="src">出处：packages/session/session-persistence/src/write-behind.ts、packages/session/session-persistence/src/coordinator.ts（ctx.on('session/flush')）</p>`
  },
  "term-interrupted": {
    title: "interrupted",
    html: `<p><code>interrupted</code> 是 <code>turn/end</code> 的一个结束原因（reason kind），但它的特殊之处在于：<b>agent loop 的正常路径从不发它</b>。它只在一种情况下出现——崩溃恢复时由 <code>interruptedTurnClosers()</code> 合成。所以在日志里看到 interrupted，等于看到「这个回合是被崩溃打断、后来由持久化层补全的」这条考古证据。</p>
<p>这个设计让「补」和「删」的取舍变得可审计：被中断回合里已落盘的事件（包括工具结果）全部保留，回放时模型能看到「这个工具调用结局未知」的合成错误结果，并被提示「有副作用的操作先核实外部状态，别盲目重试」。恢复不是假装没崩过，而是把「崩过」明确编码进历史。</p>
<p>边界：只对冷会话生效。一个仍绑定活 Session 的开放 turn，<code>load</code> 直接拒绝（活 Session 才是权威，它可能稍后自己补上真正的 turn/end）。</p>
<pre><code>// Balanced log (no crash mid-turn): nothing to close.
const last = events.at(-1)
if (openTurn === null || last === undefined) return []
// …
closers.push({
  type: 'turn/end',
  seq: seq++,
  time,
  data: { turn: openTurn, reason: { kind: 'interrupted' } },
})</code></pre>
<p class="src">出处：packages/core/session/src/repair.ts、packages/session/session-persistence/src/coordinator.ts（loadLiveSnapshot 的开放回合拒绝）</p>`
  },
  "term-SessionFormatUnsupportedError": {
    title: "SessionFormatUnsupportedError",
    html: `<p>这个错误的核心语义是「完好但读不懂」，和 <code>SessionPersistenceCorruptionError</code>（读出来了但校验不过）严格分开。触发条件就两类：header 的 <code>version</code> 不等于本构建的 <code>SESSION_FORMAT_VERSION</code>；或者日志里有个事件类型本构建不认识、且没带 <code>ignorable: true</code>。</p>
<p>为什么宁可拒绝也不跳过：一个不认识的事件可能改变对后续所有日志的解释方式，静默跳过会重建出一个「看起来正常但其实错了」的会话。拒绝时错误会带上 <code>location</code>（后端每会话一个产物时指向原始文件路径），用户能直接拿到原始日志去处理。</p>
<p>检查顺序也有讲究：版本检查发生在解码任何版本相关结构<b>之前</b>——未来的格式可能根本不满足今天的结构检查，必须先让用户看到「升级 harness」，而不是一个误导性的「损坏」。</p>
<pre><code>export class SessionFormatUnsupportedError extends Error {
  constructor(message: string, readonly location?: SessionLocation) {
    super(message)
    this.name = 'SessionFormatUnsupportedError'
  }
}
// … prepareCore 里：
// An unsupported format is a refusal over an intact log, not damage —
// surface it unwrapped so callers can point at the raw artifact.
if (error instanceof SessionFormatUnsupportedError) throw error
throw new SessionPersistenceCorruptionError(/* … */, { cause: error })</code></pre>
<p class="src">出处：packages/session/session-persistence/src/coordinator.ts</p>`
  },
  "term-revision": {
    title: "revision",
    html: `<p>revision 是后端拥有的<b>不透明</b>令牌：一个 branded string，标识「一个存储源 + 该源上日志的一个修订」。每次成功的追加或修复都会事务性地改变它；对同一个未变化的日志反复观察，拿到的是同一个 revision。</p>
<p>「不透明」是契约的一部分：调用方（比如 prepare 的缓存复用、session-query 的索引协调）只能做<b>相等比较</b>，不许解析内容、不许跨后端比较——后端本地的计数器在不同存储源之间没有任何可比性。</p>
<p>用途是「廉价的变化检测」：<code>prepare()</code> 想复用之前 inspect 留下的对象图，只要确认 revision 仍是当前值就知道 durable log 没变；修复（truncate + 合成 closers）落盘后会改变 revision，于是旧缓存自动失效，迫使重读。</p>
<pre><code>/**
 * Backend-owned token that identifies both one storage source and one revision
 * of a persisted session log.
 */
export type SessionPersistenceRevision = Branded&lt;'SessionPersistenceRevision'&gt;

export function SessionPersistenceRevision(value: string): SessionPersistenceRevision {
  return value as SessionPersistenceRevision
}
// … coordinator 里的复用判断：
// return await this.backend.readStoredRevision(meta.id, signal) === source.revision</code></pre>
<p class="src">出处：packages/session/session-persistence/src/revision.ts、packages/session/session-persistence/src/coordinator.ts（isPreparedSourceCurrent）</p>`
  },
  "term-SessionLocation": {
    title: "SessionLocation",
    html: `<p><code>locate()</code> 回答一个问题：「这个会话的产物在哪？」它只算路径——不读、不创建、不 flush，甚至可以指向一个还没物化出来的文件。像 SQLite 这种「不是每会话一个文件」的后端直接返回 <code>undefined</code>。</p>
<p>注释里特意强调：它是<b>位置提示，不是授权令牌</b>。拿到路径不意味着你有权读写它——真正的访问控制、并发互斥都在后端自己的操作里。它的正当用途是诊断：<code>SessionFormatUnsupportedError</code> 通过它把「原始日志在某某路径」附进错误信息，让人能直接打开那个文件看。</p>
<pre><code>/**
 * A backend-resolved, per-session local artifact location. The path is an
 * absolute target path and can name an artifact that has not materialized yet.
 * Consumers must treat it as a location hint, never as an authorization token.
 */
export interface SessionLocation {
  /** Backend-specific artifact kind, for example \`jsonl\`. */
  readonly kind: string
  /** Absolute path to this session's backend-owned artifact. */
  readonly path: string
}</code></pre>
<p class="src">出处：packages/session/session-persistence/src/index.ts</p>`
  },
  "row-version": {
    title: "version（磁盘格式版本）",
    html: `<p>每个新会话的 header 在创建时被盖上 <code>SESSION_FORMAT_VERSION</code>（当前恒为 0，pre-release 阶段不做任何兼容承诺），之后每个后端在 load 时强制比对：不等就拒绝，没有迁移。</p>
<p>什么时候 bump 有明确规则：由<b>写方</b>发出什么决定，而不是「新读者能接受什么」。只有当旧 runtime 无法完全正确地处理新日志时才 bump——「能 parse 不报错」不算正确，静默跳过影响重建的内容就是错误读取。实际上只有结构性变更够格：header 形状、事件信封、核心事件语义、surface 机制。普通新增事件类型走 <code>ignorable</code> 护栏，不 bump。</p>
<pre><code>/**
 * The on-disk session format version, stamped into every newly-written
 * {@link SessionHeader} and enforced by every persistence backend on load.
 * … While the harness is unreleased it is pinned at \`0\`: no compatibility
 * is implied, incompatible logs are rejected, and no migration is provided.
 */
export const SESSION_FORMAT_VERSION = 0

// coordinator 的 load 路径：
private assertVersion(meta: SessionHeader): void {
  if (meta.version === SESSION_FORMAT_VERSION) return
  throw this.unsupported(meta, sessionFormatVersionRefusal(meta.id, meta.version))
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/session/session-persistence/src/coordinator.ts（assertVersion）</p>`
  },
  "row-id / createdAt": {
    title: "id / createdAt",
    html: `<p><code>id</code> 是会话的唯一身份，而且<b>身份就是 id 本身</b>：持久化层用 id 做 create 冲突检测——同 id 已存在（内存追踪或盘上有产物）就拒绝创建，引导你去 load/resume。resume 也只凭 id 定位，所以绝不能容忍同 id 两份产物，否则 resume 变成掷硬币。</p>
<p><code>createdAt</code> 是 Unix 毫秒时间戳，要求是非负 safe integer，create 时会校验。它的一个实际用途是排序：session-query 的列举按 createdAt 新的在前。</p>
<pre><code>/** The session's id (mirrors the {@link Session}'s id). */
readonly id: SessionId
/** Non-negative safe-integer Unix epoch milliseconds when the session was created. */
readonly createdAt: number

// coordinator.create：
if (!Number.isSafeInteger(snapshot.createdAt) || snapshot.createdAt &lt; 0) {
  return Promise.reject(new TypeError('session metadata createdAt must be a non-negative safe integer'))
}
// Do NOT clobber an existing session: the SessionId IS the identity.
if (this.states.has(meta.id) || this.preparations.has(meta.id)) {
  throw new Error(\`session "\${meta.id}" already exists in this backend\`)
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/session/session-persistence/src/coordinator.ts（create / createCore）</p>`
  },
  "row-cwd": {
    title: "cwd（创建时的绝对工作目录）",
    html: `<p>cwd 记录会话创建时的工作目录。它不只是展示信息：JSONL 后端按「项目目录（由 cwd 推出）/ 会话目录」组织文件，cwd 决定了产物落在哪；它同时是<b>身份的一部分</b>——同一个 id 在不同 cwd 下持久化过，会被判定为 id 冲突而不是同一份会话。</p>
<p>adoption（HMR/重载时活会话认领盘上前缀）的路径里，cwd 不一致直接抛冲突错误，因为若接受，活会话后续的事件会「穿过」存储 header 里那个旧 cwd 写下去，造成两个项目的日志缠在一起。</p>
<pre><code>/** Absolute working directory the session was created in (if any). */
readonly cwd?: string

// coordinator.adoptLivePrefix：
if (meta.cwd !== session.header.cwd) {
  throw new Error(\`session "\${session.header.id}" is already persisted at a different cwd (persisted: \${String(meta.cwd)}, live: \${String(session.header.cwd)}) (id collision)\`)
}</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/session/session-persistence/src/coordinator.ts（onCreated / adoptLivePrefix）</p>`
  },
  "row-parentSession / seedLength": {
    title: "parentSession / seedLength（fork 血统）",
    html: `<p>fork 一个会话时，子会话的日志开头是父日志的一段拷贝（seed）。<code>parentSession</code> 记「从谁 fork 的」，<code>seedLength</code> 记「前多少个事件是继承来的」——两者配合，resume 和 replay 能把「父历史」和「这个会话自己干的事」区分开。</p>
<p>为什么 seedLength 要显式持久化而不是数出来：resume 的 seed 包含的是<b>完整存储日志</b>，不只是继承前缀，光看日志分不出边界在哪。这个边界还被别的地方用：compaction 的孤儿锁判定里，<code>session/end-seed</code> 之前的孤儿锁会被认定为「上一个生命周期的过期证据」而忽略。</p>
<p>session-query 的血统追踪（lineage）就是在这两个字段上建的：沿 parentSession 链向上找祖先，向下建后代森林。</p>
<pre><code>/** The session this one was forked from (seed lineage), if any. */
readonly parentSession?: SessionId
/**
 * How many leading events were inherited through a seed. Persisting this
 * boundary lets resume and replay distinguish parent history from child work.
 */
readonly seedLength?: number</code></pre>
<p class="src">出处：packages/core/session/src/types.ts（SessionHeader）</p>`
  },
  "row-delegationDepth": {
    title: "delegationDepth（委托深度）",
    html: `<p>子代理会话的委托深度 = 父深度 + 1，顶层会话没有这个字段（视为 0）。它服务一个具体目的：递归委托要有预算（防止子代理无限套娃），而这个预算必须<b>跨重启生效</b>。</p>
<p>如果深度只存在内存里，一个被 resume 的子会话会被重置成「顶层」，预算检查就失效了——所以必须随会话持久化。JSONL 后端的 header 行里这个字段是必写的（缺省补 0），校验也要求它是非负 safe integer。</p>
<pre><code>/**
 * Delegation depth: absent (zero) for a top-level session, parent depth + 1
 * for a subagent child. Persisted so a recursion budget survives restart and
 * resume — a runtime-only depth would reset a resumed child to top-level.
 */
readonly delegationDepth?: number

// JSONL header 行（物化时缺省补 0）：
//   delegationDepth: header.delegationDepth ?? 0,</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/session/session-persistence-jsonl/src/format.ts（toHeaderLine）</p>`
  },
  "row-agentPreset": {
    title: "agentPreset（组合此会话的 preset id）",
    html: `<p>部署可以按会话组合不同的 agent preset（决定这个会话有哪些工具、用什么系统提示词）。这个选择必须随会话持久化：否则 resume 时恢复了历史却换了一套工具/提示词，模型拿到的历史里全是它现在「没有的工具」的调用记录，等于让它续跑一场它无法继续的比赛。</p>
<p>注意它是可选字段：部署不做 per-session 组合时根本不出现。SQLite 后端里是 <code>agent_preset TEXT</code> 可空列，读回时 null 映射为「字段省略」而不是 null 值。</p>
<pre><code>/**
 * Id of the agent preset this session's agent was composed from, when the
 * deployment composes per session. Durable because the preset decides the
 * session's tools and prompt: a resume that restored a different composition
 * would replay history the model can no longer act on.
 */
readonly agentPreset?: string</code></pre>
<p class="src">出处：packages/core/session/src/types.ts、packages/session/session-persistence-sqlite/src/schema.ts（rowToMeta）</p>`
  },
  "row-jsonl": {
    title: "jsonl 后端",
    html: `<p>每个会话一个追加型逻辑 JSONL 文件，物理上默认存成「带校验和的 Zstandard 帧」：每批事件压成一个帧（开 <code>ZSTD_c_checksumFlag</code>），帧与帧首尾相接，所以追加新批不用动旧内容。读取时先按帧结构扫描——帧头 magic 不对是损坏，EOF 截断在最后一帧中间则记为「撕裂尾巴（torn tail）」，留给 load 去截断修复。</p>
<p>物化（第一次写入）走崩溃安全的原子发布：先写临时文件并 fsync，再用 <code>link()</code> 发布到正式路径——特意不用 <code>rename()</code>，因为 rename 会静默覆盖已存在的文件，而 link 遇到已存在的路径会 EEXIST，两个进程并发物化同一个 id 时不会互相踩掉。发布后再 fsync 目录，保证掉电后目录项还在。</p>
<pre><code>const ZSTD_MAGIC = 0xFD2FB528
const CHECKSUM_OPTIONS: ZstdOptions = {
  params: { [constants.ZSTD_c_checksumFlag]: 1 },
}
// … scanZstdFrames：完整帧逐一定位；EOF 打断最后一帧 → tornStart

// Publish via link()+unlink(), NOT rename(): link fails with EEXIST if the
// final path already exists, so two processes materializing the same id
// concurrently cannot clobber each other. rename() would silently overwrite.
await link(tmp, finalPath)
// link() succeeded — fsync the directory so the new entry survives a power loss
await this.syncDirPosix(dir)</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  B["header + 首批事件"] --&gt; T["写临时文件 + fsync"]&lt;br/&gt;  T --&gt;|"link()（已存在则 EEXIST）"| P["发布到正式路径"]&lt;br/&gt;  P --&gt; F["fsync 目录（抗掉电）"]&lt;br/&gt;  F --&gt; C["删临时文件（尽力而为）"]</pre>
<p class="src">出处：packages/session/session-persistence-jsonl/src/zstd.ts、packages/session/session-persistence-jsonl/src/index.ts（materializePosix）</p>`
  },
  "row-sqlite": {
    title: "sqlite 后端",
    html: `<p>用 Node 内置的 <code>node:sqlite</code>，一个事件一行，字段和 <code>SessionEvent</code> 信封 1:1 对应——没有平行 schema，不需要「数据库模型 ↔ 事件模型」的翻译。可空的 <code>source_event_seqs</code> / <code>surface_op</code> 存 JSON 文本，读回时按条件展开成事件字段。</p>
<p>两张表：<code>sessions</code> 存 header（行的<b>存在</b>就是物化信号——首次 append 才写入，镜像 JSONL 的「首次 append 才有文件」），<code>events</code> 以 <code>(session_id, seq)</code> 为主键。schema 有独立的单调 <code>SCHEMA_VERSION</code> 和 application id 护栏，版本不符拒绝而不是就地迁移。</p>
<p>崩溃尾巴的语义和 JSONL 后端对齐：<code>scanRows</code> 在最后一个 <code>turn/end</code> 之后遇到不可解析的行或 seq 空洞就当作撕裂尾巴停下（容忍、留给修复截掉）；但同一个洞出现在已提交区域（最后 turn/end 之前）就是损坏，直接抛错。</p>
<pre><code>CREATE TABLE IF NOT EXISTS events (
  session_id        TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq               INTEGER NOT NULL,
  type              TEXT NOT NULL,
  time              INTEGER NOT NULL,
  data              TEXT NOT NULL,
  source_event_seqs TEXT,
  surface_op        TEXT,
  ignorable         INTEGER,
  PRIMARY KEY (session_id, seq)
) STRICT
// … scanRows：最后一个 turn/end 之后的洞 = torn tail（容忍），
//     之前的洞 = committed corruption（抛错）</code></pre>
<p class="src">出处：packages/session/session-persistence-sqlite/src/schema.ts</p>`
  },
};

window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['tools'] = {

  "layer-0": {
    title: "第 0 层 · 它有两半",
    html: `<p>tools 这个包其实是两个东西拼起来的：一半是<b>注册表</b>——哪些工具存在、各自叫什么名字、参数 schema 长什么样，这份清单会被 system-prompt 拿去告诉模型「你有哪些手」；另一半是<b>执行管线</b>——模型真的说「我要调 X」之后，这次调用要穿过的一整条受保护通道。</p><p>为什么要分开？因为「让模型知道有这只手」和「让这只手安全落地」是两种完全不同的关注点：前者是声明式的、纯数据的（name / description / parameters），后者是运行时的、充满拦截点的（审批、超时、沙箱、指标都挂在这里）。注册表只回答「有哪些」，管线负责「每一次怎么跑」。</p><p> Cordis 的 Context 上通过声明合并挂了一个 <code>ctx.tools</code>，类型就是 <code>ToolRuntime</code>——注册表和管线都是它的方法：<code>register()</code> / <code>schemas()</code> 是注册表那一半，<code>execute()</code> 是管线那一半。</p><pre><code>declare module '@deepseek-ai/cordis' {
  interface Context {
    tools: ToolRuntime
  }
}

/** A registered tool: its schema plus the execution function. */
export interface ToolDefinition extends ToolSchema {
  /** Mandatory canonical output declaration. */
  readonly output: ToolOutputDefinition
  execute(args: unknown, exec: ToolRunContext): Promise&lt;unknown&gt;
  finalizeContent?(exec: Readonly&lt;ToolExecution&gt;, result: Readonly&lt;ToolExecutionResult&gt;): ContentBlock[] | undefined
  // …
}</code></pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "layer-1": {
    title: "第 1 层 · 执行是一串关卡",
    html: `<p>一次工具调用不是「拿到就跑」，而是穿过一串明确排序的关卡：<code>tools/pre-execute</code>（放行/否决/问用户）→ 单调守卫（只能否决）→ <code>tools/execute</code>（超时、重试、指标环绕着工具主体）→ <code>tools/post-execute</code>（接受/替换/阻断）→ 工具自己的 <code>finalizeContent</code> 收尾 → <code>tools/result</code> 把冻结的最终结果广播出去。</p><p>每一关都是一个<b>拦截点</b>，用 Cordis 事件声明出来，插件想插手就订阅对应事件。前四关是 waterfall（能改写决定），最后一关 <code>tools/result</code> 是纯通知（emit）——到那儿结果已经冻结，你只能看，不能再改。</p><p>注意每个事件的 <code>this: Scoped&lt;ToolRuntime&gt;</code>：派发是作用域过滤的，挂在某个 agent 上的监听器只收到那个 agent 的调用。这让「审批插件」「日志插件」可以按 agent 粒度挂载。</p><pre><code>'tools/pre-execute'(this: Scoped&lt;ToolRuntime&gt;, exec: ToolExecution, next: () =&gt; Promise&lt;PreToolDecision&gt;): Promise&lt;PreToolDecision&gt;
'tools/execute'(this: Scoped&lt;ToolRuntime&gt;, exec: ToolDispatchExecution, next: () =&gt; Promise&lt;ToolExecutionResult&gt;): Promise&lt;ToolExecutionResult&gt;
'tools/post-execute'(this: Scoped&lt;ToolRuntime&gt;, exec: ToolExecution, result: Readonly&lt;ToolExecutionResult&gt;, next: () =&gt; Promise&lt;PostToolDecision&gt;): Promise&lt;PostToolDecision&gt;
'tools/result'(this: Scoped&lt;ToolRuntime&gt;, exec: Readonly&lt;ToolExecution&gt;, result: Readonly&lt;ToolExecutionResult&gt;): undefined</code></pre><pre class="mermaid">flowchart LR&lt;br/&gt;PRE["pre-execute：allow/deny/ask"] --&gt; GUARD["单调守卫"]&lt;br/&gt;GUARD --&gt; EXEC["execute 环绕 + 工具主体"]&lt;br/&gt;EXEC --&gt; POST["post-execute：accept/block"]&lt;br/&gt;POST --&gt; FIN["finalizeContent"]&lt;br/&gt;FIN --&gt; RES["tools/result 通知（已冻结）"]</pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "layer-2": {
    title: "第 2 层 · 三关是瀑布，守卫是单向的",
    html: `<p>pre / execute / post 三关是 Cordis waterfall：每个监听器拿到 <code>next()</code>，调它就是委托给下一个，不调就是短路。所以它们能「改写」——pre 可以把 allow 改成 ask，post 可以把成功结果替换成别的 content。</p><p>守卫（guard）不一样：它<b>没有 allow 这个返回值</b>，只能返回一个否决理由（string）或者 undefined（弃权）。这是刻意的单调性设计：如果守卫能「放行」，那监听顺序就成了权力——后注册的人可以把前面人的拒绝翻回来，安全策略就没法写了。只允许否决之后，无论注册顺序如何，任何一个守卫说不，这次调用就死。</p><p>看管线代码里的顺序：先跑 pre 瀑布拿到 decision，decision 是 allow 时才去问守卫；守卫给出理由就直接物化成一个 <code>isError</code> 结果，跳过工具主体。否决不是异常，是一种正常结果。</p><pre><code>const gate = await this.ctx.waterfall(
  carrier, 'tools/pre-execute', exec,
  () =&gt; Promise.resolve&lt;PreToolDecision&gt;({ kind: 'allow' }),
)
// …（ask 经审批服务解析成 allow/deny）
const denialReason = decision.kind === 'allow'
  ? this.guardReason(exec)
  : decision.reason
if (denialReason !== undefined) {
  return await next({
    kind: 'post-result',
    exec,
    result: this.materializeFinalResult({
      content: [{ type: 'text', text: \`Error: \${denialReason}\` }],
      isError: true,
      error: { message: denialReason },
    }),
  })
}</code></pre><pre class="mermaid">flowchart TD&lt;br/&gt;PRE["pre 瀑布"] --&gt;|"allow"| G["守卫（只能 deny）"]&lt;br/&gt;PRE --&gt;|"deny"| ERR["结构化错误结果"]&lt;br/&gt;G --&gt;|"有理由"| ERR&lt;br/&gt;G --&gt;|"弃权"| BODY["execute() 主体"]</pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "layer-3": {
    title: "第 3 层 · 结果是判别联合",
    html: `<p>管线的出口只有一个类型：<code>ToolExecutionResult</code>，一个以 <code>isError</code> 为判别式的联合。成功臂带 <code>value</code>（工具声明的规范 JSON 值）和可选的 <code>concludesTurn</code>；失败臂带 <code>error</code>（message + 可选的 name/code 结构），并且类型层面就写死了 <code>value?: never</code>——失败结果<b>不可能</b>携带成功值，编译器替你守住这条不变式。</p><p>为什么要联合而不是「value + 可选 error」的宽松对象？因为下游每一站都要按成败分支：loop 决定要不要把纠错反馈交回模型、日志决定记什么、UI 决定渲染红卡还是绿卡。判别联合强迫每个消费方显式处理两种情况，漏了就是类型错误。</p><p>注意 <code>value</code> 是 execution-local 的：loop 只持久化 <code>content</code>、<code>error</code>、<code>meta</code>。所以想用 post 监听器隐藏某个程序化 value 时，光替换 content 没用——得 block 它或替换 value 本身。</p><pre><code>/** Successful canonical tool execution, including its Native/model projection. */
export interface ToolExecutionSuccess {
  readonly isError: false
  /** Execution-local canonical value; deliberately omitted from durable events. */
  readonly value: JsonValue
  readonly content: ContentBlock[]
  readonly error?: never
  readonly meta?: JsonValue
  readonly additionalContexts?: UserMessage[]
  /** The agent loop stops after committing this successful result batch. */
  readonly concludesTurn?: true
}

/** Failed canonical tool execution; failures never carry a successful value. */
export interface ToolExecutionFailure {
  readonly isError: true
  readonly error: ToolFailure
  readonly value?: never
  readonly content: ContentBlock[]
  readonly meta?: JsonValue
  readonly additionalContexts?: UserMessage[]
  readonly concludesTurn?: never
}

export type ToolExecutionResult = ToolExecutionSuccess | ToolExecutionFailure</code></pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "layer-4": {
    title: "第 4 层 · 每个 agent 的手不同",
    html: `<p>注册表不是一张全局大表，而是按 scope 分层的：全局一层，每个 agent 自己一层。某个 agent 看到的工具清单由 <code>view(scope)</code> 一次遍历算出来——先把全局和祖先层的注册合并成「继承面」（同名时近处遮蔽远处），再用整条链上的 <code>restrict</code> 过滤（多个限制取交集），最后把 agent 自己这层的东西盖上去。</p><p>两个关键不对称：① scoped 注册<b>遮蔽</b>同名全局，但只对这个 agent 生效，别人不受影响；② <code>restrict</code> 只过滤<b>继承来的</b>工具，管不到 agent 自己注册的——所以子 agent 的能力过滤器不会误删它自己赖以答复的报告工具。</p><p>这份「可见集」在 prompt 组装（<code>schemas(scope)</code>）和执行解析（<code>get(name, scope)</code>）时走的是同一个函数，所以模型在 prompt 里看到的和运行时能调到的一定一致——不会出现「prompt 里宣告了一套、执行时却是另一套」的旁路。</p><pre><code>private view(scope?: ScopeKey): ToolView {
  const layers = this.layers.chainLayers(scope)
  const own = this.layers.peek(scope)
  const inherited = new Map&lt;string, ToolDefinition&gt;(this.layers.global.tools.entries())
  for (const layer of layers) {
    if (layer === own) continue
    for (const [name, definition] of layer.tools.entries()) inherited.set(name, definition)
  }
  const visible = new Map&lt;string, ToolDefinition&gt;()
  for (const [name, definition] of inherited) {
    // Restrictions intersect across the whole chain.
    if (layers.every(layer =&gt; layer.admits(name))) visible.set(name, definition)
  }
  // The scope's own registrations last, shadowing an inherited name and
  // outside the filter above.
  if (own !== undefined) {
    for (const [name, definition] of own.tools.entries()) visible.set(name, definition)
  }
  // …
  return { visible, knownNames, restrictableNames }
}</code></pre><pre class="mermaid">flowchart TD&lt;br/&gt;G["全局 + 祖先层注册"] --&gt; V["该 agent 的可见集"]&lt;br/&gt;R["restrict（链上取交集）"] -.->|"只过滤继承面"| V&lt;br/&gt;O["scope 自己的注册"] --&gt;|"遮蔽同名，过滤之外"| V</pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "term-ToolDefinition": {
    title: "术语 · ToolDefinition",
    html: `<p>一个工具的完整自描述：schema 那一半（name / description / parameters，交给模型看）加上运行那一半（<code>execute()</code>）。设计上「渲染意图」也是定义的一部分：<code>presentCall</code>/<code>presentResult</code> 是纯函数，只依赖 <code>args</code>，所以 live 流式和日志回放能用同一份代码画出同一张卡片。</p><p>几个容易忽略的点：<code>output</code> 是<b>强制</b>的——工具必须声明自己返回值的 JSON schema 和把值渲染成模型可读 content 的纯函数；<code>timeoutMs</code> 只是协作式预算，永远不会发给模型（schema 投影只白名单 name/description/parameters）；<code>finalizeContent</code> 是结果冻结前的最后一道内容变换。</p><pre><code>/** A registered tool: its schema plus the execution function. */
export interface ToolDefinition extends ToolSchema {
  /** Mandatory canonical output declaration. */
  readonly output: ToolOutputDefinition
  /**
   * Run one accepted call and return only its canonical lossless-JSON value.
   * @param args - losslessly snapshotted, frozen model arguments.
   * @param exec - execution identity, cancellation signal, and context deferral.
   * @returns the canonical value declared by \`output.schema\`.
   */
  execute(args: unknown, exec: ToolRunContext): Promise&lt;unknown&gt;
  finalizeContent?(exec: Readonly&lt;ToolExecution&gt;, result: Readonly&lt;ToolExecutionResult&gt;): ContentBlock[] | undefined
  timeoutMs?: number
  isConcurrencySafe?(args: unknown): boolean
  presentCall?(args: unknown): ToolCallView | undefined
  presentResult?(args: unknown, result: ToolResult): ToolResultView | undefined
}</code></pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "term-ToolExecution": {
    title: "术语 · ToolExecution",
    html: `<p>一次调用的<b>不可变身份</b>。调用方只提供 <code>ToolExecutionInput</code>（callId、name、arguments、agent、signal），注册表在进入管线前给它补上一个象征身份 token，合成 <code>ToolExecution</code>。此后整条管线——pre、守卫、execute 环绕、post、result 通知——看到的是同一个对象。</p><p>为什么这么较真？因为历史、审计、UI、执行必须说的是「同一次调用」。参数在进管线前经过一次无损 JSON 物化并深冻结：之后没有任何关卡能偷偷改参数（你想让日志里的 <code>tool/call</code> 和实际执行的参数对不上都不行）。包装器唯一被允许换的是 <code>signal</code>（见 <code>ToolDispatchExecution</code>），而且注册表会把调用方的取消信号重新融合回去，换信号不能切断调用方的取消权。</p><p>结果广播前注册表还会 <code>Object.freeze(exec)</code> 本身——观察者拿到的是只读视图，没有借回调改身份的通道。</p><pre><code>export interface ToolExecutionInput {
  readonly callId: CallId
  readonly rootCallId?: CallId
  readonly name: string
  /** Losslessly JSON-serializable parsed arguments (tools validate their own schema). */
  readonly arguments: unknown
  /** The agent on whose behalf the call runs (set by the agent loop). */
  readonly agent?: Agent
  readonly parent?: ToolExecutionToken
  /** Required caller-owned cancellation for this invocation. */
  readonly signal: AbortSignal
}

export interface ToolExecution extends ToolExecutionInput {
  /** Root model-requested call, resolved for every root and nested execution. */
  readonly rootCallId: CallId
  /** Registry-assigned identity shared with nested calls only as their opaque \`parent\` token. */
  readonly token: ToolExecutionToken
}</code></pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "term-单调守卫 ToolGuard": {
    title: "术语 · 单调守卫 ToolGuard",
    html: `<p>ToolGuard 是一个同步函数：看一眼执行身份，要么返回一个字符串（否决理由），要么返回 undefined（我不反对）。<b>类型上就没有 allow 这个返回值</b>——这是「单调」二字的来历：守卫的结果集只能让调用的处境变坏（被否），不能让它变好（把别人的否决翻成放行）。</p><p>这条性质让监听顺序失去意义：安全策略最怕的就是「我注册的拒绝被后加载的插件翻案」，而单调守卫从数学上杜绝了这一点——无论多少守卫、什么顺序，只要有一个给出理由，调用就被拒。求值按层走：先看全局层，再沿 scope 链往下，第一层给出理由就停。</p><p>注册走 <code>guard()</code>，经 <code>agent.ctx</code> 注册的守卫只作用于那个 agent，普通 context 注册的则全局生效；返回值是精确的 effect 销毁器，插件卸载时守卫随之撤销。</p><pre><code>/**
 * A monotonic execution guard evaluated after every \`tools/pre-execute\`
 * listener and before the tool body. Returning a reason denies the call;
 * returning \`undefined\` leaves it unchanged. Because guards have no allow
 * result, listener ordering cannot turn a denial back into permission.
 */
export type ToolGuard = (execution: Readonly&lt;ToolExecution&gt;) =&gt; string | undefined

guard(guard: ToolGuard): () =&gt; void {
  return this.layers.effect(
    this.ctx,
    layer =&gt; layer.guards.append(guard),
    { label: 'tools.guard()', notify: false },
  )
}

/** First monotonic denial from the global then the scope chain's guard layers, farthest first. */
private guardReason(exec: ToolExecution): string | undefined {
  const globalReason = this.layers.global.guardReason(exec)
  if (globalReason !== undefined) return globalReason
  if (exec.agent === undefined) return undefined
  for (const layer of this.layers.chainLayers(exec.agent)) {
    const reason = layer.guardReason(exec)
    if (reason !== undefined) return reason
  }
  return undefined
}</code></pre><pre class="mermaid">flowchart LR&lt;br/&gt;G1["guard 1"] --&gt;|"undefined"| G2["guard 2"]&lt;br/&gt;G1 --&gt;|"理由"| DENY["否决（终局）"]&lt;br/&gt;G2 --&gt;|"理由"| DENY&lt;br/&gt;G2 --&gt;|"undefined"| PASS["继续放行"]</pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "term-executionMode": {
    title: "术语 · executionMode",
    html: `<p>调度器在安排一批工具调用时，需要知道哪些可以并行、哪些必须独占（形成顺序屏障）。答案来自工具自己声明的纯分类器 <code>isConcurrencySafe(args)</code>，但采纳规则极其保守：<b>只有精确返回 <code>true</code> 才算并行</b>。</p><p>看实现里的 fail-closed 链条：工具没找到或没声明分类器 → 独占；分类器返回任何非 <code>true</code> 的值（包括 truthy 的 1、"yes"）→ 独占；分类器抛异常 → 独占。 unknown / 隐藏 / 出错一律按最坏情况处理——并行是显式 opt-in 的特权，不是默认。</p><p>为什么不敢宽松？因为并行执行共享父级状态（日志、session），一个误判为「可并行」的写操作就是数据竞争。把默认值钉死在独占上，错也只错在「少并行了一点」，绝不会错在「两个写操作撞车」。分类器本身是纯函数且每次 start 前重读，所以按参数区分（比如「读文件可并行、写不行」）是安全的。</p><pre><code>export type ToolExecutionMode =
  | { kind: 'parallel' }
  | { kind: 'exclusive' }

/**
 * Classify a pending call through the caller's visible tool definition. Only
 * an exact \`true\` is parallel; unknown, hidden, undeclared, invalid, or
 * throwing classifiers are exclusive.
 */
executionMode(exec: ToolExecutionInput): ToolExecutionMode {
  const tool = this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined)
  if (!tool?.isConcurrencySafe) return { kind: 'exclusive' }
  try {
    const concurrencySafe: unknown = tool.isConcurrencySafe(exec.arguments)
    return concurrencySafe === true ? { kind: 'parallel' } : { kind: 'exclusive' }
  } catch {
    return { kind: 'exclusive' }
  }
}</code></pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "term-concludesTurn": {
    title: "术语 · concludesTurn",
    html: `<p>工具主体在执行期间可以调用 <code>exec.concludeTurn()</code>，给这次成功结果盖一个「提交后回合结束」的章。注册表用一个 WeakSet 记下哪些执行对象盖过章，物化成功结果时把它翻译成结果上的 <code>concludesTurn: true</code>。</p><p>为什么走「WeakSet + 结果字段」两步，而不是让工具直接往结果里写？因为结果要经过 post 瀑布的替换、环绕器的规范化——如果章只是普通字段，任何一个中间环节都可能无意中保留或丢掉它。由注册表在最终物化时自己读 WeakSet、自己盖章，这个标记就只服从工具主体的真实意图。</p><p>类型上这个字段只存在于成功臂（失败臂是 <code>concludesTurn?: never</code>）：只有权威的成功才能结束回合。组合工具（如 run_code）转发嵌套结果时也要像转发 <code>additionalContexts</code> 一样转发它，保证只有真正成功的嵌套调用才能终结外层运行。loop 提交这批结果后看到这个标记就停轮——它和「turn-stopping 时 inbox 空了」一样是数据，不是控制流。</p><pre><code>concludeTurn(): void {
  concludingExecutions.add(this as unknown as ToolExecution)
}
// …（createSuccessResult 内）
const concludesTurn = this.concludingExecutions.has(exec)
return this.markCanonical(exec, this.materializeFinalResult({
  isError: false,
  value,
  content,
  ...meta !== undefined ? { meta } : {},
  ...concludesTurn ? { concludesTurn: true as const } : {},
}) as ToolExecutionSuccess)</code></pre><pre class="mermaid">flowchart LR&lt;br/&gt;T["工具主体调 exec.concludeTurn()"] --&gt; W["WeakSet 记下该执行"]&lt;br/&gt;W --&gt; R["物化成功结果时盖章 concludesTurn: true"]&lt;br/&gt;R --&gt; L["agent-loop 提交后结束回合"]</pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "term-finalizeContent": {
    title: "术语 · finalizeContent",
    html: `<p>工具自带的最后一道「纯内容」变换：所有关卡都跑完、结果已规范化，在<b>冻结并广播之前恰好调用一次</b>。返回新的 content 就替换，返回 undefined 就保留。除了 content，结果的其它字段它碰不到——这是工具私有不变式的最后落点（比如「无论成功失败，输出末尾都要带 usage 摘要」）。</p><p>两个反直觉但重要的契约：① 回调在<b>执行开始时就被快照</b>——因为参数物化可能触发恶意 getter 改掉已注册的回调，快照保证「这次调用启动时声明的那个 finalizer」才会跑；② 连<b>绕过 post-execute 的管线失败</b>（参数无法物化、UNKNOWN_TOOL 之外的失败）也会经过它，所以它的入参里 arguments 保持 <code>unknown</code>，它必须对任何形状的结果都是全函数、且不许抛。</p><pre><code>/**
 * Synchronous last-mile transform for model-facing content. The registry
 * snapshots this callback when execution starts and invokes it exactly once
 * for every normalized outcome, including pipeline failures that bypass
 * \`tools/post-execute\`, immediately before lossless materialization.
 */
finalizeContent?(exec: Readonly&lt;ToolExecution&gt;, result: Readonly&lt;ToolExecutionResult&gt;): ContentBlock[] | undefined

// 注册表侧：在 finishScheduledExecution 里、最终物化与 tools/result 通知之前套用
private applyFinalContent(exec: ToolRunContext, result: ToolExecutionResult): ToolExecutionResult {
  const finalizeContent = this.contentFinalizers.get(exec)
  if (finalizeContent === undefined) return result
  const content = finalizeContent(exec, result)
  return content === undefined ? result : { ...result, content }
}</code></pre><p class="src">出处：packages/core/tools/src/index.ts</p>`
  },

  "row-generic": {
    title: "卡片 · generic",
    html: `<p>所有不是终端、不是 diff 的调用的默认卡片。核心字段是 <code>title</code>（永远可见的一行人类可读标签，当卡片头/日志行用），其余都可省：<code>kind</code> 给 UI 一个选图标的分类提示，<code>rawInput</code> 是「展开后值得看的那一项输入」（不是整个 args 对象），<code>locations</code> 标注这次调用读/写了哪些文件，让编辑器能「跟随」——工具跑到哪个文件就高亮哪个文件。</p><p>它是兜底也是设计基准：工具不实现 <code>presentCall</code> 时，UI 就用工具名当标题、原始 args 当输入画一张 generic 卡。所以一个工具的 pending 状态永远是 generic，除非它主动声明了 terminal 或 diff 意图。</p><pre><code>export interface GenericCallView {
  card: 'generic'
  /** Human-readable, always-visible label describing what THIS call does. */
  title: string
  /** Category for icon/treatment; defaults to \`other\` when omitted. */
  kind?: ToolCallKind
  /** The salient input to show in a detail/expanded view (e.g. a background job id). */
  rawInput?: unknown
  /** UI-facing content blocks to show on the pending call alongside the title. */
  content?: ContentBlock[]
  /** Files this call reads/modifies, for editor follow-along. */
  locations?: FileLocation[]
}</code></pre><p class="src">出处：packages/core/tools/src/presentation.ts</p>`
  },

  "row-terminal": {
    title: "卡片 · terminal",
    html: `<p>「这次调用就是一条在某个目录里跑的 shell 命令」时，工具声明 terminal 卡：<code>title</code> 就是命令本身（终端卡的标题行），<code>cwd</code> 显示在终端头部。cwd 可以是相对路径——呈现方法是纯函数、看不到 session 工作区，所以相对路径由 UI 桥接层对着 session workspace 解析。</p><p>能力降级的路径是设计好的：有终端能力的 UI 画真终端卡；没有的 UI 退化成 generic 卡，把命令输出当围栏代码块显示。完成态对应 <code>TerminalResultView</code>：<code>output</code> 进终端卡，<code>exitCode</code> 画成状态药丸（被信号杀死时用 <code>signal</code> 字段，两者互斥）。</p><pre><code>export interface TerminalCallView {
  card: 'terminal'
  /** The command, shown as the terminal card's title / header line. */
  title: string
  /** A human-readable one-line summary, rendered ABOVE the terminal card. */
  description?: string
  /**
   * Working directory the command runs in, shown as the terminal header. An
   * ABSOLUTE path is used as-is; a RELATIVE path is resolved by the UI bridge
   * against the session workspace.
   */
  cwd?: string
}</code></pre><p class="src">出处：packages/core/tools/src/presentation.ts</p>`
  },

  "row-diff": {
    title: "卡片 · diff",
    html: `<p>文件创建/修改类工具（write、edit）的卡片。调用时就有 diff 可画：<code>FileDiff.oldText</code> 是改前内容，<code>newText</code> 是改后内容——新建文件或整覆写时 <code>oldText</code> 为 <code>null</code>，因为调用时刻的呈现器拿不到文件的先前内容，它只有 args。</p><p>注意 diff 在调用态和完成态各出现一次，内容不同：调用态的 diff 从<b>参数</b>推出来（「我打算这么改」），完成态的 <code>DiffResultView</code> 是<b>实际应用</b>的变更（带上下文的 hunk，或整文件 diff）。完成时 UI 会替换 pending 卡的内容，所以变更工具即使重复也要在完成态再返回一次 diff 视图，否则原始结果文本会把画好的 diff 冲掉。</p><pre><code>export interface FileDiff {
  path: string
  /** Prior content, or \`null\` for a new file / an overwrite. */
  oldText: string | null
  /** Content after the change. */
  newText: string
}

export interface DiffCallView {
  card: 'diff'
  /** Card header (e.g. \`Write foo.txt\`). */
  title: string
  /** One entry per file the call changes. */
  diffs: FileDiff[]
  /** Files this call modifies, for editor follow-along. */
  locations?: FileLocation[]
}</code></pre><p class="src">出处：packages/core/tools/src/presentation.ts</p>`
  },

  "row-search": {
    title: "卡片 · search",
    html: `<p>搜索是<b>只有完成态</b>的卡片：调用还没跑完时没有匹配可显示，pending 状态就保持 generic（<code>kind: 'search'</code>）。execute 返回后，工具用 <code>presentResult</code> 给出结构化视图，UI 切到搜索卡。</p><p>联合内部用 <code>shape</code> 再分两支：<code>'matches'</code> 是内容搜索（grep），匹配按文件分组、每组是可展开的命中行列表；<code>'paths'</code> 是路径搜索（glob），就是一张扁平路径表。判别式特意叫 shape 而不叫 kind，避免和调用视图上图标分类用的 <code>ToolCallKind</code> 撞名。</p><p>两个变体都带 <code>truncated</code> / <code>total</code>：工具为了预算只保留了部分结果时，UI 必须画「已截断」标记，绝不能把一页部分结果呈现成完整清单。视图里不带结果文本——没有搜索卡的 UI 直接退回渲染原始 <code>tool/result</code> content。</p><pre><code>export interface SearchMatchesResultView {
  card: 'search'
  shape: 'matches'
  title?: string
  /** Matched lines grouped by file, in first-seen file order. */
  files: SearchFileMatches[]
  /** Whether the tool capped the inline result. */
  truncated: boolean
  /** Total matches the search found before capping. */
  total: number
}

export interface SearchPathsResultView {
  card: 'search'
  shape: 'paths'
  title?: string
  /** The discovered paths (the retained page when \`truncated\`). */
  paths: string[]
  truncated: boolean
  total: number
}</code></pre><p class="src">出处：packages/core/tools/src/presentation.ts</p>`
  },

  "row-read": {
    title: "卡片 · read",
    html: `<p>读文件工具的完成态卡片：带行号、可语法高亮的代码视图。<code>lines</code> 里每行保留它在<b>文件里的真实行号</b>（窗口从 offset 开始时不从 1 重数），<code>totalLines</code> 是文件精确总行数，UI 因此能画「显示 N / M 行」的提示；<code>lang</code> 是从扩展名推的高亮提示，推不出来就省略、按纯文本渲染。</p><p>有意思的是一个边界情况：<code>offset</code> 即使 <code>lines</code> 为空也要保留——字节预算砍在第一行之前时会得到一个空窗口，UI 仍需要知道窗口从哪开始、下一次续读从哪接。</p><p>这些结构化字段没法从模型可见的结果文本里重建，所以 read 工具把它们经 <code>output.presentationMeta</code> 投影进 session 日志，<code>presentResult</code> 再从 meta 收窄回视图——live 和回放两条路渲染出同一张卡。没有 read 能力的 UI 退回 <code>content</code>（剥掉信封的模型文本）。</p><pre><code>export interface ReadResultView {
  card: 'read'
  title?: string
  /** The read file's path (the model-facing path; the bridge relativizes it). */
  path: string
  /** The 1-based first line the window requested, preserved even when \`lines\` is empty. */
  offset: number
  /** The returned window's lines, in file order, each keeping its file line number. */
  lines: ReadFileLine[]
  /** Exact total line count in the file. */
  totalLines: number
  /** A syntax-highlighting language hint derived from the file extension. */
  lang?: string
  /** The model-facing result content with its envelope stripped. */
  content?: ContentBlock[]
}</code></pre><p class="src">出处：packages/core/tools/src/presentation.ts</p>`
  },

  "row-web": {
    title: "卡片 · web",
    html: `<p>网页检索（web_search / web_fetch）的完成态卡。和 search 一样，pending 状态保持 generic，完成态才换结构化卡；联合用 <code>kind</code> 分 <code>'search'</code> 和 <code>'fetch'</code> 两支——值刻意和这两个工具 pending 卡的 ToolCallKind 一致，让「调用」和「结果」读起来是同一类东西，但这个 kind 是联合自己的判别式，不是通用 ToolCallKind。</p><p>search 分支带结构化的 <code>sources</code>（url / title / snippet / 发布时间）——这些是模型可见文本<b>无法无损携带</b>的，所以经 <code>presentationMeta</code> 投影持久化，UI 画成引用列表；fetch 分支只带 url、HTTP 状态码和截断标记，正文本身已经是原始结果 content 里的 markdown。卡片不复制 content：没有 web 能力的 UI 直接退回原始 <code>tool/result</code> 文本。</p><pre><code>export type WebResultView = WebSearchResultView | WebFetchResultView

export interface WebSearchResultView {
  card: 'web'
  kind: 'search'
  title?: string
  /** The faithful, structured sources — the field render text cannot losslessly carry. */
  sources: WebSource[]
  /** The provider-generated answer text, when any. */
  answer?: string
  /** True when the web service cut the source list to honor the result cap. */
  truncated: boolean
}

export interface WebFetchResultView {
  card: 'web'
  kind: 'fetch'
  title?: string
  /** The final URL after allowed redirects. */
  url: string
  /** HTTP status code of the fetched response. */
  statusCode: number
  truncated: boolean
}</code></pre><p class="src">出处：packages/core/tools/src/presentation.ts</p>`
  },
};

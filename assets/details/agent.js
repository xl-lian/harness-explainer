window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['agent'] = {

  "layer-0": {
    title: "第 0 层 · 它是「一个 agent」的把手",
    html: `<p>Agent 接口回答的问题是：插件拿到「一个活着的 agent」之后能对<b>它</b>做什么。答案是四件事——发消息进去（followup / steer / inject / send）、取消当前活动（cancel）、读状态（status / whenIdle）、往它私有的作用域里注册东西（ctx）。</p><p>接口上每个字段都有明确的归属：<code>id</code> 和 <code>session</code> 共享同一个身份（注册表强制两者 id 相等，agent 的记忆就是它驱动的那份 session 日志）；<code>options</code> 是它的 provider/模型路由；<code>inbox</code> 是「还没被消费的排队输入」的投影；<code>ctx</code> 是它的作用域世界。</p><p>注意它<b>不</b>包含的东西：没有「创建自己」「销毁自己」的方法。创建走注册表的工厂，销毁是 AgentHandle 上的能力——Agent 接口只是被操作的对象，不是自己的生命周期主人。</p><pre><code>/** Public live-agent handle. */
export interface Agent {
  /** The single identity shared with \`session\`. */
  readonly id: SessionId
  /** The provider route and model this agent's requests use. */
  readonly options: AgentOptions
  /** The live session this agent drives; its log is the durable source of truth. */
  readonly session: Session
  /** The agent-owned projection of durable pending work. */
  readonly inbox: Inbox
  /** The current lifecycle state, mirrored on every \`agent/status\` transition. */
  readonly status: AgentStatus
  /** Agent-scoped context; its contributions are agent-local, unwind on disposal. */
  readonly ctx: Context
  // …方法见下方各行
}</code></pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },

  "layer-1": {
    title: "第 1 层 · 怎么拿",
    html: `<p>三条获取路径，权限各不相同。<code>create()</code> 从零建一个新 agent（连同它的 session），<code>resume()</code> 在一份已持久化的 session 上把 agent 载回来——两者都返回 <code>AgentHandle</code>，也就是「agent + 销毁权」。<code>get(id)</code> 只查注册表，返回裸 <code>Agent</code>：你能操作它，但拆不掉它。</p><p>create/resume 并不自己构造 agent——注册表把活委托给 <code>setFactory()</code> 注册的工厂（由 agent-loop 插件提供）。这样消费者（比如 ACP 桥）只依赖 <code>ctx.agents</code> 这个接口，不需要 import 具体的 loop 包。没注册工厂时调用直接报错：「load an agent-loop plugin」。</p><p>还有一个细节：注册表会把 create 调用「重新追踪」到调用方的 context 上（<code>getTraceable</code>），让生成的 agent 的生命周期归调用方的 fiber 所有——谁创建，谁负责收尸，ownership 跟随调用者而不是工厂对象。</p><pre><code>async create(options: CreateAgentOptions): Promise&lt;AgentHandle&gt; {
  const ownerCtx = this.ctx
  const { target } = this.requireFactory()
  const receiver = getTraceable(ownerCtx, target)
  return Reflect.apply(target.createAgent, receiver, [ownerCtx, options])
}

async resume(options: ResumeAgentOptions): Promise&lt;AgentHandle&gt; {
  // …同样委托给工厂的 resume()
}

get(id: SessionId): Agent | undefined {
  return this.store.get(id)?.agent
}</code></pre><p class="src">出处：packages/core/agent/src/index.ts</p>`
  },

  "layer-2": {
    title: "第 2 层 · 状态只有两种",
    html: `<p><code>AgentStatus</code> 只有 <code>'idle'</code> 和 <code>'running'</code> 两个字面量。idle 表示「没有驱动在跑」；running 从一次唤醒输入开始可取消的 pre-step 处理算起，覆盖整个驱动 drain 区间——它可能横跨多个连续回合，所以 running <b>不证明</b>「某个具体回合还开着」，只证明「驱动还没收敛」。</p><p>为什么「销毁」不是第三种状态？因为销毁的定义就是「从注册表移除」——移除之后你根本不该再能观察到它。一个可被观察的 disposed 状态只会诱使代码去轮询一个已死对象；正确姿势是监听 <code>agent/disposed</code> 事件，或者干脆依赖 dispose() 返回的 promise。</p><p>每次翻转都发 <code>agent/status</code> 事件，payload 带刚进入的目标状态；事件是 scope 过滤派发的，挂在该 agent 上的监听器只会收到它的翻转。</p><pre><code>/**
 * An agent's lifecycle state, emitted on every transition as \`agent/status\`:
 * \`idle\` means no driver is active; \`running\` begins when waking input starts
 * cancellable pre-step processing and lasts while the driver drains,
 * closes, or checkpoints turns. Disposal removes the agent from its registry;
 * it is not a third observable status.
 */
export type AgentStatus = 'idle' | 'running'

'agent/status'(this: Scoped&lt;Agent&gt;, payload: { agent: Agent; status: AgentStatus }): void</code></pre><pre class="mermaid">flowchart LR&lt;br/&gt;I["idle"] --&gt;|"唤醒输入"| R["running（drain 区间，可跨多回合）"]&lt;br/&gt;R --&gt;|"drain 完"| I&lt;br/&gt;D["dispose()"] -.->|"从注册表移除，非第三种状态"| X["不可观察"]</pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },

  "layer-3": {
    title: "第 3 层 · 作用域：每 agent 一套注册",
    html: `<p>每个 agent 自带一个 <code>ctx</code>——一个 Cordis context，但在 scope 体系里它被打上了「属于这个 agent」的标签。通过这个 ctx 注册的任何东西（工具、提示词段、监听器、子插件）自动获得两条性质：<b>scope-visible</b>（只有这个 agent 的视图和事件派发里看得到）和 <b>scope-lifetime</b>（agent 销毁时随 fiber 一起撤销，销毁后再注册会被拒）。</p><p>另外每个 <code>Agent.ctx</code> 上有一个 own property <code>agent</code> 指回自己；普通 context 上注册表预置了一个返回 undefined 的访问器，所以插件代码读 <code>ctx.agent</code> 不会撞上 Cordis 的 unknown-property 异常。但注意注释里的提醒：这只是 DX 便利，core 包选层用的是 <code>scopeOf()</code>，不读这个字段。</p><pre><code>declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * The agent association installed as an own property on \`Agent.ctx\`,
     * or \`undefined\` on a plain context. Contexts derived from \`Agent.ctx\`
     * inherit the association; … this field is DX context rather
     * than the scope resolver.
     */
    agent?: Agent
  }
}

// AgentRegistry 构造器里：
ctx.accessor('agent', { get: () =&gt; undefined })</code></pre><p class="src">出处：packages/core/agent/src/index.ts</p>`
  },

  "layer-4": {
    title: "第 4 层 · 遮蔽与过滤",
    html: `<p>作用域是<b>扁平</b>的：只有「全局」和「这个 agent 自己」两层在起作用（链上的祖先层参与继承，但不向下传递）。两条规则决定一个 agent 最终看到什么：① 它自己注册的同名东西<b>遮蔽</b>全局的；② <code>restrict</code> 按交集过滤它<b>继承来的</b>全局工具集。</p><p>工具注册表的 <code>view()</code> 把这两条规则实现得很直白：先把继承面合并出来（近处覆盖远处），用链上所有限制逐个 admit，最后把 scope 自己这层盖在过滤结果之外——自己注册的东西既遮蔽别人、又不受自己的过滤器约束。这条豁免不是疏漏：子 agent 的能力过滤器必须保留它自己赖以答复的工具。</p><p>作用域之间互不影响：A 遮蔽了全局的 write，B 看到的还是原版；A restrict 掉了 web_search，B 照用。每个 agent 的 prompt 组装和执行解析读的是同一个 view，所以「宣告的」和「能调的」永远一致。</p><pre><code>// packages/core/tools/src/index.ts — ToolRuntime.view()
const inherited = new Map&lt;string, ToolDefinition&gt;(this.layers.global.tools.entries())
for (const layer of layers) {
  if (layer === own) continue
  for (const [name, definition] of layer.tools.entries()) inherited.set(name, definition)
}
for (const [name, definition] of inherited) {
  // Restrictions intersect across the whole chain.
  if (layers.every(layer =&gt; layer.admits(name))) visible.set(name, definition)
}
// The scope's own registrations last, shadowing an inherited name and
// outside the filter above.
if (own !== undefined) {
  for (const [name, definition] of own.tools.entries()) visible.set(name, definition)
}</code></pre><pre class="mermaid">flowchart TD&lt;br/&gt;G["全局注册"] --&gt; V["该 agent 可见集"]&lt;br/&gt;S["agent 自己的 scoped 注册"] --&gt;|"遮蔽同名"| V&lt;br/&gt;R["restrict allow/deny"] -.->|"只过滤继承面"| V</pre><p class="src">出处：packages/core/tools/src/index.ts（view 实现）；机制归属 packages/core/scope</p>`
  },

  "layer-5": {
    title: "第 5 层 · 所有权与 setup",
    html: `<p>销毁是一种<b>能力</b>，不是人人可调的方法：<code>create()</code>/<code>resume()</code> 返回的 <code>AgentHandle</code> 上才有 <code>dispose()</code>，谁持有句柄谁才能拆。<code>ctx.agents.get(id)</code> 拿到的裸 Agent 没有它。结构性 owner 也算数：agent 的作用域世界依赖工厂 provider 的服务，provider 卸载时会停掉并 drain 它造出的每个句柄。</p><p><code>setup</code> 回调占的是创建过程中一个特殊窗口：scope 和 agent 对象<b>已经存在</b>，但还<b>没发布</b>——注册表里没有它，任何观察者都看不到。在这个窗口里组合作用域世界（注册 scoped 工具、提示词段、restrict、监听器），可以保证「别人第一次看到 agent 时它就是配置完整的」。setup 抛错、commit 抛错或 owner 被销毁都会回滚，两个 id 都不发布。</p><p>窗口的纪律是「只组合，不驱动」：setup 拿到的是完整的 scoped context、是可信的同进程代码，所以这是契约而不是运行时限制——但你在里面发消息驱动 agent 就是违反契约，驱动要等 create 返回之后。</p><pre><code>export interface AgentHandle {
  agent: Agent
  dispose(): Promise&lt;void&gt;
}

/**
 * Compose an unpublished Agent scope and optionally return its publication commit.
 */
export type AgentSetup = (
  agentCtx: Context,
) =&gt; AgentSetupCommit | Promise&lt;AgentSetupCommit | void&gt; | void</code></pre><pre class="mermaid">flowchart LR&lt;br/&gt;C["create()"] --&gt; M["铸 agentCtx（未发布）"]&lt;br/&gt;M --&gt; S["await setup：只注册"]&lt;br/&gt;S --&gt; CM["commit() 校验"]&lt;br/&gt;CM --&gt; P["发布 + 启动 loop"]&lt;br/&gt;H["handle.dispose()"] -.->|"持有者专属"| X["停 loop、注销、收作用域"]</pre><p class="src">出处：packages/core/agent/src/index.ts</p>`
  },

  "term-AgentHandle": {
    title: "术语 · AgentHandle",
    html: `<p><code>create()</code> / <code>resume()</code> 的返回值：agent 本体加一个 <code>dispose()</code>。把「操作权」和「销毁权」分开是刻意的——<code>ctx.agents.get(id)</code> 给所有人的是裸 Agent（能发消息、能读状态），而 dispose 只交给创建它的那个消费者。想拆别人的 agent？拿不到句柄就拆不了。</p><p>dispose 的语义是完整收尸：停 loop、等它退出、从注册表注销、从 store 移除 session、最后才展开销毁它的作用域世界（scoped 注册随之撤销）。顺序有讲究——先停驱动再拆作用域，否则驱动还在跑时工具就消失了。</p><p>还有一层结构性所有权：agent 依赖工厂 provider 的服务，所以 provider 卸载时会停掉并 drain 它造出的每一个活句柄——能力模型之外，依赖关系本身也是 owner。配置创建的 agent（loop 自己启动的那些）归 loop fiber 所有，从不需要句柄。</p><pre><code>/**
 * An owned agent plus its disposer, returned by \`create\` / \`resume\`.
 * The disposer is a CAPABILITY: among consumers, only the holder can tear
 * this agent down. The registered factory provider is also a structural
 * owner because the scoped agent depends on that provider's service API;
 * provider unload stops and drains every live handle it made.
 */
export interface AgentHandle {
  agent: Agent
  dispose(): Promise&lt;void&gt;
}</code></pre><p class="src">出处：packages/core/agent/src/index.ts</p>`
  },

  "term-AgentStatus": {
    title: "术语 · AgentStatus",
    html: `<p>两个字面量，但语义比看起来窄。<code>idle</code> = 没有任何驱动在跑；<code>running</code> = 从唤醒输入开始可取消的 pre-step 处理起，覆盖驱动 drain、关闭、检查点回合的整个区间。</p><p>关键是 running 描述的是「驱动宽的 drain 区间」，<b>可能跨多个连续回合</b>：一个回合结束、inbox 里还有排队的下一个回合时，状态根本不会落回 idle。所以不能用 <code>status === 'running'</code> 推断「我那条消息的回合还开着」——它不识别任何具体消息的落点。要等「我提交的东西处理完了」，得看 inbox 事件或回合事件，不是 status。</p><p>销毁不是第三态：dispose 把 agent 从注册表移除，移除之后不存在「可观察的 disposed」——生命周期的那条边由 <code>agent/disposed</code> 事件表达。</p><pre><code>/**
 * An agent's lifecycle state, emitted on every transition as \`agent/status\`:
 * \`idle\` means no driver is active; \`running\` begins when waking input starts
 * cancellable pre-step processing and lasts while the driver drains,
 * closes, or checkpoints turns. Disposal removes the agent from its registry;
 * it is not a third observable status.
 */
export type AgentStatus = 'idle' | 'running'</code></pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },

  "term-scope key": {
    title: "术语 · scope key",
    html: `<p>作用域的身份就是一个 <b>object</b>——不是字符串 id，不是名字。比较方式是对象身份（===），WeakMap 拿它当键。这个设计让 scope 无法被伪造或碰撞：你不能「猜」出别人的 scope key，必须真的持有那个对象。</p><p>惯例上「活着的 agent 是它自己 scope 的 key」：<code>scopeTarget(agent, agent)</code> 里第一个 agent 是 scope key、第二个是事件主体。key 之间可以有一条父链（<code>bindScopeParent</code>，带环检测），父子关系同时驱动两个方向：注册视图沿链<b>向下</b>继承（子 scope 看见祖先的层），事件准入沿链<b>向上</b>扩展（挂在祖先上的监听器能收到发给后代 key 的事件）。</p><p><code>Scoped&lt;T&gt;</code> 是派发用的路由载体：一个只带品牌标记的空对象，<b>不暴露主体的方法</b>——它只回答「这个事件属于哪个 scope」，主体本身由事件 payload 携带。</p><pre><code>/** An opaque, identity-compared scope key. */
export type ScopeKey = object

/**
 * A routing-only event receiver built by \`scopeTarget\`. The type
 * parameter records the subject type for dispatch checking; the carrier does
 * not expose the subject's properties. Event payloads carry the real subject.
 */
export type Scoped&lt;T extends object&gt; = object &amp; { readonly [ScopedBrand]: T }</code></pre><p class="src">出处：packages/core/scope/src/index.ts</p>`
  },

  "term-agent.ctx": {
    title: "术语 · agent.ctx",
    html: `<p>agent 的作用域 context：插件往「只属于这个 agent」的世界注册东西时的入口。经它注册的一切自动获得双重属性——scope-visible（只出现在这个 agent 的工具视图、提示词组装、事件派发里）和 scope-lifetime（销毁时随 fiber 撤销，销毁后再注册直接拒绝）。</p><p>它也是事件过滤的锚点：挂在 agent.ctx 上的监听器参与该作用域的过滤派发——这个 agent 的 <code>agent/status</code>、<code>tools/pre-execute</code> 它能收到，别的 agent 的收不到。想全局监听就用普通 context 注册。</p><p>注意注册是 effect：<code>ctx.effect()</code>/<code>register()</code> 返回销毁器，Cordis 在 fiber 卸载时按序自动调用，所以「agent 死了它的 scoped 工具还活着」这种泄漏在结构上不可能发生。</p><pre><code>/** Agent-scoped context; its contributions are agent-local, unwind on
 *  disposal, and reject registration afterward. */
readonly ctx: Context</code></pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },

  "term-scoped dispatch": {
    title: "术语 · scoped dispatch",
    html: `<p>「关于某个 agent 的活动」的事件（agent/status、agent/pre-step、tools/pre-execute……）都用那个 agent 的 carrier 派发，于是挂在该 agent 作用域里的监听器只收到<b>它</b>的事件；而「关于注册表本身」的事件（比如 tools/change：工具被加了）刻意不过滤——全局变化关乎每个 agent 的下一次组装，scoped 监听器也该看到全部。</p><p>实现上是「融合派发」：<code>agentEvents()</code> 把 scope 载体（thisArg）和 payload 里的 agent 主体焊在一起——<code>fused()</code> 展开 payload 后再强制盖上 <code>agent</code> 字段，所以「scope key 说是 A、payload 里却是 B」这种分叉在结构上造不出来。载体重建是免费的（无状态路由对象），但 loop 驱动这种热路径在构造器里建一次复用，省掉每次派发的分配。</p><p>emit 还有一个细节：Cordis 原生 emit 用 Array.map 调回调，一个同步抛异常会饿死后面的监听器。agent 通知是非否决的，所以这里自己解析过滤后的回调集，逐个 try/catch 容纳失败——一个监听器炸了不影响别人，也不否决生命周期推进。</p><pre><code>export function agentCarrier(agent: Agent): Scoped&lt;Agent&gt; {
  return scopeTarget(agent, agent)
}

export function agentEvents(ctx: Context, agent: Agent, carrier: Scoped&lt;Agent&gt; = agentCarrier(agent)): AgentEventDispatch {
  const fused = &lt;K extends AgentSubjectEvent&gt;(payload: PayloadRest&lt;K&gt;): PayloadOf&lt;K&gt; =&gt;
    // The spread comes first, so a payload that happens to carry an
    // \`agent\` field can never override the injected subject.
    ({ ...payload, agent } as PayloadOf&lt;K&gt;)
  // …emit / serial / waterfall 都以 carrier 为 thisArg 派发
}</code></pre><pre class="mermaid">flowchart LR&lt;br/&gt;E["agentEvents.emit/waterfall"] --&gt; C["carrier = scopeTarget(agent, agent)"]&lt;br/&gt;C --&gt; L1["该 agent 的 scoped 监听器 ✓"]&lt;br/&gt;C --&gt; L3["全局监听器 ✓"]&lt;br/&gt;C -.->|"收不到"| L2["别的 agent 的监听器 ✗"]</pre><p class="src">出处：packages/core/agent/src/dispatch.ts</p>`
  },

  "term-setup window": {
    title: "术语 · setup window",
    html: `<p>创建事务里的一个窗口：工厂铸好 <code>agentCtx</code> 之后、把 session 和 agent 插入注册表并对外宣布<b>之前</b>，先 await 你给的 <code>setup</code> 回调。窗口内的一切注册（scoped 工具、提示词段、restrict、监听器、await 的子插件）都保证先于 <code>session/created</code>、<code>agent/created</code>、<code>agent/session-start</code> 和第一次 prompt 组装存在——观察者永远看不到配置了一半的世界。</p><p>setup 还可以返回一个 <code>AgentSetupCommit</code>：工厂等所有 setup 的 await 落定后、发布前的那一刻同步调它的 <code>commit()</code>。这是给「可变供给」留的再校验点——setup 期间准备的东西如果到发布边界已经不成立，commit 抛错即可让整个创建回滚，两个 id 都不发布。</p><p>纪律就一条：setup 组合世界，<b>不驱动</b> agent。它拿到完整 scoped context、是可信同进程代码，所以靠契约而非运行时限制——在里面 send 消息驱动 agent 属于违约，驱动要等 create 返回之后。</p><pre><code>/**
 * Compose an unpublished Agent scope and optionally return its publication commit.
 * @param agentCtx - unpublished Agent scope.
 * @returns an optional synchronous commit invoked after setup awaits settle
 *   and immediately before publication.
 */
export type AgentSetup = (
  agentCtx: Context,
) =&gt; AgentSetupCommit | Promise&lt;AgentSetupCommit | void&gt; | void

export interface AgentSetupCommit {
  /** Validate and commit the prepared setup immediately before publication.
   *  @throws when publication must roll the unpublished Agent back. */
  commit(): void
}</code></pre><pre class="mermaid">flowchart LR&lt;br/&gt;M["铸 agentCtx（未发布）"] --&gt; S["await setup：只注册"]&lt;br/&gt;S --&gt; C["commit() 发布前校验"]&lt;br/&gt;C --&gt; P["插入注册表 + 宣布 + 启动 loop"]&lt;br/&gt;S -.->|"抛错 / commit 抛错 / owner 销毁"| R["回滚，不发布任何 id"]</pre><p class="src">出处：packages/core/agent/src/index.ts</p>`
  },

  "term-lineage": {
    title: "术语 · lineage",
    html: `<p>父子关系在系统里是<b>纯数据</b>：session 创建元数据里的 <code>parentSession</code>（fork 自谁）、<code>delegationDepth</code>（递归预算），加上运行时的 <code>AgentOptions.subagentDepth</code>。它们回答「这个 agent 从哪来、还能再派生几层」，用于预算核算和审计展示。</p><p>关键的一句是「<b>从不影响可见性</b>」：lineage 不参与 scope 解析。子 agent 看到什么工具，取决于它自己 scope 的注册和它继承的链，而不是「它爸是谁」。把谱系和权限混在一起是常见的安全反模式（「儿子自动继承爸爸的权力」），这里刻意把两者切开——谱系是事实记录，权限是 scope 的事。</p><p>深度本身也防绕过：<code>delegationDepthOf</code> 取持久化 session 头和运行时选项的<b>较大者</b>——resume 一个子 agent 时带着全新选项回来，若从零计数就能装成顶层 agent 继续无限制派生；头里的值在 session 边界校验过且单调，运行时只能加深不能变浅。</p><pre><code>declare module '@deepseek-ai/dsh-agent' {
  interface AgentOptions {
    /** Delegation depth: zero for a top-level agent and parent depth + 1 for a child. */
    subagentDepth?: number
  }
}

export function delegationDepthOf(agent: Agent): number {
  const runtime = agent.options.subagentDepth
  // …（校验非负安全整数）
  // The header value was validated at the session boundary.
  return Math.max(agent.session.header.delegationDepth ?? 0, runtime ?? 0)
}</code></pre><p class="src">出处：packages/subagent/subagent/src/depth.ts（meta 字段见 packages/core/agent/src/index.ts 的 CreateAgentOptions）</p>`
  },

  "row-followup(msg)": {
    title: "方法 · followup(msg)",
    html: `<p>排一个<b>普通回合</b>并唤醒驱动：这条消息会成为它自己那个回合里唯一的普通消息。它是「用户又发来一句话」这种场景的标准入口——语义上是「追加一轮对话」，不是「往当前步骤里插嘴」。</p><p>返回值是 void——不给你任何「这次提交的句柄」。消息自己的 <code>MessageId</code> 标识的是它在 inbox 里的生命周期：插入（<code>agent/inbox/inserted</code>）、被回合认领（<code>claimed</code>）、被丢弃（<code>discarded</code>），而不是后续的模型输出。想知道「这句话的回合跑完没」，得订阅这些事件或回合事件，followup 本身不承诺可追踪的结果。</p><pre><code>/**
 * Queue an ordinary follow-up turn and wake the driver. The item becomes the
 * sole ordinary message of its own turn.
 * @param message - identified prompt content and the source that supplied it.
 */
followup(message: UserMessage): void

// inbox 侧（packages/core/agent/src/inbox.ts）：
/** Append one message to a pending list and durably record the insertion. */
append(target: InboxTarget, message: UserMessage): void {
  this.splice(target, this.state[target].length, 0, [message])
}</code></pre><p class="src">出处：packages/core/agent/src/runtime-types.ts；packages/core/agent/src/inbox.ts</p>`
  },

  "row-steer(msg)": {
    title: "方法 · steer(msg)",
    html: `<p>给「最近的 step」提交 steering。两种时态：agent 空闲时，steer 直接开一个回合（steering 本身就是唤醒输入）；运行中时，它不打断当前步骤，而是在<b>下一个 step 边界</b>被消费——模型正在生成的那一发给不了，下一发请求会带上它。</p><p>边界情况要心里有数：如果下一步被 pre-step 监听器拒绝，steering 不会被丢掉，而是留在 inbox 里等下一次唤醒；但 cancel 或 dispose 可以把它当 pending 工作清掉。所以 steering 是「尽量送达的纠偏」，不是「保证送达的命令」——要可靠的打断请用 cancel。</p><pre><code>/**
 * Submit steering for the nearest step. An idle driver starts a turn;
 * a running driver consumes it at its next step boundary.
 * A rejected step leaves steering parked in the inbox until the next
 * wake; cancellation or disposal may discard pending steering.
 * @param message - identified steering content and the source that supplied it.
 */
steer(message: UserMessage): void</code></pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },

  "row-inject(msg)": {
    title: "方法 · inject(msg)",
    html: `<p>排队一份「给下一次 pre-step 的模型可见上下文」，并且<b>不唤醒</b>驱动。这是它和 followup/steer 的本质区别：inject 是纯投递——如果 agent 闲着，消息就静静躺在 inbox 里，直到某个别的东西（followup、steer、wakeup 的 send）把驱动叫醒。</p><p>时序上有一个明确的「可能错过」语义：运行中的驱动在最近一个 step 边界认领它，但如果那次请求的 pre-step <b>已经认领过它那一批</b>，你的 inject 就赶不上这趟，只能等下一批。换句话说 inject 提供的是「尽早并入上下文」，不保证并入哪一次具体请求。取消或销毁同样可能丢弃还没被认领的注入。</p><p>典型用途是 <code>agent/session-start</code> 监听器给新会话播种上下文（事件文档里就是这么建议的）：会话刚起、还没人说话时先注入背景，第一句话到来时它自然被带进请求。</p><pre><code>/**
 * Queue model-facing context for the next pre-step without waking the
 * driver. A running driver claims it at the nearest later step boundary;
 * idle drivers leave it pending until follow-up or steering
 * wakes them. It may miss a request whose pre-step already claimed its
 * batch. Cancellation or disposal may discard pending context.
 */
inject(message: UserMessage): void</code></pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },

  "row-send(msg, target, wakeup)": {
    title: "方法 · send(msg, target, wakeup)",
    html: `<p>统一入口：followup / steer / inject 都是它的特化。<code>target</code> 选投递到哪条队列——<code>'next-turn'</code>（回合队列，排一个将来的回合）或 <code>'next-step'</code>（下一步队列，在最近的 step 边界被认领）；<code>wakeup</code> 决定这次投递是否允许唤醒驱动。三个便利方法无非是这两个旋钮的预设组合。</p><p>最有意思的是取消收敛语义：<b>在活跃取消之后</b>提交的唤醒不会立刻跑，而是排队到下一回合——被中止的活动要先收敛回 idle，新工作才开跑；而如果取消原因是 <code>disposed</code>，唤醒干脆停着不动。另一个 latch：已经 idle 时提交的唤醒一定会开出它那个回合边界，哪怕消息在驱动认领前就被清掉——唤醒是记账过的事实，不随消息消失而撤回。</p><pre><code>/** One of the two ordered pending-message lists owned by an agent. */
export type InboxTarget = 'next-turn' | 'next-step'

/**
 * Route identified input to an inbox boundary and optionally wake the driver.
 * Waking input submitted after active cancellation is queued for the next
 * turn and runs when the aborted activity converges to idle; a \`disposed\`
 * cancel leaves it parked.
 */
send(message: UserMessage, target: InboxTarget, wakeup: boolean): void</code></pre><pre class="mermaid">flowchart TD&lt;br/&gt;S["send(msg, target, wakeup)"] --&gt; T{"target"}&lt;br/&gt;T --&gt;|"next-turn"| Q1["回合队列：新回合"]&lt;br/&gt;T --&gt;|"next-step"| Q2["下一步队列：step 边界认领"]&lt;br/&gt;S --&gt; W{"wakeup"}&lt;br/&gt;W --&gt;|"true"| RUN["唤醒驱动（取消后则排队等收敛）"]&lt;br/&gt;W --&gt;|"false"| STAY["留在 inbox 等别人唤醒"]</pre><p class="src">出处：packages/core/agent/src/runtime-types.ts；packages/core/agent/src/types.ts</p>`
  },

  "row-cancel(cause, opts)": {
    title: "方法 · cancel(cause, opts)",
    html: `<p>取消做两件事：清空排队与 steering 工作（除非 <code>keepInbox</code>），并中止当前回合或回合间任务。<code>cause</code> 是「调用方意图」的稳定标识，会被活跃操作的 signal 带着走——同一活动上<b>首个 cause 生效</b>，后来者不改写，这样审计日志里看到的就是真正先下手的那个原因。</p><p><code>keepInbox</code> 的语义很具体：当前回合照样中止，但没开始的、pending 的工作留下来给以后的回合用，且不记那条 canceled 的 inbox splice——「停下手头这个，别烧掉队列」。不带它就是全清：队列、steering、当前活动一起终结。</p><p>没有活跃活动时 cancel 是 no-op，而且<b>不会</b>给未来的工作「预装」取消——它不是状态开关，是对当前活动的一次性动作。想阻止某 agent 以后跑任何东西，得从输入侧（不投递）或销毁侧（dispose）入手。</p><pre><code>export interface CancelOptions {
  /**
   * Preserve queued and steering inbox items instead of discarding them. The
   * active turn is still aborted, but un-started and pending work survives for a
   * later turn and no canceled inbox splice is logged.
   */
  keepInbox?: boolean | undefined
}

/**
 * Clear queued and steering work — unless \`keepInbox\` — and abort the active
 * turn or between-turn task. The first cause wins for that activity. With no
 * active activity, cancellation is a no-op and does not arm later work.
 */
cancel(cause: AgentCancelCause, options?: CancelOptions): void</code></pre><pre class="mermaid">flowchart LR&lt;br/&gt;C["cancel(cause, opts)"] --&gt; A["中止当前回合/任务（首个 cause 生效）"]&lt;br/&gt;C --&gt; Q{"keepInbox?"}&lt;br/&gt;Q --&gt;|"否（默认）"| D["丢弃排队 + steering，记 canceled splice"]&lt;br/&gt;Q --&gt;|"是"| K["pending 保留给以后的回合"]</pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },

  "row-whenIdle()": {
    title: "方法 · whenIdle()",
    html: `<p>返回一个 promise，在整个 agent 达到静止时兑现：没有活跃驱动、也没有维护任务。它还会「跟随」——你等的那个驱动退休前又启动了替代工作，whenIdle 会把替代工作也等进去。</p><p>最重要的限制：它观察的是「<b>整个 agent</b>」，不识别任何一条具体消息的落点。别人在你等待期间又 followup 了一条，你的 whenIdle 会连那个新回合一起等。所以它是编排原语（「等这个 agent 彻底消停」），不是请求-响应机制（「等我问的那句话答完」）。后者要订阅回合或 inbox 事件自己关联 MessageId。</p><pre><code>/**
 * Resolve after the current whole-agent activity reaches quiescence. This
 * follows replacement work started before the observed driver retires,
 * but does not identify the settlement of any particular message.
 * @returns fulfillment after no active driver or maintenance task remains.
 */
whenIdle(): Promise&lt;void&gt;</code></pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },

  "row-runMaintenance(task)": {
    title: "方法 · runMaintenance(task)",
    html: `<p>在 idle 相位跑一个<b>非回合</b>的维护任务（比如压缩历史、整理记忆）：任务在同步意义上「抢到」idle 相位后立即开始，之后到达的唤醒输入留在 inbox 里等任务 settle 才放行，而对外 status 保持 <code>idle</code>——维护不算「运行中」。</p><p>抢不到就同步抛：回合驱动或另一个维护任务正占着 agent 时，调用直接 throw，不会排队等待——「维护只在真空闲时发生」是被强制的不变式，不是尽力而为。任务拿到一个 signal，<code>cancel</code> 会中止它；<code>whenIdle()</code> 既跟随任务本身、也跟随任务身后被释放的唤醒工作。任务 promise 的兑现/拒绝原样透传给调用者。</p><pre><code>/**
 * Run one non-turn maintenance task from the true idle phase. The task starts
 * synchronously after claiming that phase; later waking input remains in the
 * inbox until the task settles, while public status stays \`idle\`.
 * \`whenIdle()\` follows both the task and any waking work released behind it.
 * @param task - operation whose fulfillment or rejection is preserved, with a
 *   signal aborted by \`cancel\`.
 * @throws synchronously when turn-driving or another maintenance task already owns the agent.
 * @returns the task promise.
 */
runMaintenance&lt;T&gt;(task: (signal: AbortSignal) =&gt; Promise&lt;T&gt;): Promise&lt;T&gt;</code></pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },

  "row-ctx": {
    title: "字段 · ctx",
    html: `<p>agent 的作用域 context，本页「作用域」主题的实体。经它注册的东西——scoped 工具、提示词段、监听器、restrict——获得双重属性：scope-visible（只有这个 agent 的视图与派发里可见）加 scope-lifetime（销毁时随 fiber 自动撤销）。</p><p>生命周期是硬的：agent 销毁后这个 context 拒绝再注册（Cordis 的 fiber 已卸载，effect 落不了地）。所以「往一个已死 agent 上挂东西」不是静默无效，而是显式失败——配置错误要响，不要吞。</p><p>它也是两个世界的桥：<code>agent.ctx</code> 上有个 own property <code>agent</code> 指回 agent 本身（普通 context 读 <code>ctx.agent</code> 得到预置的 undefined），而 scope 体系以 agent 对象为 key——从 ctx 到 agent、从 agent 到 scope 都能走通。</p><pre><code>/** Agent-scoped context; its contributions are agent-local, unwind on
 *  disposal, and reject registration afterward. */
readonly ctx: Context</code></pre><p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },
};

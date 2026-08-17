window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['agent-loop'] = {
  "layer-0": {
    title: "它是循环",
    html: `<p>agent-loop 的核心就是一个状态机加一个 while 循环：<code>kick()</code> 反复调 <code>turn()</code>；<code>turn()</code> 返回 true 说明收件箱里还有排队的输入，立刻开下一个回合，返回 false 才停。</p>
<p>它自己不产生任何内容：问模型靠 <code>ctx.llm</code>，组装提示词靠 <code>systemPrompt</code>，执行工具靠 <code>tools</code>，记账靠 <code>session</code>。它只负责「什么时候驱动谁、什么时候停」。</p>
<p>注意错误处理的位置：catch 里什么都不做，注释写明「已报告的失败和取消都在驱动边界内收住」——错误已经在 <code>agent/error</code> 事件里报告过了，不会炸到调用方。finally 里把 phase 拨回 idle，期间被闩住的唤醒（wakeRequested）在这里重放：有人在你收尾时又发了消息，循环马上再转起来。</p>
<pre><code>private async kick(): Promise&lt;void&gt; {
  try {
    while (await this.turn()) {}
  } catch (_error) {
    // Reported failures and cancellation are contained at the driver boundary.
  } finally {
    if (this.phase.kind === 'running') {
      const { turn, wakeRequested } = this.phase
      this.setPhase({ kind: 'idle', lastTurn: turn })
      if (wakeRequested &amp;&amp; this.inbox.hasPending) this.wakeDriver()
    }
  }
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.kick）</p>`
  },
  "layer-1": {
    title: "两个词：turn 与 step",
    html: `<p><b>step</b> 是最小工作单位：一次模型请求 + 它引发的工具执行。<b>turn</b> 是一次「排水」：从认领输入开，到「模型不要工具、收件箱下一步队列也空了」才关。一个 turn 可以有零到多个 step。</p>
<p>看代码里的 <code>while (true)</code>：每圈先 <code>preStep</code> 认领输入并过 <code>agent/pre-step</code> 瀑布；被拒（reject）就直接以 <code>blocked</code> 收尾；否则写 <code>step/start</code>、执行 step、finally 里写 <code>step/end</code>。step 做完后若已有结局且收件箱空了，先过 <code>turn-stopping</code> 检查点再 break。</p>
<p>两个边界情况值得记住：<b>空第一步</b>——唤醒消息被撤回或 enter 被改写成空，回合照样开关（事实要入账），但不花一次模型调用；<b>max-tokens 粘性</b>——一旦某步顶到输出上限，后面步骤的正常完成不能把回合结局「降级」回 completed。</p>
<pre><code>const turn = phase.turn + 1
this.session.append('turn/start', { turn })
// …
while (true) {
  const step = phase.step + 1
  const decision = await this.preStep(target, { turn, step })
  if (decision.kind === 'reject') { turnEnds = { kind: 'blocked' }; return false }
  // 首个 step 被改成空：回合照关，但不花模型调用
  if (phase.step === 0 &amp;&amp; decision.messages.length === 0) {
    turnEnds = { kind: 'completed' }
    return false
  }
  this.session.append('step/start', { turn, step })
  // …执行 step，finally 里 append('step/end')…
  if (turnEnds &amp;&amp; this.inbox.nextStep.length === 0) break
  target = 'next-step'
}
// finally：
this.session.append('turn/end', { turn, reason: turnEnds! })</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.turn）</p>`
  },
  "layer-2": {
    title: "一个 step 的固定顺序",
    html: `<p>一个 step 内部顺序固定：<code>deriveMessages()</code> 从日志派生历史 → <code>buildRequest</code> 组装请求（过 <code>agent/request</code> 瀑布）→ <code>llm/stream</code> 收流，<b>每个 chunk 先入账再拼接</b> → BlockAssembler 拼成完整的 assistant 消息入账。</p>
<p>然后看消息里有没有 tool-call block：没有就返回 <code>completed</code>，这个 step 结束；有就交给 <code>executeToolCalls</code> 调度执行。执行了工具意味着模型「欠」一次新请求——step 返回 <code>null</code>，turn 的 while 循环因此再走一圈，把工具结果喂回模型。</p>
<p>注意收流循环里反复出现的 <code>signal.throwIfAborted()</code>：取消信号（用户按停、回合被 dispose）随时可能来，每个 await 点之后都重新检查，保证取消语义是即时的而不是「等这步跑完再说」。</p>
<pre><code>while (true) {
  const { request, preparedCall } = await this.buildRequest(
    turn, step, assembly.tools, system, this.session.deriveMessages(), signal,
  )
  const assembler = new BlockAssembler()
  const stream = preparedCall?.stream(request) ?? this.loopCtx.llm.stream(request)
  for await (const chunk of stream) {
    signal.throwIfAborted()
    chunkSeqs.push(this.session.append('assistant/chunk', { turn, step, chunk }).seq)
    assembler.push(chunk)
  }
  // …流以 error/aborted 收尾 → 走 agent/request-error 瀑布，retry 则 continue…
  this.session.append('assistant/message', { turn, step, message, /* … */ })
  const toolCalls = message.content.filter(block =&gt; block.type === 'tool-call')
  if (toolCalls.length === 0) return { kind: 'completed' }
  const { concluded } = await executeToolCalls(/* … */)
  return concluded ? { kind: 'completed' } : null
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.step）</p>
<pre class="mermaid">flowchart LR
  A["derive 派生历史"] --&gt; B["buildRequest&lt;br/&gt;过 agent/request"]
  B --&gt; C["llm/stream 收流&lt;br/&gt;chunk 逐条入账"]
  C --&gt; D{"有 tool-call？"}
  D --&gt;|"有"| E["executeToolCalls&lt;br/&gt;结果入账"]
  E --&gt;|"返回 null：还欠一次请求"| A
  D --&gt;|"没有"| F["completed&lt;br/&gt;step 结束"]</pre>`
  },
  "layer-3": {
    title: "waterfall、serial、emit 三种派发",
    html: `<p>三种派发模式对应三种意图。<b>waterfall</b> 是环绕中间件：监听器拿到 <code>next()</code>，调它 = 委托给下一层（最终是循环给的默认值），不调 = 短路接管。所有「决定 / 改写」型拦截点都是它：pre-step、request、request-error、tools 全家。</p>
<p><b>serial</b> 是按序执行的通知链：没有 <code>next()</code>，监听器挨个跑完。turn-stopping 用它——收尾检查只需要「挨个问一圈」，不需要谁改返回值。</p>
<p><b>emit</b> 是喊话：发了就走，监听器同步抛异常或异步 reject 都只记日志，绝不影响主流程。agent/status、session/event 用它。</p>
<p>为什么反复强调 <code>next()</code>？这是最常见的坑：瀑布里一个监听器既不调 <code>next()</code> 又不返回有效决定，整条链就被它静默吞掉了——后面所有监听器和默认值都不会执行。</p>
<pre><code>// waterfall：决定模型看到什么（agent.ts）
const decision = await this.dispatch.waterfall(
  'agent/pre-step', { messages: claimed, ...position, signal },
  () =&gt; Promise.resolve({ kind: 'enter', messages: /* … */ }),  // 链尾默认值
)

// serial：收尾检查点，没有 next（agent.ts）
await this.dispatch.serial('agent/turn-stopping', { turn, signal })

// 派发器内部（dispatch.ts）：都落到 Cordis 的事件机制上
waterfall(name, payload, ...rest) {
  return ctx.waterfall(carrier, name, fused(payload), ...rest)
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts、packages/core/agent/src/dispatch.ts</p>
<pre class="mermaid">flowchart LR
  subgraph W["waterfall：可短路"]
    direction TB
    W1["监听器 1"] -->|"next()"| W2["监听器 2"] -->|"next()"| W3["循环给的默认值"]
  end
  subgraph S["serial：挨个通知"]
    direction TB
    S1["监听器 1"] --&gt; S2["监听器 2"] --&gt; S3["监听器 3"]
  end</pre>`
  },
  "layer-4": {
    title: "失败可以恢复",
    html: `<p>模型请求失败不立刻算回合失败。step 先把结构化失败——provider、failure（适配器边界归一化过的事实）、这次请求的 retryPolicy、取消信号——交给 <code>agent/request-error</code> 瀑布。</p>
<p>监听器做完修复（换凭证、退避、换路由）后返回 <code>{ kind: 'retry' }</code>，step 的 <code>while (true)</code> 就 continue 重发一次；没人接管（默认 undefined），才把 <code>LlmError</code> 抛上去，成为回合的结构化错误——这次尝试不会提交任何正常的 assistant 消息或工具副作用。</p>
<p>两个细节：retryPolicy 来自服务这次请求的那个 adapter 注册，且被冻结——监听器只能读策略，不能改；瀑布返回后紧跟一次 <code>throwIfAborted()</code>——如果修复期间用户取消了，取消优先，不会带着旧错误重试。</p>
<pre><code>if (finish.kind === 'error' || finish.kind === 'aborted') {
  const action = await this.dispatch.waterfall(
    'agent/request-error', {
      turn, step,
      provider: request.provider,
      failure: finish.failure,
      retryPolicy: preparedCall?.retryPolicy,
      signal,
    },
    () =&gt; Promise.resolve(undefined),   // 默认：没人接管
  )
  signal.throwIfAborted()
  if (action?.kind !== 'retry') {
    throw new LlmError(finish.failure.message, finish.failure.code, finish.failure)
  }
  continue   // 有人返回 retry：重发这次请求
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.step）</p>
<pre class="mermaid">flowchart LR
  A["请求失败&lt;br/&gt;error / aborted"] --&gt; B["agent/request-error 瀑布"]
  B --&gt; C{"有人返回 retry？"}
  C --&gt;|"是"| D["重发这次请求"]
  C --&gt;|"否（默认）"| E["抛 LlmError&lt;br/&gt;成为回合错误"]</pre>`
  },
  "term-turn": {
    title: "turn（回合）",
    html: `<p>一个 turn 是「一次被接纳输入的排水」：写 <code>turn/start</code> 开局，循环走 step，直到模型不欠回复、工具不欠结果、收件箱没有排队的下一步输入，写 <code>turn/end</code> 收尾。</p>
<p>收尾原因 <code>turnEnds</code> 是结构化的可机器读结局，不是一句日志：<code>completed</code>（正常结束）、<code>blocked</code>（被 pre-step 拒绝）、<code>max-tokens</code>（顶到输出上限，粘性）、<code>aborted</code>（被取消，带原因）、<code>error</code>（结构化失败）。</p>
<p><code>turn()</code> 返回布尔：收件箱还有货就 return true，驱动立刻开下一个回合。所以你连发三条消息会开<b>三个回合</b>，而不是一个——每条输入都有自己完整的开关边界和结局。</p>
<pre><code>const turn = phase.turn + 1
this.session.append('turn/start', { turn })
phase.turn = turn
// …while (true) 走 step…
} finally {
  // 每条退出路径都已给 turnEnds 赋值
  this.session.append('turn/end', { turn, reason: turnEnds! })
}
if (!this.inbox.hasPending) return false
phase.abort = new AbortController()
phase.wakeRequested = false
phase.step = 0
return true   // 还有排队输入 → 紧跟着开下一个 turn</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.turn）</p>
<pre class="mermaid">sequenceDiagram
  participant D as 驱动 kick()
  participant T as turn()
  participant S as session
  D-&gt;&gt;T: 开回合
  T-&gt;&gt;S: turn/start
  loop 零到多个 step
    T-&gt;&gt;S: step/start … step/end
  end
  T-&gt;&gt;S: turn/end（带结局）
  T--&gt;&gt;D: 收件箱还有货？true：再开一个</pre>`
  },
  "term-step": {
    title: "step（步）",
    html: `<p>step = 一次模型请求 + 它引发的工具执行，是 turn 的最小工作单位。<code>step/start</code> 和 <code>step/end</code> 一定成对入账——finally 保证，哪怕中间炸了边界也不缺。</p>
<p><code>step()</code> 的返回值决定 turn 要不要继续：<code>completed</code> = 模型没要工具，这个 turn 可以收尾了；<code>max-tokens</code> = 输出顶到上限（粘性，会传染整个 turn 的结局）；<code>null</code> = 执行了工具，模型还欠一次请求，turn 的 while 循环继续走下一步。</p>
<p>换句话说，「模型要调工具」不是结束，而是<b>欠了一笔债</b>：工具结果入账后必须再问一次模型，这笔债才算清。turn 的退出条件就是「没有任何欠债」。</p>
<pre><code>this.session.append('step/start', { turn, step })
phase.step = step
try {
  for (const message of decision.messages) {
    this.session.append('user/message', message, { surfaceOp: 'append' })
  }
  const stepEnd = await this.step(decision.assembly)
  // max-tokens 粘性：后续 completed 不降级结局
  if (turnEnds === null || turnEnds.kind !== 'max-tokens') turnEnds = stepEnd
} finally {
  this.session.append('step/end', { turn, step })
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.turn）</p>`
  },
  "term-claim": {
    title: "claim（认领）",
    html: `<p>claim 是 step 边界的原子动作：把 <code>next-step</code> 队列<b>整个</b>取走；如果这个边界同时要开新回合，再从 <code>next-turn</code> 队列取<b>一条</b>。取走的消息就是这一步要入账、要给模型看的输入。</p>
<p>为什么 next-turn 一次只取一条？因为一条排队的用户消息配得上一整个回合的开关边界；而 next-step 里攒的（工具返回的上下文、steer 进来的话）都属于当前回合，可以一批带走。</p>
<p>队列的每次变化都以 <code>agent/inbox/spliced</code> 事件写进 session 日志——重启后 Inbox 从日志重放这些 splice 恢复队列，所以「排队中的消息」崩溃也不丢。被认领的每条消息还会收到 <code>inbox/claimed</code> 通知，带上它归属的回合号。</p>
<pre><code>claim(target: InboxTarget, turn: number): UserMessage[] {
  const claimed = this.mutate('next-step', 0, this.nextStep.length, [], false)
  if (target === 'next-turn') {
    claimed.push(...this.mutate('next-turn', 0, 1, [], false))
  }
  for (const message of claimed) this.notifications.claimed(message, turn)
  return claimed
}</code></pre>
<p class="src">出处：packages/core/agent/src/inbox.ts（Inbox.claim）</p>`
  },
  "term-agent/pre-step": {
    title: "agent/pre-step",
    html: `<p>每个 step 开问模型之前的瀑布。payload 带着这一步刚认领到的消息，监听器可以<b>改写</b>（返回 enter 换一批消息进 step）或<b>拒绝</b>（reject，整个回合以 blocked 收尾）。</p>
<p>注意执行顺序：先组装好提示词（assembly）再过瀑布——监听器拒绝时，组装的开销已经花了，但模型调用还没花。默认实现（链尾）是 enter：消息原样进，可能再追加一条运行时上下文（当前时间、工作目录等）。</p>
<p>拒绝的代价有讲究：<b>首个</b> step 被拒会关一个没有花模型调用的 durable turn——回合的开关事件照写，结局是 blocked。「被拦下来了」也是一笔要入账的事实。</p>
<pre><code>const claimed = this.inbox.claim(target, position.turn)
const assembly = await this.loopCtx.systemPrompt.assemble(assembleContextFor(this, signal))
// …
const decision = await this.dispatch.waterfall(
  'agent/pre-step', { messages: claimed, ...position, signal },
  () =&gt; Promise.resolve({
    kind: 'enter',
    messages: context === undefined ? claimed : [...claimed, context],
  }),
)
return decision.kind === 'reject' ? decision : { ...decision, assembly }</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.preStep）</p>`
  },
  "term-agent/request-error": {
    title: "agent/request-error",
    html: `<p>请求失败后的恢复瀑布。payload 给全事实：哪个 provider 失败了、归一化的 <code>failure</code>（消息 + 错误码）、服务这次请求的 adapter 的冻结 retryPolicy、回合取消信号。</p>
<p>监听器只有两种合法做法：自己修好（换 key、等退避）然后返回 <code>{ kind: 'retry' }</code>——不调 next()，接管这条链；或者调 next() 委托给后面的监听器。链尾默认是 <code>undefined</code>：没人管，失败就成为回合错误。</p>
<p>它的管辖范围很窄：只管「模型请求失败」。工具执行失败不走这里（工具结果本身就是数据，模型能看到）；回合内其它异常直接结构化入账为 error 结局。</p>
<pre><code>// 事件声明（runtime-types.ts）：注意末尾的 next 参数
'agent/request-error'(
  this: Scoped&lt;Agent&gt;,
  payload: {
    agent: Agent; turn: number; step: number; provider: string
    failure: LlmFailure
    retryPolicy: ResolvedRetryPolicy | undefined
    signal: AbortSignal
  },
  next: () =&gt; Promise&lt;RequestErrorAction&gt;,
): Promise&lt;RequestErrorAction&gt;</code></pre>
<p class="src">出处：packages/core/agent/src/runtime-types.ts</p>`
  },
  "term-derive": {
    title: "derive（派生）",
    html: `<p>derive = 从 session 日志重新推导模型历史。每次发请求前，loop 调 <code>session.deriveMessages()</code>，而不是自己在内存里攒一份历史数组。</p>
<p>这就是「模型可见 ⟺ 已入账」的落地：没记进日志的东西模型永远看不到；记了的东西一定能重建出模型看到的视图。压缩（compaction）也是通过改写日志的 surface 标记来改变派生结果，而不是偷偷改某份内存副本——所以压缩后的历史同样可回放、可审计。</p>
<p>实现是增量缓存：每个 surface 节点只在第一次见到时投影一次，O(新节点)；发生 replace（压缩）时换代重建。返回的是冻结快照的新数组——消费方改不动日志，也不会被后续 append 影响自己手里那份。</p>
<pre><code>deriveMessages(): Message[] {
  const surface = this.surface
  const nodes = surface.nodes
  const generation = surface.replaceGeneration
  if (generation !== this.derivedGeneration) {
    this.derived = []          // surface 被 replace 改写过：整缓存重建
    this.derivedNodes = 0
    this.derivedGeneration = generation
  }
  for (const seq of nodes.slice(this.derivedNodes)) {
    const msg = this.deriveEventMessage(this.log[seq]!)
    if (msg) this.derived.push(msg)   // 空内容消息不进 transcript
  }
  this.derivedNodes = nodes.length
  return [...this.derived]   // 新数组 + 共享的冻结 Message
}</code></pre>
<p class="src">出处：packages/core/session/src/index.ts（Session.deriveMessages）</p>`
  },
  "row-agent/pre-step": {
    title: "事件 agent/pre-step（waterfall）",
    html: `<p>表格里「拒绝或空的首次 claim 会关一个没花 step 的 durable turn」对应 turn() 里的两个分支：<code>reject</code> → 结局 <code>blocked</code>；首个 step 的消息为空 → 结局 <code>completed</code>。两条路都在写任何 step 事件之前 return。</p>
<p>为什么回合照关？因为边界是事实：「用户发了消息、被拦下了」这件事发生了，回合的开/关必须入账，回放和审计才看得到这次拦截。缺的只是中间的 step——所以叫「没花 step 的 turn」。</p>
<p>对插件作者：pre-step 是「决定模型看到什么」的唯一入口。想注入上下文、改写输入、实现权限拦截，都挂这里；想在请求层面动手（换模型）就去 <code>agent/request</code>。</p>
<pre><code>const decision = await this.preStep(target, { turn, step })
if (decision.kind === 'reject') {
  turnEnds = { kind: 'blocked' }
  return false
}
if (turnEnds &amp;&amp; decision.messages.length === 0) break
// 被撤走的唤醒消息、或被改写成空的 enter：
// 回合边界照开照关，但不花一次模型调用
if (phase.step === 0 &amp;&amp; decision.messages.length === 0) {
  turnEnds = { kind: 'completed' }
  return false
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.turn）</p>
<pre class="mermaid">flowchart LR
  A["claim 到输入"] --&gt; B["agent/pre-step 瀑布"]
  B --&gt;|"enter（可改写）"| C["正常走 step"]
  B --&gt;|"reject"| D["回合收尾：blocked"]
  B --&gt;|"首步为空"| E["回合收尾：completed&lt;br/&gt;没花模型调用"]</pre>`
  },
  "row-agent/request": {
    title: "事件 agent/request（waterfall）",
    html: `<p>每次发请求前过的一道瀑布。种子配置来自持久化的请求头：首次请求用 agent 的 provider/model 选项，之后每步从上次入账的 header 重新解析（去掉 adapter 自己填的默认值）。</p>
<p>监听器可以整体换掉这份配置——provider、model、采样参数都行，这就是「运行中换模型」的挂点。种子是深冻结的，防止监听器改到共享状态；瀑布出来的配置<b>必须有 provider 和 model</b>，否则直接报错——「没人给路由」是配置错误，不该静默发一个空请求。</p>
<p>之后 loop 用最终配置调 <code>llm.prepareCall</code> 绑定 adapter。绑不上（NO_ADAPTER）也不慌：可能是中间件会服务这条路由，终端派发时再要 adapter。</p>
<pre><code>const seedConfig = deepFreeze(structuredClone(
  this.requestHeaderLogged
    ? requestProposal(persistedHeader!)      // 后续步骤：从日志里的 header 折出来
    : { ...route, /* 首次：agent 选项里的 provider/model */ },
))
const proposedConfig = await this.dispatch.waterfall(
  'agent/request', { turn, step, signal },
  () =&gt; Promise.resolve(seedConfig),
)
signal.throwIfAborted()
if (!proposedConfig.provider || !proposedConfig.model) {
  throw new Error(\`agent "\${this.id}" has no provider/model: set AgentOptions.provider and AgentOptions.model or supply both via the agent/request waterfall\`)
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.buildRequest）</p>`
  },
  "row-llm/stream": {
    title: "事件 llm/stream（waterfall）",
    html: `<p>这是 llm 服务内部的一道瀑布：loop 调 <code>ctx.llm.stream(request)</code>，请求真正发到 adapter 之前先过 <code>llm/stream</code> 链。监听器拿到的是整个请求和「下一层流」，可以把 chunk 流整个包起来——缓存、记录、限流、改写都挂这里。</p>
<p>链尾默认值是 <code>adapterStream</code>：按请求里的 provider 选出 adapter 发真实请求。所以「换 adapter」和「包一层流」是两个正交的扩展点：前者改路由，后者改管道。</p>
<p>注意瀑布发生在流<b>开始</b>之前，而不是每个 chunk 一次——监听器包装的是整个 AsyncIterable，开销只有一次。</p>
<pre><code>stream(options: GenerateOptions): AsyncIterable&lt;StreamChunk&gt; {
  return this.streamWithRegistration(options)
}

private streamWithRegistration(
  options: GenerateOptions,
  prepared?: { registration: AdapterRegistration; config: LlmCallConfig },
): AsyncIterable&lt;StreamChunk&gt; {
  return this.ctx.waterfall(
    this,
    'llm/stream',
    options,
    () =&gt; this.adapterStream(options, prepared),   // 链尾：真正发给 adapter
  )
}</code></pre>
<p class="src">出处：packages/llm/llm/src/index.ts（LlmRuntime.stream）</p>`
  },
  "row-tools/pre-execute": {
    title: "事件 tools/pre-execute（waterfall）",
    html: `<p>工具执行前的闸门，三种决定：<code>allow</code> 放行、<code>deny</code> 拒绝、<code>ask</code> 转给审批服务等用户点头。</p>
<p>顺序有保证：pre-execute 是<b>有序</b>的，就算一组并行工具也会逐个过闸，过了闸才进 dispatch。deny 不是让调用神秘消失——它会变成一个 <code>isError</code> 的工具结果正常入账，模型下一步能看到「这个调用被拒绝了，原因是……」。</p>
<p>闸门之后还有一层单调 guard（比如沙箱策略的硬规则）。两层都是执行前拦截，区别在于：pre-execute 可扩展（插件随便挂），guard 不可扩展、只增不减——安全底线不靠插件自觉。</p>
<pre><code>const gate = await this.ctx.waterfall(
  carrier, 'tools/pre-execute', exec,
  () =&gt; Promise.resolve({ kind: 'allow' }),   // 默认放行
)
const askResolution = gate.kind === 'ask'
  ? await this.serviceAsk(exec, gate)          // 转审批服务，等用户决定
  : { decision: gate, approvalCancelled: false }
const { decision } = askResolution
const denialReason = decision.kind === 'allow'
  ? this.guardReason(exec)                     // 过了瀑布还要过单调 guard
  : decision.reason
if (denialReason !== undefined) {
  return await next({ kind: 'post-result', exec, result: /* isError: Error: 原因 */ })
}
return await next({ kind: 'dispatch', exec })</code></pre>
<p class="src">出处：packages/core/tools/src/index.ts（ToolRuntime.prepareExecution）</p>
<pre class="mermaid">flowchart LR
  A["pre-execute 瀑布"] --&gt;|"allow"| G{"guard 硬规则"}
  A --&gt;|"ask"| K["审批服务&lt;br/&gt;等用户决定"]
  K --&gt; G
  A --&gt;|"deny"| D["isError 结果入账&lt;br/&gt;模型可见"]
  G --&gt;|"通过"| E["dispatch 执行"]
  G --&gt;|"拦截"| D</pre>`
  },
  "row-tools/execute": {
    title: "事件 tools/execute（waterfall）",
    html: `<p>环绕工具本体的中间件层：<code>next()</code> 调下去才是真的 <code>tool.execute</code>。timeout、retry、metrics 这类插件包的就是这一层——发货默认配置里的 tool-call-timeout-policy 就是一个 tools/execute wrapper。</p>
<p>wrapper 可以替换 <code>exec.signal</code>（比如加一个超时信号）。调度器会把<b>调用方的取消信号</b>和 wrapper 换上的信号融合（fuse），保证取消语义不丢：任何一边 abort 都算数。</p>
<p>还有一条硬保证：取消从不抛弃已启动的工具体——body 一旦开始跑，会跑到静止（quiescence），然后结果标成 ABORTED，而不是留一个没人等的孤儿 Promise。</p>
<pre><code>// 调度侧：瀑布包着真正的派发
const result = await this.ctx.waterfall(
  carrier, 'tools/execute', mutableExec,
  () =&gt; this.dispatchToolBody(mutableExec),
)

// 本体侧：信号融合 + 取消不抛弃已启动的 body
const fused = fuseToolSignals(state.callerSignal, wrapperSignal)
// …
const returned = await tool.execute(exec.arguments, exec)
const result = this.createSuccessResult(exec, tool, returned)
return isAborted(signal)
  ? toolAbortedResult(result)    // 跑完了但已被取消：标 ABORTED
  : result</code></pre>
<p class="src">出处：packages/core/tools/src/index.ts（dispatchScheduledExecution / dispatchToolBody）</p>`
  },
  "row-tools/post-execute": {
    title: "事件 tools/post-execute（waterfall）",
    html: `<p>工具执行完、结果入账前的瀑布：<code>accept</code> 保持成功（可顺手替换 content）、<code>block</code> 把结果改成 <code>isError</code>，内容换成纠偏反馈。</p>
<p>block 的语义是「给模型看的纠偏」：反馈文本进结果入账，模型下一步能看到自己哪里越界了——比如输出超长、包含了不该出现的路径。这比静默截断强，模型能根据反馈调整行为。</p>
<p>两个硬约束直接写成 TypeError：accept 不能同时替换 value 和 content（形状必须唯一）；失败的结果不能替换 value（给错误结果换「值」没有意义）。结果形状是契约，不允许模棱两可。</p>
<pre><code>const decision = await this.ctx.waterfall(
  scopeTarget(this, exec.agent), 'tools/post-execute', exec, result,
  () =&gt; Promise.resolve({ kind: 'accept' }),
)
if (decision.kind === 'block') {
  return this.markCanonical(exec, {
    content: decision.feedback,        // 纠偏反馈给模型看
    isError: true,
    error: { message },
    // …
  })
}
if (Object.hasOwn(decision, 'content') &amp;&amp; Object.hasOwn(decision, 'value')) {
  throw new TypeError('tools/post-execute accept decision cannot replace both value and content')
}
// accept：可替换 content，可附带 additionalContexts</code></pre>
<p class="src">出处：packages/core/tools/src/index.ts（ToolRuntime.postExecute）</p>
<pre class="mermaid">flowchart LR
  A["工具执行出结果"] --&gt; B["post-execute 瀑布"]
  B --&gt;|"accept"| C["成功结果入账&lt;br/&gt;可替换 content"]
  B --&gt;|"block"| D["改为 isError&lt;br/&gt;内容换成纠偏反馈"]
  C --&gt; E["tool/result 入账"]
  D --&gt; E</pre>`
  },
  "row-agent/request-error": {
    title: "事件 agent/request-error（waterfall）",
    html: `<p>表格这行对应 step() 里那段：流以 <code>error</code> 或 <code>aborted</code> 收尾时，先过瀑布再决定抛不抛。<code>action?.kind !== 'retry'</code> 才抛出 LlmError——也就是说「没人接管」和「接管了但不重试」都会让失败落地。</p>
<p>关键顺序：瀑布返回后紧跟一次 <code>signal.throwIfAborted()</code>。如果监听器做修复的期间用户按了取消，取消优先——不会带着一个已修复的决定把旧请求再发一遍。</p>
<p>重试走的是 <code>continue</code>：回到 while 循环顶部重新 buildRequest。所以每次重试都会重新派生历史、重新过 agent/request 瀑布——修复手段如果是「换 provider」，新的路由在下一次组装时才生效。</p>
<pre><code>const action = await this.dispatch.waterfall(
  'agent/request-error', { turn, step, provider, failure, retryPolicy, signal },
  () =&gt; Promise.resolve(undefined),
)
signal.throwIfAborted()          // 修复期间被取消：取消优先
if (action?.kind !== 'retry') {
  throw new LlmError(finish.failure.message, finish.failure.code, finish.failure)
}
continue                         // 回到 while 顶部，重新组装再发</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.step）</p>`
  },
  "row-agent/turn-stopping": {
    title: "事件 agent/turn-stopping（serial）",
    html: `<p>回合要关之前的检查点：模型不欠回复、收件箱的 next-step 也空了，serial 挨个问监听器。想介入的监听器不调 next、不改返回值——它用 <code>agent.steer(...)</code> 塞一条新消息进收件箱。</p>
<p>「介入靠写数据」是刻意的：监听器顺序不能改变结局。问完之后机器<b>重新读收件箱</b>——有新消息就再走一个 step，没有才真正 break 关回合。同样的思路也体现在反向控制上：工具结果带 <code>concludesTurn</code> 就能提前结束回合，那也是数据不是调用。</p>
<p>注意前后各一次 <code>inbox.nextStep.length === 0</code> 判断：检查点之前判一次（值得问才问），之后再判一次（问完看有没有新货）。</p>
<pre><code>signal.throwIfAborted()
if (turnEnds &amp;&amp; this.inbox.nextStep.length === 0) {
  await this.dispatch.serial('agent/turn-stopping', { turn, signal })
  signal.throwIfAborted()
}
if (turnEnds &amp;&amp; this.inbox.nextStep.length === 0) break
target = 'next-step'   // 监听器 steer 了新消息：再走一步</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.turn）</p>`
  },
  "row-session/event": {
    title: "事件 session/event（emit）",
    html: `<p>每条事件入账时广播一次。<code>append()</code> 的顺序是契约：先校验数据可 JSON 序列化、冻结事件对象、把事件推进日志，<b>然后</b>才逐个调监听器——监听器拿到的永远是「已入账的、不可变的」事件。</p>
<p>这是持久化、遥测、UI 刷新的统一挂点：订阅 <code>session/event</code> 就能看到会话里发生的一切事实，不需要挨个模块去打听。事件里带着单调递增的 <code>seq</code>，就是它在日志里的下标。</p>
<p>一个防御细节：append 不可重入（appending 标志位）——监听器里如果再触发 append 会直接报错，防止「入账过程被自己的通知交错」这类难查的 bug。</p>
<pre><code>const event = deepFreeze({
  type,
  seq: this.log.length,
  time: Date.now(),
  data: dataSnapshot,
  // …
})
this.surfaceManager.validateNext(event)

entry.appending = true
try {
  const callbackArgs: unknown[] = [this, event]
  callbacks = collectSessionCallbacks(entry.emitCtx, [entry.carrier, 'session/event', ...callbackArgs])
  this.log.push(event as SessionEvent)      // 先入账
  this.eventsSnapshot = undefined
  invokeContainedSessionObservers(/* … */)  // 再广播；监听器异常只记日志
  return event
} finally {
  entry.appending = false
}</code></pre>
<p class="src">出处：packages/core/session/src/index.ts（Session.append）</p>`
  },
  "row-agent/status": {
    title: "事件 agent/status（emit）",
    html: `<p>agent 对外只有两种状态：<code>idle</code> 和 <code>running</code>。内部 phase 其实有三种（idle / maintenance / running），但 maintenance（比如正在做压缩维护）对外也算 idle——外部世界只关心「能不能投活」。</p>
<p>状态转换只发生在 <code>setPhase</code> 这一个函数里，而且<b>真的变了才 emit</b>——监听器不会收到重复的 idle→idle 通知。UI 的转圈、SDK 的忙闲判断都挂这个事件。</p>
<p>这是 emit 模式的典型用途：纯通知，不可否决。监听器再慢、再抛异常，也不会拖住循环的状态机。</p>
<pre><code>get status(): AgentStatus {
  return this.phase.kind === 'idle' || this.phase.kind === 'maintenance' ? 'idle' : 'running'
}

/** Commit a phase and publish its externally visible status transition. */
private setPhase(next: Phase): void {
  const previousStatus = this.status
  this.phase = next
  const status = this.status
  if (status !== previousStatus) {
    this.dispatch.emit('agent/status', { status })
  }
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.setPhase）</p>`
  },
};

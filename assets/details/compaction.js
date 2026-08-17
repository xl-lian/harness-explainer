window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['compaction'] = {
  "layer-0": {
    title: "它是可选能力，不是脊柱",
    html: `<p>compaction 和 bash、web 一样是一条标准的「能力接缝」，拆成三个角色：<b>Definition</b>（<code>ctx.compaction</code>，抽象类 <code>CompactionEngine</code>，定义触发词汇和结果形状）、<b>Provider</b>（<code>compaction-basic</code>，真正做阈值判断、范围选择、摘要调用的实现）、<b>Consumer</b>（<code>command-compact</code>，人类敲的 /compact 命令）。</p>
<p>「可选」是认真的：不装 Provider，loop 照样跑，只是历史长到装不下时没有人来摘要。脊柱（session、agent-loop）不认识 compaction 的任何细节——它们只看到普通的 session 事件追加和一次普通的 surface replace。</p>
<p>接缝定义本身只依赖 session 和 LLM 词汇， Provider 才拥有配置和保留策略。想换摘要策略（模板、远程服务）就写另一个 Provider 子类，<code>summarize()</code> 是唯一留给子类的定制钩子。</p>
<pre><code>export abstract class CompactionEngine extends Service {
  constructor(ctx: Context) {
    super(ctx, 'compaction')
  }
  abstract compactIfNeeded(
    agent: CompactionAgentContext,
    trigger: CompactionTrigger,
    signal: AbortSignal,
  ): Promise&lt;CompactionResult | null&gt;
  abstract compactNow(/* idle agent, signal, sourceCommandId */): Promise&lt;CompactionResult | null&gt;
  abstract compactRegion(
    start: number, end: number,
    agent: CompactionAgentContext,
    signal?: AbortSignal,
  ): Promise&lt;CompactionResult&gt;
}</code></pre>
<p class="src">出处：packages/compaction/compaction/src/index.ts、packages/compaction/command-compact/src/index.ts（inject = ['commands', 'compaction']）</p>`
  },
  "layer-1": {
    title: "核心是「遮蔽」，不是「删除」",
    html: `<p>摘要事件（<code>compaction/summary</code>）本身是 log-only 的——不进 surface、不产生模型消息。真正改变模型所见的是紧随其后追加的一条 <code>user/message</code>，它带 <code>surfaceOp: { op: 'replace', start, end }</code>，把 surface 上 [start..end] 这段旧节点替换成自己。</p>
<p>这条替换消息的出处（source）用统一的检查点标记 <code>{ kind: 'plugin', plugin: 'compact' }</code> 加本次事务的 <code>compactionId</code>，任何消费方都能不依赖后端地认出「这是一个压缩检查点」。它的 <code>sourceEventSeqs</code> 引用 start/summary 两个事件和所有被遮蔽节点——遮蔽必须声明「我取代了谁」。</p>
<p>日志里旧事件一个字不动：审计、回放、检索都还能看到被遮蔽的原文，「模型当前看到的上下文」只是日志的一个投影。</p>
<pre><code>session.append('user/message', checkpointMessage, {
  surfaceOp: { op: 'replace', start, end },
  sourceEventSeqs: [startEvent.seq, summaryEvent.seq, ...shadowedSeqs],
})

// checkpoint.ts — 后端无关的检查点出处：
const COMPACT_CHECKPOINT_MARKER = Object.freeze({ kind: 'plugin', plugin: 'compact' } as const)
export function isCompactCheckpointSource(source: MessageSource): boolean {
  return source.kind === 'plugin' &amp;&amp; source.plugin === COMPACT_CHECKPOINT_MARKER.plugin
}</code></pre>
<p class="src">出处：packages/compaction/compaction-basic/src/region.ts（commitCompactionBody）、packages/compaction/compaction/src/checkpoint.ts</p>`
  },
  "layer-2": {
    title: "三次事件 = 一把锁",
    html: `<p>compaction 没有内存锁对象，锁就是日志本身：<code>compaction/start</code> 一入账，锁就拿到了，而且<b>在摘要调用让出异步控制权之前就入账</b>——这样崩溃恢复后日志里也有这把锁。之后任何 compaction 入口扫到「有 start 无配对 end」就拒绝进入（busy）。</p>
<p><code>start</code> 的 <code>turn</code> 字段是锁主：数字表示它被那个自动回合严格包住（自动压缩只能在回合内发生），<code>null</code> 表示回合之间的手动独立事务。</p>
<p>锁<b>最后才放</b>：summary、replace 都入账后才 append <code>compaction/end</code>。中途崩溃就留下「有 start 无 end」的孤儿锁——这是故意的设计，让「压缩没做完」可检测，而不是假装做完了。失败路径也会尽力补一条带 <code>error</code> 的 end，失败的尝试本身也留账。</p>
<pre><code>const startEvent = session.append('compaction/start', lifecycle)
// … try { 摘要 → 稳定性检查 → commitCompactionBody(replace) …
closing = true
const endEvent = session.append('compaction/end', lifecycle)
closed = true
result = completeCompaction(pending, endEvent)
} catch (error: unknown) {
  failure = { error, stage: closing ? 'commit' : stage }
  if (!closing) {
    closing = true
    try {
      session.append('compaction/end', { ...lifecycle, error: errorChain(error) })
      closed = true
    } catch (closeError: unknown) {
      failure = { error: closeError, stage: 'commit' }
    }
  }
}</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  S["compaction/start（拿锁，先入账）"] --&gt; M["摘要调用（异步）"]&lt;br/&gt;  M --&gt; R["user/message replace（遮蔽）"]&lt;br/&gt;  R --&gt; E["compaction/end（放锁，最后入账）"]&lt;br/&gt;  M -.->|"中途崩溃"| O["孤儿锁：有 start 无 end，可检测"]</pre>
<p class="src">出处：packages/compaction/compaction-basic/src/region.ts（compactSurfaceRegion）</p>`
  },
  "layer-3": {
    title: "两种触发",
    html: `<p><b>pressure</b> 挂在 <code>agent/pre-step</code> 上：每个 step 开始前、请求派生之前量一次 token 压力，超过阈值就压缩。失败不致命——记警告继续回合，因为 pressure 只是「未雨绸缪」。</p>
<p><b>context-overflow</b> 挂在 <code>agent/request-error</code> 上：provider 已经用规范错误码（<code>CONTEXT_WINDOW_EXCEEDED_CODE</code>）确认「塞不下」了。这时可以绕过正常阈值和保留尾巴策略，强制做一次「有用的平衡减排」，成功就返回 <code>{ kind: 'retry' }</code> 让 loop 重试请求。</p>
<p>overflow 有重试预算（<code>maxOverflowRetries</code>，按 agent 记数），而且一次成功响应或 agent 回到 idle 都会重置计数。另一个细节：如果摘要阶段挂了但之前已经有一次免模型的 prune 落了地（surface 已经变小），那也算「足够的重试证据」，照样重试而不是保留原始错误。</p>
<pre><code>ctx.on('agent/pre-step', async ({ agent, signal }, next) =&gt; {
  if (!signal.aborted) {
    try {
      const result = await this.compactIfNeeded(agent, 'pressure', signal)
      if (result !== null) logResult(result, 'step pressure')
    } catch (error: unknown) { /* …记警告，继续回合… */ }
  }
  return next()
})

ctx.on('agent/request-error', async ({ agent, failure, signal }, next) =&gt; {
  if (failure.code !== CONTEXT_WINDOW_EXCEEDED_CODE || signal.aborted) return next()
  // … 超预算放行；否则 compactIfNeeded(agent, 'context-overflow') …
  this.overflowRetries.set(agent, retries + 1)
  return { kind: 'retry' }
})</code></pre>
<p class="src">出处：packages/compaction/compaction-basic/src/index.ts（_registerAutomaticCompaction）</p>`
  },
  "layer-4": {
    title: "可选：先裁剪工具结果",
    html: `<p>选范围、算摘要之前，可以先做一轮<b>免模型</b>的减排：如果上下文里挂着 <code>toolResultPruner</code> 服务，就让它把超大的工具结果换成精简版（也是走 surface replace），然后重新计量。很多情况下裁完就已经低于阈值，根本不用调用模型做摘要。</p>
<p>「可选」体现在获取方式：用 <code>ctx.get('toolResultPruner')</code> 而不是 inject——没装这个服务就跳过，compaction-basic 保持独立可组合。</p>
<p>两个触发点都会先裁剪：overflow 是无条件先裁再选范围；pressure 是先判阈值、确认超标后裁一轮、重新计量、还超标才进入摘要重试循环（每轮重选范围再压，直到低于阈值或耗尽 <code>compactionRetries</code>）。</p>
<pre><code>// Pruning is optional so compaction-basic remains independently composable.
const prune = this.ctx.get('toolResultPruner')
// …
// Once pressure qualifies, land the model-free pass before choosing a
// summary range, then remeasure through the singleton replay fold.
if (prune !== undefined) {
  prune.pruneSession(agent.session)
  measurement = meter.measure(agent.session)
}
if (measurement.totalTokens &lt; spec.thresholdTokens) return null
// … 还有压力才 selectCompactableRange → compactRegion</code></pre>
<p class="src">出处：packages/compaction/compaction-basic/src/index.ts（compactIfNeeded）</p>`
  },
  "term-CompactionTrigger": {
    title: "CompactionTrigger",
    html: `<p>只有两个成员的闭合联合：<code>pressure</code> 是「普通压力」——step 边界量出来超阈值，按常规策略（保留最近一段原样尾巴）压缩；<code>context-overflow</code> 是「确认溢出」——provider 已经拒绝了请求，所以允许更激进：绕过正常阈值和保留策略，强制压出一次有用的减排。</p>
<p>两种触发共用 <code>compactIfNeeded</code> 入口和同一套「锁 + 摘要 + 遮蔽」事务，差别只在准入策略：要不要查阈值、保留多少、失败后是「继续回合」还是「重试请求」。闭合联合意味着新增触发类型会触发编译期 exhaustiveness 检查（<code>assertNever</code>）。</p>
<pre><code>/** Why automatic policy is asking a backend to consider compaction. */
export type CompactionTrigger = 'pressure' | 'context-overflow'

// … compactIfNeeded 的契约注释：
// Pressure policy uses the latest durable routed request, while
// context-overflow policy may force a useful balanced reduction even below
// the normal threshold. Return \`null\` when no safe range can be compacted.</code></pre>
<p class="src">出处：packages/compaction/compaction/src/index.ts</p>`
  },
  "term-compactNow / compactRegion": {
    title: "compactNow / compactRegion",
    html: `<p><code>compactNow</code> 是「手动维护任务」：要求 agent 空闲，通过 <code>agent.runMaintenance()</code> 占位——之后的唤醒输入照样排队（FIFO），但要等压缩事务落定才开始。它<b>低于压力阈值也做</b>：只要存在「有用的可压范围」就压一次，是人类主动瘦身历史的入口（/compact 命令就走它）。范围选不出来就返回 null，什么都不写。</p>
<p>它写独立的锁括号（<code>turn: null</code>），成功后还做一次显式 flush（耐久检查点），flush 失败单独归类为 <code>persistence</code> 错误。</p>
<p><code>compactRegion</code> 是底层原语：压缩一个显式的 inclusive surface 区间。注意 start/end 是<b>surface 位置</b>不是数字 seq 区间（replace 会让可见 seq 非单调），两个边界都必须过 toolPairing 平衡检查。自动路径和手动路径最终都汇到同一个 <code>compactSurfaceRegion</code> 事务。</p>
<pre><code>override compactNow(agent: Agent, signal: AbortSignal, sourceCommandId?: CommandId) {
  signal.throwIfAborted()
  try {
    return agent.runMaintenance(async (agentSignal) =&gt; {
      const operationSignal = AbortSignal.any([agentSignal, signal])
      // … 选范围；没有安全有用的范围 → return null（什么都不写）
      return await compactSurfaceRegion(/* … */, {
        owner: null,                       // 独立手动括号（turn: null）
        stability: 'selected-span',        // 只要求所选区间稳定
        flush: async () =&gt; { await this.ctx.sessions.flush(agent.session) },
      }, operationSignal)
    })
  } catch (error: unknown) {
    throw new ManualCompactionError('busy',
      'manual compaction requires an idle agent with no waking queued work', { cause: error })
  }
}</code></pre>
<p class="src">出处：packages/compaction/compaction-basic/src/index.ts（compactNow）、packages/compaction/compaction/src/index.ts（compactRegion 契约）</p>`
  },
  "term-孤儿锁": {
    title: "孤儿锁",
    html: `<p>因为锁「最后才放」，崩溃必然留下<b>有 <code>compaction/start</code> 无配对 <code>compaction/end</code></b> 的日志——这就是孤儿锁。它是故意的：宁可留下可检测的「没做完」证据，也不假装压缩完成。</p>
<p>检测是入口处的反向扫描：从日志尾部往前找，先遇到 <code>compaction/start</code>（无配对 end）就是锁被占着，新 compaction 拒绝进入（<code>busy</code>）；先遇到 <code>compaction/end</code> 说明锁是空的。</p>
<p>有一个豁免：<code>session/end-seed</code>（构造时种子边界）出现在孤儿 start <b>之后</b>，说明这把锁属于上一个会话生命周期（比如 resume 前的旧进程），是过期证据，忽略。没有这个豁免，每次 resume 一个崩过的会话都会永远 busy。</p>
<pre><code>function assertCompactionInactive(
  unmatchedCompactionStart: SessionEvent&lt;'compaction/start'&gt; | undefined,
  latestEndSeedSeq: number | undefined,
  stage: string,
): void {
  if (unmatchedCompactionStart === undefined
    || (latestEndSeedSeq !== undefined
      &amp;&amp; latestEndSeedSeq &gt; unmatchedCompactionStart.seq)) return
  throw new ManualCompactionError(
    'busy',
    \`\${stage}: compaction already in progress; the session compaction lock is already active\`,
  )
}</code></pre>
<pre class="mermaid">flowchart TD&lt;br/&gt;  SCAN["从日志尾部反向扫描"] --&gt; F{"先遇到什么？"}&lt;br/&gt;  F --&gt;|"compaction/end"| FREE["锁空闲，可进入"]&lt;br/&gt;  F --&gt;|"compaction/start（孤儿）"| SEED{"其后有 session/end-seed？"}&lt;br/&gt;  SEED --&gt;|"是：旧生命周期残留"| FREE&lt;br/&gt;  SEED --&gt;|"否"| BUSY["拒绝：busy"]</pre>
<p class="src">出处：packages/compaction/compaction-basic/src/region.ts（inspectCompactionEntryState / assertCompactionInactive）</p>`
  },
  "term-toolPairingBalanced": {
    title: "toolPairingBalanced",
    html: `<p>压缩范围的切法有一个硬约束：不能把一对「assistant 的 tool-call ↔ 对应 tool-result」切开，否则模型会收到悬空调用。注意它<b>只保工具配对、不保整回合</b>——所以一个超大回合里那些工具配对都已关闭的早期 step，是可以被单独压掉的，这正是长回合能压缩的关键。</p>
<p>实现上把 surface 看成 N 个节点、N+1 条「切缝」，维护「每条缝之后没有未应答的 tool-call」的增量缓存：assistant/message 里每个 tool-call 块 +1，每条 tool/result −1，计数归零的缝就是平衡缝。缓存按 surface 的 <code>replaceGeneration</code> 失效重建。</p>
<p>两个导出函数分别查「某节点前/后的那条缝是否平衡」，<code>compactRegion</code> 的范围校验和自动选范围（retain 边界向前回退到平衡缝）都用它们。</p>
<pre><code>function eventDelta(event: SessionEvent): number {
  switch (event.type) {
    case 'assistant/message':
      return event.data.message.content.filter(block =&gt; block.type === 'tool-call').length
    case 'tool/result':
      return -1
    default:
      return 0
  }
}
// … N 个节点 → N+1 条缝，cutBalanced[i] = 第 i 条缝处计数为零
export function toolPairingBalancedBefore(session: Session, seq: number): boolean {
  return cutBalance(balanceCache(session), seq, 0)
}
export function toolPairingBalancedAfter(session: Session, seq: number): boolean {
  return cutBalance(balanceCache(session), seq, 1)
}</code></pre>
<pre class="mermaid">flowchart LR&lt;br/&gt;  A["a1（含 tool-call） +1"] --&gt; B["t1（tool/result） −1"]&lt;br/&gt;  B --&gt; C{"缝：计数=0？"}&lt;br/&gt;  C --&gt;|"平衡"| CUT["可作压缩边界"]&lt;br/&gt;  C --&gt;|"不平衡"| NO["边界继续向前回退"]</pre>
<p class="src">出处：packages/compaction/compaction/src/tool-pairing.ts</p>`
  },
  "term-ManualCompactionErrorCode": {
    title: "ManualCompactionErrorCode",
    html: `<p>手动压缩（/compact）的「预期失败」闭合分类：<code>busy</code>（agent 不空闲或锁被占）、<code>cancelled</code>（被取消）、<code>changed</code>（摘要跑完时发现所选区间变了）、<code>summary</code>（摘要失败或摘要不比原文小）、<code>commit</code>（提交阶段没干净收尾）、<code>persistence</code>（耐久检查点失败）。</p>
<p>一个微妙设计：<code>changed</code> 和 <code>summary</code> 这两类失败<b>不动 surface</b>——对话原样保留，但仍然追加 <code>compaction/end { error }</code> 关闭并持久化这次失败尝试。失败的尝试也是历史的一部分，留了账，下次扫描也不会误以为锁还占着。</p>
<p>/compact 命令的 Consumer 把这个闭合联合逐条翻译成给人看的提示，并用 <code>assertNever</code> 兜底：未来新增成员会在编译期暴露。</p>
<pre><code>export type ManualCompactionErrorCode =
  | 'busy' | 'cancelled' | 'changed' | 'summary' | 'commit' | 'persistence'

// region.ts — 分类抛出：
if (failure.stage === 'commit') {
  throw new ManualCompactionError('commit', 'manual compaction did not commit cleanly', …)
}
if (failure.error instanceof SurfaceChangedError) {
  throw new ManualCompactionError('changed', 'the compacted history changed during manual compaction', …)
}
throw new ManualCompactionError('summary', 'manual compaction could not produce a smaller summary', …)</code></pre>
<p class="src">出处：packages/compaction/compaction/src/index.ts、packages/compaction/compaction-basic/src/region.ts（throwManualFailure）、packages/compaction/command-compact/src/index.ts（expectedFailure）</p>`
  },
  "row-compaction/start": {
    title: "compaction/start",
    html: `<p>三个事件里最先要紧的一个：它一入账，锁就拿到了——特意安排在摘要调用让出异步控制权<b>之前</b>同步追加，所以崩溃恢复后锁依然存在于日志里。</p>
<p><code>turn</code> 字段是锁主身份：数字 = 这次压缩被那个自动回合严格包住（自动压缩不许发生在回合外，入口会校验「有开放 turn」）；<code>null</code> = 回合之间的手动独立事务（<code>compactNow</code> 路径，要求没有开放 turn）。<code>compactionId</code> 是这次事务的稳定身份，后续 summary/end 和替换消息的 source 都带它，可以跨事件关联。</p>
<p>手动触发时还带 <code>sourceCommandId</code>，让 UI 能把日志里的事务和发起它的命令对上。</p>
<pre><code>declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Marks the start of a compaction — log-only, holds the lock until
     * \`compaction/end\`. A numbered owner is strictly enclosed by that open turn;
     * \`null\` identifies a standalone manual transaction between turns.
     */
    'compaction/start': { compactionId: CompactionId; sourceCommandId?: CommandId; turn: number | null }
    // …
  }
}</code></pre>
<p class="src">出处：packages/compaction/compaction/src/types.ts</p>`
  },
  "row-compaction/summary": {
    title: "compaction/summary",
    html: `<p>摘要的「计量单」：summary 内容本体、被遮蔽的范围（<code>shadowedRange</code>，surface 位置跨度）、被遮蔽节点的权威集合（<code>shadowedSeqs</code>）、估计 token 数（<code>shadowedTokenCount</code>）——有了这三个，纯消费方可以做价格核算（被遮蔽部分的「影子价格」）而不必自己保留逐节点价格。</p>
<p>它还记录摘要调用的完整信封：<code>provider</code>、<code>model</code>、<code>maxTokens</code>、<code>usage</code>，以及当摘要走的是本上下文的 <code>ctx.llm.stream()</code> 时的 <code>rawOutput</code> + <code>llmStreamCall: true</code>。动机是「可重建性」：这次一次性摘要请求必须能从「日志 + 代码」完整重建，「这个摘要是谁写的」要有耐久答案。用判别联合区分「走 LLM 接缝的调用」和「未标记的模板/远程摘要器」。</p>
<p>契约还要求紧随其后的 <code>user/message</code> replace 同步追加——summary 是给「紧挨着的替换」定价的，这个相邻关系是协议的一部分。</p>
<pre><code>'compaction/summary': {
  compactionId: CompactionId
  sourceCommandId?: CommandId
  summary: ContentBlock[]
  shadowedRange: { start: number; end: number }
  shadowedSeqs: number[]
  shadowedTokenCount: number
  provider: string
  model: string
  maxTokens?: number
  usage?: TokenUsage
} &amp; (
  | { rawOutput: ContentBlock[]; llmStreamCall: true }
  | { rawOutput?: ContentBlock[]; llmStreamCall?: never }
)</code></pre>
<p class="src">出处：packages/compaction/compaction/src/types.ts</p>`
  },
  "row-compaction/end": {
    title: "compaction/end",
    html: `<p>放锁事件，和 <code>start</code> 带同一个 <code>compactionId</code> 与 <code>turn</code>（同一个锁主才能放锁）。它是<b>最后入账</b>的——summary 和 replace 都落定之后才追加，这样任何中途崩溃都留下可检测的孤儿锁。</p>
<p><code>error</code> 字段记录失败尝试：失败路径会尽力补一条带 error 的 end（错误链序列化进字段），让「这次压缩失败了」成为耐久事实，同时正常释放锁，下次还能再试。如果连补 end 都失败（比如 session 本身出问题），就升级成 <code>commit</code> 类失败抛给调用方。</p>
<pre><code>/**
 * Marks the end of a compaction — log-only, releases the lock. Its owner
 * matches \`compaction/start\`; \`error\` records an unsuccessful attempt.
 */
'compaction/end': { compactionId: CompactionId; sourceCommandId?: CommandId; turn: number | null; error?: string }

// region.ts 失败路径：
session.append('compaction/end', { ...lifecycle, error: errorChain(error) })</code></pre>
<p class="src">出处：packages/compaction/compaction/src/types.ts、packages/compaction/compaction-basic/src/region.ts</p>`
  },
};

window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['llm'] = {
  "layer-0": {
    title: "它是翻译官",
    html: `<p>llm 包定一套「普通话」：消息、内容块、流 chunk 都是 provider 无关的类型。adapter 继承 <code>LlmAdapter</code>，往里把 <code>GenerateOptions</code> 序列化成具体提供商的 HTTP 请求，往外把 SSE 字节流翻译成统一的 <code>StreamChunk</code>。调用方（agent-loop）从头到尾只见统一词汇。</p>
<p>以 DeepSeek adapter 为例，一次调用的翻译路径非常直白：<code>serializeRequest</code> 把统一请求变成 wire JSON → <code>fetch</code> 发给 <code>/chat/completions</code> → <code>parseSse</code> 把响应体拆成 SSE 数据行 → <code>translate</code> 把每行 JSON 翻成 StreamChunk。四步各司其职，哪步出问题错误码都不一样。</p>
<p>收益是「换模型 = 换 adapter」：agent-loop、工具、session 日志不知道背后是 DeepSeek 还是别的谁，所以它们一行都不用改。</p>
<pre><code>const body = serializeRequest(options, connection.defaults)
const payload = JSON.stringify(body)
response = await fetch(\`\${connection.baseURL}/chat/completions\`, {
  method: 'POST', headers, body: payload, signal,
})
// …非 2xx → 抛带 HTTP 状态码的 LlmError…
yield* translate(parseSse(response.body, onComment))</code></pre><p class="src">出处：packages/llm/llm-deepseek/src/adapter.ts</p><pre class="mermaid">flowchart LR
  GO["GenerateOptions&lt;br/&gt;统一请求"] --> SE["serializeRequest&lt;br/&gt;→ wire JSON"]
  SE --> FE["fetch POST&lt;br/&gt;/chat/completions"]
  FE --> SS["parseSse&lt;br/&gt;字节流 → 数据行"]
  SS --> TR["translate&lt;br/&gt;→ StreamChunk"]
  TR --> LP["agent-loop"]</pre>`
  },
  "layer-1": {
    title: "三套统一词汇",
    html: `<p>适配层的一切围绕三个类型展开。<b>消息</b>：<code>Message</code>（id + role + content 块数组 + source 出处），对话历史的通用表示。<b>请求</b>：<code>GenerateOptions</code>，一次模型调用所需的全部——provider、model、消息、system、工具、采样参数。<b>流</b>：<code>StreamChunk</code>，回复的增量协议。</p>
<p>三套词汇都刻意「provider 无关」：里面没有任何 DeepSeek 或 OpenAI 的字段名。provider 特有的东西只有两个出口——请求侧的 <code>provider</code>/<code>model</code> 字符串（由 adapter 自己解释），以及响应侧 adapter 私有的 <code>replayState</code>（harness 不读，只保管）。</p>
<pre><code>export interface Message {
  readonly id: MessageId
  readonly role: 'system' | 'user' | 'assistant'
  readonly content: ContentBlock[]
  readonly source: MessageSource
}

export interface GenerateOptions {
  provider: string
  model: string
  messages: Message[]
  system?: string
  tools?: ToolSchema[]
  // …temperature / maxTokens / stop / signal…
}</code></pre><p class="src">出处：packages/llm/llm/src/message.ts、packages/llm/llm/src/types.ts</p>`
  },
  "layer-2": {
    title: "一条消息 = 一组内容块",
    html: `<p>消息的 <code>content</code> 不是字符串，而是<b>类型化块的数组</b>。为什么？因为现代模型回复本来就是混合的：一段推理、一段可见文本、两个工具调用，可以交错出现。字符串装不下这种结构，JSON 字符串里再嵌套又会丢类型。</p>
<p>块联合不是写死的 <code>type A | type B</code>，而是从 <code>ContentBlockMap</code> 这个<b>接口</b>派生：<code>ContentBlock = ContentBlockMap[keyof ContentBlockMap]</code>。插件可以通过 TypeScript 的接口合并往 map 里加新块类型，联合随之变宽——这是全仓库「merge-extensible」模式的典型用法。</p>
<pre><code>export interface ContentBlockMap {
  'text': TextBlock
  'reasoning': ReasoningBlock
  'image': ImageBlock
  'tool-call': ToolCallBlock
  'tool-result': ToolResultBlock
}
export type ContentBlockType = keyof ContentBlockMap
/** switch on \`type\` and fall through unknowns (merge-extensible). */
export type ContentBlock = ContentBlockMap[ContentBlockType]</code></pre><p class="src">出处：packages/llm/llm/src/types.ts</p>`
  },
  "layer-3": {
    title: "流是「原始 chunk」",
    html: `<p>adapter 吐出的是一串 <code>StreamChunk</code>——原始增量，不是完整消息。agent-loop 对每个 chunk 做两件平行的事：<b>原样写进 session 日志</b>（assistant/chunk 事件，回放保真），同时<b>喂给 <code>BlockAssembler</code></b> 逐步拼成完整块。流结束时从组装器读出完整的 assistant 消息，再入一条 assistant/message。</p>
<p>为什么日志存原始 chunk 而不只存最终结果？因为原始流是「当时到底发生了什么」的唯一权威记录：调试、回放、统计首 token 时间都要它。最终消息只是chunk 的一种投影，可以从 chunk 重建，反过来不行。</p>
<pre><code>// BlockAssembler 是 loop 与 chunk 流之间唯一的组装算法：
export class BlockAssembler {
  private partials = new Map&lt;number, PartialBlock&gt;()
  private order: number[] = []
  private _usage: TokenUsage | undefined
  private _finish: FinishReason | undefined

  push(chunk: StreamChunk): void {
    switch (chunk.type) {
      case 'block-start': /* 开一个新 partial */
      case 'text-delta':  /* 追加文本 */
      // …
      default: return assertNever(chunk, 'BlockAssembler.push')
    }
  }
}</code></pre><p class="src">出处：packages/llm/llm/src/assembler.ts</p><pre class="mermaid">sequenceDiagram
  participant A as adapter
  participant L as agent-loop
  participant S as session 日志
  participant B as BlockAssembler
  A-->>L: StreamChunk（原始增量）
  L->>S: assistant/chunk 原样入账
  L->>B: push(chunk)
  A-->>L: finish
  L->>B: message()
  L->>S: assistant/message 组装结果入账</pre>`
  },
  "layer-4": {
    title: "adapter 只实现一个方法",
    html: `<p><code>LlmAdapter</code> 是抽象类，唯一抽象的方法是 <code>stream(options): AsyncIterable&lt;StreamChunk&gt;</code>——给一个完整请求，回一个 chunk 流。其余全是可选的展示/发现钩子：<code>providerInfo</code>（显示名）、<code>listModels</code>（模型目录，纯建议性）、<code>resolveModel</code>（单个模型的上下文窗口、默认 maxTokens、可用推理档）、<code>providerRetryPolicy</code>（重试策略）。</p>
<p>「只有一个必须实现的方法」是有意的收窄：适配层的复杂度全在「怎么把 wire 协议翻成 StreamChunk 并遵守三条契约」，其余都是锦上添花。一个新提供商接入 harness 的最小工作量，就是把 stream() 写对。</p>
<pre><code>export abstract class LlmAdapter {
  providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: provider }
  }
  listModels(_provider: string): Promise&lt;readonly LlmModelInfo[]&gt; {
    return Promise.resolve([])
  }
  resolveModel(provider: string, model: string): Promise&lt;LlmResolvedModelInfo&gt; {
    return Promise.resolve({ provider, id: model, name: model })
  }
  /** The only required method. */
  abstract stream(options: GenerateOptions): AsyncIterable&lt;StreamChunk&gt;
}</code></pre><p class="src">出处：packages/llm/llm/src/index.ts</p>`
  },
  "layer-5": {
    title: "路由靠 provider 名",
    html: `<p>请求里的 <code>provider</code> 字符串就是路由键：<code>LlmRuntime</code> 维护一张 <code>provider → adapter 注册</code> 的表，发请求时按名字找到 adapter，把 <code>model</code> 原样交给它解释。模型名<b>不需要预先注册</b>——目录（listModels）只是给选择器看的建议，「没列出来」不等于「拒绝请求」，这样新模型上线不用等 harness 发版。</p>
<p>注册是全有或全无的：一组 provider 里任何一个已被占用，整个注册抛 <code>DUPLICATE_ADAPTER</code>，不留半个注册。注册拿到一个 handle：调它释放全部路由；<code>handle.replace([...])</code> 原子换路由（先整体校验再一次同步切换，请求不会看到「换到一半」的状态）——改配置增删 provider 就靠它。</p>
<pre><code>registerAdapter(providers: string[], adapter: LlmAdapter): AdapterRegistrationHandle {
  const owned = new Set&lt;string&gt;()
  const dispose = this.ctx.effect(function* (this: LlmRuntime) {
    if (providers.length === 0) throw new LlmError(/* … */, 'INVALID_ADAPTER')
    this.commitRoutes(owned, this.prepareRoutes(providers, adapter, owned))
    yield () =&gt; { /* 释放时删掉 owned 里的全部路由 */ }
  }.bind(this), 'llm.registerAdapter()')
  const handle = (() =&gt; void dispose()) as AdapterRegistrationHandle
  handle.replace = (next: string[]): void =&gt; { /* 校验后原子换路由 */ }
  return handle
}</code></pre><p class="src">出处：packages/llm/llm/src/index.ts</p>`
  },
  "term-GenerateOptions": {
    title: "GenerateOptions",
    html: `<p>一次模型请求的「全集」。分三组看：<b>路由</b>（<code>provider</code> 选 adapter，<code>model</code> 交给 adapter 解释，<code>reasoningEffort</code> 选推理档）；<b>内容</b>（<code>messages</code> 对话历史、<code>system</code> 系统提示词、<code>tools</code> 工具 schema——正是 system-prompt 组装出来的东西）；<b>生成参数</b>（<code>temperature</code>/<code>maxTokens</code>/<code>stop</code>）。</p>
<p>剩下几个字段容易被忽略但各有用途：<code>signal</code> 是取消信号，adapter 实现必须响应；<code>sessionId</code> 由 loop 盖上，用于路由和回放游标隔离；<code>purpose</code> 标记「这是一次辅助调用」（compaction 压缩、起会话标题），adapter 可以据此走不同的生成策略或加隐藏的传输元数据——普通对话不设它。</p>
<pre><code>export interface GenerateOptions {
  /** Registered provider route selecting the adapter instance. */
  provider: string
  model: string
  reasoningEffort?: ReasoningEffortId
  /** Ordered conversation messages, exactly as the provider sees them. */
  messages: Message[]
  system?: string
  tools?: ToolSchema[]
  temperature?: number
  maxTokens?: number
  stop?: string[]
  signal?: AbortSignal
  sessionId?: Branded&lt;'SessionId'&gt;
  purpose?: 'compaction' | 'session-title'
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts</p>`
  },
  "term-BlockAssembler": {
    title: "BlockAssembler",
    html: `<p>把 chunk 流折回完整消息的唯一 canonical 算法。用法：<code>push()</code> 逐 chunk 喂入，流结束后读 <code>blocks()</code> / <code>message()</code> / <code>usage</code> / <code>finish</code>。内部用 <code>index → partial</code> 的表累积各块，<code>order</code> 数组记住块的出现顺序。</p>
<p>它刻意<b>宽容</b>：有的协议只发增量、不发 block-start/end（<code>ensure()</code> 会在第一次见到某个 index 时补建 partial）；<code>block-end</code> 关闭的块之后再到的增量被忽略——一个行为不端的 adapter 不能靠乱发 chunk 撑爆内存或污染已完成的块。<code>block-end</code> 携带的完整块是权威的，直接冻结 partial。</p>
<p>还有一个重要的安全规则集中在 <code>assembled()</code>：如果 finish 原因是 <code>max-tokens</code>（输出被截断），<b>丢掉所有工具调用块</b>——参数 JSON 很可能不完整，执行一个不完整的调用比不执行危险得多。replay 元数据按同样位置同步裁剪，两边永远不会不一致。</p>
<pre><code>private assemble(partial: PartialBlock, index: number): ContentBlock {
  if (partial.block) return partial.block
  switch (partial.blockType) {
    case 'text': return { type: 'text', text: partial.text }
    case 'reasoning': return { type: 'reasoning', text: partial.text }
    case 'tool-call': return {
      type: 'tool-call',
      id: partial.toolCallId ?? CallId(\`call-\${index}\`),
      name: partial.toolCallName ?? '',
      arguments: partial.toolCallArguments,
    }
    default: throw new Error(\`cannot assemble incomplete block of type "\${partial.blockType}"\`)
  }
}</code></pre><p class="src">出处：packages/llm/llm/src/assembler.ts</p><pre class="mermaid">flowchart LR
  C["push(chunk)"] --> P{"partials[index]&lt;br/&gt;已有完整块？"}
  P -->|"是（已 block-end）"| I["忽略迟到增量"]
  P -->|"否"| A["按类型累积&lt;br/&gt;text / argumentsDelta"]
  A --> E["block-end：冻结为权威块"]
  E --> F{"finish = max-tokens？"}
  F -->|"是"| D["丢弃 tool-call 块"]
  F -->|"否"| M["blocks() / message()"]
  D --> M</pre>`
  },
  "term-FinishReason": {
    title: "FinishReason",
    html: `<p>模型为什么停。五个内建值覆盖常见结局：<code>stop</code> 正常说完、<code>tool-calls</code> 要调工具、<code>max-tokens</code> 撞上输出上限、<code>aborted</code> 被调用方取消、<code>error</code> 出错。后两个携带 <code>LlmFailure</code>——取消也被建模成一种带失败事实的终结，这样消费方处理「没说完」只有一条路径。</p>
<p>和 ContentBlock 一样，它从 <code>FinishReasonMap</code> 接口派生，adapter 可以合并进提供商特有的原因。消费方 <code>switch</code> 认得的 kind、不认识的 fall through——harness 核心不需要为每家提供商的怪原因改代码。</p>
<pre><code>export interface FinishReasonMap {
  'stop': { kind: 'stop' }
  'tool-calls': { kind: 'tool-calls' }
  'max-tokens': { kind: 'max-tokens' }
  'aborted': { kind: 'aborted'; failure: LlmFailure }
  'error': { kind: 'error'; failure: LlmFailure }
}
export type FinishReason = FinishReasonMap[keyof FinishReasonMap]</code></pre><p class="src">出处：packages/llm/llm/src/types.ts</p>`
  },
  "term-TokenUsage": {
    title: "TokenUsage",
    html: `<p>一次调用的 token 账。关键约定：<b>字段互不相交</b>。<code>inputTokens</code> 只算没命中缓存的输入；命中缓存的部分单独报为 <code>cacheReadTokens</code>，写入缓存的报为 <code>cacheWriteTokens</code>。计费输入 = 三者之和——不拆开就没法按「缓存命中更便宜」的价目算钱。</p>
<p>这个约定需要 adapter 配合：DeepSeek 的 <code>prompt_tokens</code> 是<b>包含</b>缓存命中的总数（hit + miss），所以 translate 时要把缓存部分从 inputTokens 里减出来。各提供商报账口径不同，统一词汇的职责就是把它们归一到同一种语义。</p>
<pre><code>export interface TokenUsage {
  inputTokens: number      // 仅未命中缓存的输入
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

// DeepSeek 侧的归一（translate.ts）：
return {
  inputTokens: usage.prompt_tokens - (cacheRead ?? 0),
  outputTokens: usage.completion_tokens,
  ...cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {},
  ...reasoning !== undefined ? { reasoningTokens: reasoning } : {},
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts、packages/llm/llm-deepseek/src/translate.ts</p>`
  },
  "term-LlmFailure": {
    title: "LlmFailure",
    html: `<p>一份<b>可序列化</b>的失败事实：人类可读的 <code>message</code>、稳定的机器路由 <code>code</code>（如 <code>AUTH</code>、<code>RATE_LIMIT</code>、<code>NO_ADAPTER</code>，是全 harness 共享的分类法），加上可选的 HTTP 状态、提供商建议的重试等待毫秒数、提供商请求 id。它故意只是「事实」——<b>能不能重试由重试策略决定</b>，failure 自己不表态。</p>
<p>adapter 抛出的任何东西都会被 <code>normalizeLlmFailure</code> 归一成这个类型：是 harness 自己的错误就提取携带的 failure 快照，是第三方 SDK 的错误就只信 message、code 记 <code>UNKNOWN</code>（外来错误码不属于我们的分类法）。读取外来错误的属性时还防御了「恶意的 getter」——失败处理路径自己不能再失败。</p>
<pre><code>export interface LlmFailure {
  readonly message: string
  /** Stable provider-neutral machine-routing code. */
  readonly code: string
  readonly status?: number
  readonly providerRetryAfterMs?: number
  readonly requestId?: ProviderRequestId
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts（归一逻辑见 adapter-failure.ts）</p>`
  },
  "term-AssistantProvenance": {
    title: "AssistantProvenance",
    html: `<p>一条 assistant 消息的「出身证明」：哪个 <code>provider</code> 路由、哪个 <code>model</code> 产出的。它混进 <code>ModelMessageSource</code>（<code>kind: 'model'</code>），成为 assistant 消息 <code>source</code> 的必填部分——所以历史里每条助手消息都知道自己是谁生的。</p>
<p>可选的 <code>replayState</code> 是 adapter 私有的回放状态（lossless JSON）：成功响应结束后由 finish chunk 携带、存到消息上，日后回放这次响应时原样还给 adapter。harness 对它<b>只保管、不读取</b>——里面是什么只有产出它的 adapter 懂，这是「统一词汇」和「provider 私有细节」之间留的通气孔。</p>
<pre><code>export interface AssistantProvenance {
  /** Provider route that produced the message. */
  provider: string
  /** Provider model id that produced the message. */
  model: string
  /** Lossless-JSON adapter state needed to replay the provider response. */
  replayState?: unknown
}

export interface ModelMessageSource extends AssistantProvenance {
  kind: 'model'
}</code></pre><p class="src">出处：packages/llm/llm/src/message.ts</p>`
  },
  "row-text": {
    title: "text 块",
    html: `<p>最普通的块：最终用户看得见的文本。它和 <code>reasoning</code> 刻意分开——「模型想说的」和「模型想的」是两样东西，UI 可以折叠推理、统计可以只算可见输出，前提就是它们在类型层面就是不同的块。</p>
<pre><code>/** Plain text visible to the end user. */
export interface TextBlock {
  type: 'text'
  text: string
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts</p>`
  },
  "row-reasoning": {
    title: "reasoning 块",
    html: `<p>推理模型的「思考过程」。 DeepSeek 的 thinking 模式会先吐 <code>reasoning_content</code> 再吐 <code>content</code>，translate 把它们分别累积成 reasoning 块和 text 块，流的顺序保留了这个先后。</p>
<p>一个小坑被专门处理了：DeepSeek 的第一个 reasoning 增量常常是空字符串，<code>translate</code> 特意要求「非空才开块」——否则每条回复前面都会多一个空的 reasoning 块。</p>
<pre><code>/** Reasoning / thinking content, distinct from visible text. */
export interface ReasoningBlock {
  type: 'reasoning'
  text: string
}

// translate.ts：空的首增量不开块
const reasoning = delta?.reasoning_content
if (typeof reasoning === 'string' &amp;&amp; reasoning.length &gt; 0) {
  if (!reasoningBlock) {
    reasoningBlock = open('reasoning')
    yield { type: 'block-start', index: reasoningBlock.index, blockType: 'reasoning' }
  }
  // …
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts、packages/llm/llm-deepseek/src/translate.ts</p>`
  },
  "row-image": {
    title: "image 块",
    html: `<p>图片不内嵌字节，而是一个<b>附件引用</b>（<code>ImageAttachmentRef</code>）：不可变字节和显示元数据由 attachment 服务持有，块里只是一个持久的指针。这样图片可以进日志、进历史，而不用每次请求都复制一份字节。</p>
<p>块本身是角色中立的（user 和 assistant 内容里都能放），但注释说得很坦白：目前生产 adapter 只声明文本输出，所以实际上只有用户内容带图；assistant 侧的支持是前瞻兼容。</p>
<pre><code>export interface ImageBlock {
  type: 'image'
  /** Immutable bytes and intrinsic display metadata owned by the attachment service. */
  attachment: ImageAttachmentRef
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts</p>`
  },
  "row-tool-call": {
    title: "tool-call 块",
    html: `<p>模型发起的一次工具调用。三个字段：<code>id</code> 是提供商发的调用 id，用来和之后的 tool-result 对上；<code>name</code> 是工具名；<code>arguments</code> 是<b>原始 JSON 字符串</b>——不是解析好的对象。</p>
<p>为什么坚持字符串？因为流式传输时参数是分片到达的（每次一小段 JSON 文本），端到端保持字符串让「拼片段」和「完整块」天然一致；而且解析可能失败（max-tokens 截断的 JSON 就是残缺的），把解析推迟到真正要执行工具时，才能把「解析失败」和「传输失败」区分开。</p>
<pre><code>/** A tool invocation requested by the model. */
export interface ToolCallBlock {
  type: 'tool-call'
  /** Provider-issued call id; correlates with the matching tool result. */
  id: CallId
  name: string
  /** Raw JSON string as produced by the model. */
  arguments: string
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts</p>`
  },
  "row-tool-result": {
    title: "tool-result 块",
    html: `<p>工具执行完回给模型的结果。<code>toolCallId</code> 对应之前 tool-call 的 <code>id</code>；<code>content</code> 又是<b>嵌套的内容块数组</b>——工具结果本身也可以是「文本 + 图片」的混合；<code>isError</code> 标记这次执行是否失败（失败的工具结果也是结果，照常回给模型让它自己补救）。</p>
<p>带工具结果的消息是 user 角色、内容恰好一个 tool-result 块、source 是 <code>{kind:'tool', callId}</code>——<code>createToolResultMessage</code> 把这三件事固定下来，调用方不可能造出「role 是 assistant 的工具结果」这种畸形消息。</p>
<pre><code>export interface ToolResultBlock {
  type: 'tool-result'
  toolCallId: CallId
  content: ContentBlock[]
  isError?: boolean
}

// 构造助手（message.ts）固定 role/source：
export function createToolResultMessage(input: ToolResultMessageInput): ToolResultMessage {
  return createUserMessage({
    source: { kind: 'tool', callId: input.callId },
    content: [{ type: 'tool-result', toolCallId: input.callId, /* … */ }],
  })
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts、packages/llm/llm/src/message.ts</p>`
  },
  "row-block-start": {
    title: "block-start",
    html: `<p>「一个新块开始了」：给出它的 <code>index</code>（流内编号）和 <code>blockType</code>（将是什么类型的块）。之后所有带同 index 的增量都归属这个块——这就是交错流（文本、推理、多个工具调用同时推进）能对上号的机制。</p>
<p>它是可选的：只发增量的协议里，组装器见到陌生 index 的 delta 会自己补建 partial（<code>ensure()</code>）。重复的 block-start 幂等，不会重置已累积的内容。</p>
<pre><code>{ type: 'block-start'; index: number; blockType: ContentBlockType }

// BlockAssembler：
case 'block-start': {
  if (!this.partials.has(chunk.index)) {
    this.order.push(chunk.index)
    this.partials.set(chunk.index, {
      blockType: chunk.blockType, text: '', toolCallArguments: '',
    })
  }
  return
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts、packages/llm/llm/src/assembler.ts</p>`
  },
  "row-text-delta": {
    title: "text-delta",
    html: `<p>可见文本的一小段增量，靠 <code>index</code> 绑到它的块。组装动作就是字符串追加。注意「已被 block-end 关闭的块，后续增量直接忽略」——流里迟到的碎片不能改一个已经定稿的块。</p>
<pre><code>{ type: 'text-delta'; index: number; text: string }

// BlockAssembler：
case 'text-delta':
case 'reasoning-delta': {
  const partial = this.ensure(chunk.index, chunk.type === 'text-delta' ? 'text' : 'reasoning')
  if (partial.block) return // closed by block-end; ignore stragglers
  partial.text += chunk.text
  return
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts、packages/llm/llm/src/assembler.ts</p>`
  },
  "row-reasoning-delta": {
    title: "reasoning-delta",
    html: `<p>推理内容的增量，和 text-delta 同构但归属 reasoning 块。DeepSeek thinking 模式下它先于 text-delta 到达；translate 逐个 wire chunk 产出：<code>reasoning_content</code> → reasoning-delta，<code>content</code> → text-delta，两者各自累积、互不混合。</p>
<pre><code>{ type: 'reasoning-delta'; index: number; text: string }

// translate.ts：
reasoningBlock.text += reasoning
yield { type: 'reasoning-delta', index: reasoningBlock.index, text: reasoning }</code></pre><p class="src">出处：packages/llm/llm/src/types.ts、packages/llm/llm-deepseek/src/translate.ts</p>`
  },
  "row-tool-call-delta": {
    title: "tool-call-delta",
    html: `<p>工具调用的增量：<code>id</code> 每次都带（关联用），<code>name</code> 只在首次出现，<code>argumentsDelta</code> 是参数 JSON 的下一小段文本。组装就是把这些片段<b>拼成完整字符串</b>——契约定下「参数端到端保持原始 JSON 字符串」，所以这里只做追加，绝不中途解析。</p>
<p>如果提供商直接返回解析好的对象（有些 SDK 这么干），契约要求 adapter 在 <code>block-end</code> 时重新字符串化，保证块里躺着的永远是模型产出的原文。</p>
<pre><code>{ type: 'tool-call-delta'; index: number; id: CallId; name?: string; argumentsDelta: string }

// BlockAssembler：
case 'tool-call-delta': {
  const partial = this.ensure(chunk.index, 'tool-call')
  if (partial.block) return
  partial.toolCallId = chunk.id
  if (chunk.name) partial.toolCallName = chunk.name
  partial.toolCallArguments += chunk.argumentsDelta
  return
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts、packages/llm/llm/src/assembler.ts</p><pre class="mermaid">flowchart LR
  D1["delta 片段 1"] --> J["argumentsDelta 逐段追加&lt;br/&gt;（不解析）"]
  D2["delta 片段 2"] --> J
  D3["delta 片段 3"] --> J
  J --> E["block-end&lt;br/&gt;冻结完整块"]
  E --> X["tools 层才 JSON.parse&lt;br/&gt;失败 = 参数问题"]</pre>`
  },
  "row-block-end": {
    title: "block-end",
    html: `<p>「这个块完成了」，并且<b>直接携带组装好的完整块</b>。它是权威的：组装器收到后把 partial 冻结成这个块，之后同 index 的增量一律忽略（「first close wins」）。</p>
<p>为什么增量都攒了还要完整块？双保险：adapter 对「最终长什么样」有最终解释权（比如提供商返回了规范化后的参数），消费方拿到的块不再依赖「增量有没有丢」。增量服务于实时展示，block-end 服务于最终正确性。</p>
<pre><code>{ type: 'block-end'; index: number; block: ContentBlock }

// BlockAssembler：
case 'block-end': {
  const partial = this.ensure(chunk.index, chunk.block.type)
  // First close wins; ignoring re-close stragglers keeps streamed output
  // and the final assembled block in agreement.
  if (partial.block) return
  partial.block = chunk.block
  return
}</code></pre><p class="src">出处：packages/llm/llm/src/types.ts、packages/llm/llm/src/assembler.ts</p>`
  },
  "row-usage": {
    title: "usage",
    html: `<p>token 计量 chunk。契约第一条：<b>usage 必须在 finish 之前，finish 之后什么都没有</b>。为什么强调？因为不同提供商的 usage 出现位置不同——DeepSeek 有时把 usage 附在最后一个内容 chunk 上，有时在 <code>[DONE]</code> 之后再发一个「只有 usage」的尾巴 chunk。</p>
<p>DeepSeek adapter 的做法是把两种形态都归一：遇到 usage 先存起来（后到的覆盖先到的），等到 <code>[DONE]</code> 哨兵才统一吐出 block-end 们 → usage → finish。这样无论上游怎么排，下游看到的顺序永远合法。</p>
<pre><code>// translate.ts —— [DONE] 时的统一收尾：
if (payload === DONE) {
  for (const block of order) {
    yield { type: 'block-end', index: block.index, block: closeBlock(block) }
  }
  if (pendingUsage) yield { type: 'usage', usage: pendingUsage }
  yield { type: 'finish', reason: /* … */ }
  return
}
// 平时：usage 挂在 finish chunk 或尾随的 usage-only chunk 上——都先记下最新的
if (chunk.usage) pendingUsage = mapUsage(chunk.usage)</code></pre><p class="src">出处：packages/llm/llm-deepseek/src/translate.ts</p>`
  },
  "row-finish": {
    title: "finish",
    html: `<p>终止 chunk：<code>reason</code> 说明为什么停，成功的响应还可以带 <code>replayState</code>（回放用的 adapter 私有状态）。它是流的最后一个 chunk，之后绝不再有任何东西——消费方可以把它当「这次调用彻底结束」的硬信号。</p>
<p>两个边界情况值得一提。其一，wire 的 <code>finish_reason</code> 词汇要映射：stop→stop、tool_calls→tool-calls、length→max-tokens，没听过的（content_filter 之类）映射成 <code>error</code>、原值大写当 code。其二，「stop 但一个块都没产出」不是成功的空消息，而是降级成 <code>EMPTY_RESPONSE</code> 错误——提供商声称正常完成却什么也没说，这本身就是故障。</p>
<pre><code>// translate.ts：
const reason = pendingFinish ?? { kind: 'stop' as const }
yield {
  type: 'finish',
  reason: reason.kind === 'stop' &amp;&amp; order.length === 0
    ? { kind: 'error',
        failure: { message: 'model returned a completed response with no content',
                   code: EMPTY_RESPONSE_CODE } }
    : reason,
}

// wire 原因映射：
case 'stop': return { kind: 'stop' }
case 'tool_calls': return { kind: 'tool-calls' }
case 'length': return { kind: 'max-tokens' }
default: return { kind: 'error', failure: { /* code = reason.toUpperCase() */ } }</code></pre><p class="src">出处：packages/llm/llm-deepseek/src/translate.ts</p><pre class="mermaid">flowchart LR
  W["wire finish_reason"] --> M{"mapFinishReason"}
  M -->|"stop / tool_calls / length"| N["对应 kind"]
  M -->|"其它（content_filter…）"| E["error&lt;br/&gt;code = 大写原值"]
  N --> Z{"stop 且零块？"}
  Z -->|"是"| X["error&lt;br/&gt;EMPTY_RESPONSE"]
  Z -->|"否"| F["finish(reason) + replayState?"]</pre>`
  },
};

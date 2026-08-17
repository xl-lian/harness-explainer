window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['index'] = {
  "layer-0": {
    title: "它是什么：插件框架",
    html: `<p>DeepSeek Harness 的底座是一个 vendored 进来的 Cordis 插件系统：<b>每个模块都是一个插件</b>，启动时装到一棵 Context 树上。agent-loop、session、llm、tools 这些「核心模块」并不特殊，它们和你自己写的插件遵守同一套装载规则。</p>
<p>一个服务型插件长这样：继承 <code>Service</code>，用 <code>static inject</code> 声明自己依赖哪些别的积木（没有就启动不了，缺依赖是加载期错误而不是运行期 undefined），再 <code>super(ctx, 'agentLoop')</code> 把自己挂到 <code>ctx.agentLoop</code> 这个名字上。</p>
<p>别人用它时不 import 它的类，而是访问 <code>ctx.agentLoop</code>。所以「换一块积木」= 换一个提供同名服务的插件，所有依赖方一行代码都不用改。这就是 tagline 里「连主循环都是积木」的字面意思。</p>
<pre><code>/** Concrete agent factory and driver service. */
export class AgentLoop extends Service implements AgentFactory {
  static inject = ['agents', 'sessions', 'llm', 'tools', 'systemPrompt']

  constructor(ctx: Context, config: Config) {
    super(ctx, 'agentLoop')
    // …
    ctx.effect(() =&gt; ctx.agents.setFactory(this), 'agentLoop.setFactory()')
    ctx.systemPrompt.variable('provider', context =&gt; context.agent?.options.provider)
    // …
  }
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/index.ts</p>`
  },
  "layer-1": {
    title: "它解决什么问题：把外围标准化",
    html: `<p>裸的大模型只会「文本进、文本出」。要让它干活，需要一整套外围：记住对话（session）、把统一请求翻译成具体厂商的 API（llm）、执行动作（tools）、把这几样反复串起来（agent-loop）。没有这套外围，模型只是一个昂贵的聊天框。</p>
<p>harness 的做法是把每件外围<b>标准化成一个接口</b>。以模型接入为例：接一个新厂商 = 实现一个 <code>LlmAdapter</code>。接口里唯一必须实现的方法是 <code>stream()</code>——收一个组装好的请求，吐一个 chunk 流；其余的（列模型、解析模型元数据、自带重试策略）都有默认实现，按需覆盖。</p>
<p>注册之后，主循环面对的永远是统一的 <code>ctx.llm.stream(request)</code>，它不知道、也不需要知道背后是 DeepSeek 还是别家。换模型供应商是多注册一个 adapter 的事，循环一行不动。</p>
<pre><code>export abstract class LlmAdapter {
  /** Describe one provider route owned by this adapter. */
  providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: provider }
  }

  /** List models this adapter can currently advertise. */
  listModels(_provider: string): Promise&lt;readonly LlmModelInfo[]&gt; {
    return Promise.resolve([])
  }
  // …

  /**
   * Stream one model call as raw chunks. The only required method.
   */
  abstract stream(options: GenerateOptions): AsyncIterable&lt;StreamChunk&gt;
}</code></pre>
<p class="src">出处：packages/llm/llm/src/index.ts</p>`
  },
  "layer-2": {
    title: "最小骨架：四块积木",
    html: `<p>四块积木各管一件事：<b>session</b> 记一切（唯一事实来源），<b>llm</b> 负责问模型，<b>tools</b> 负责动手，<b>agent-loop</b> 负责把它们按固定顺序串起来。看 AgentLoop 的 <code>inject</code> 行就知道它的世界观——它声明自己离不开这五样东西。</p>
<p>为什么说记忆是唯一事实来源？看循环体内那一行：模型每轮看到的历史不是循环在内存里攒的一份数组，而是 <code>this.session.deriveMessages()</code> 从日志<b>重新推导</b>出来的。进程崩溃、换台机器续跑，只要日志在，模型看到的历史就能原样重建。</p>
<p>其余三块都按接口替换：llm 换 adapter，tools 换注册表里的实现，连 agent-loop 本身也只是公共 <code>Agent</code> 契约的一个实现——换一个循环实现，session 里的历史依然有效。</p>
<pre><code>export class AgentLoop extends Service implements AgentFactory {
  static inject = ['agents', 'sessions', 'llm', 'tools', 'systemPrompt']
  // …
}

// 循环体内（ReactLoopAgent.step）：历史永远从 session 派生，请求永远走 llm 服务
const { request, preparedCall } = await this.buildRequest(
  turn, step, assembly.tools, system, this.session.deriveMessages(), signal,
)
// …
const stream = preparedCall?.stream(request) ?? this.loopCtx.llm.stream(request)</code></pre>
<p class="src">出处：packages/core/agent-loop/src/index.ts、packages/core/agent-loop/src/agent.ts</p>
<pre class="mermaid">flowchart LR
  LOOP["agent-loop&lt;br/&gt;循环"] --&gt;|"问模型"| LLM["llm"]
  LOOP --&gt;|"执行工具"| TOOLS["tools"]
  LOOP --&gt;|"记一切"| SESSION["session&lt;br/&gt;唯一事实来源"]
  SESSION --&gt;|"derive 派生历史"| LOOP</pre>`
  },
  "layer-3": {
    title: "两条协作规则：名字 + 事件",
    html: `<p><b>规则一：靠名字找服务。</b>模块用 <code>declare module</code> 把自己的类型合并进 Cordis 的 <code>Context</code> 接口——于是 <code>ctx.web</code>、<code>ctx.llm</code> 都有完整类型提示，但使用方从头到尾没有 import 实现类。配置里换掉实现，类型不变、代码不动。</p>
<p><b>规则二：靠事件做通知。</b>要告诉别人发生了什么就 <code>emit</code>（喊话，不等结果）；要让别人插手改结果就 <code>waterfall</code>（环绕中间件，监听器必须调 <code>next()</code> 委托）。派发方不知道、也不该知道有谁在听。</p>
<p>一个细节：agent 事件的派发器把「事件主体」（哪个 agent）焊进 payload 和作用域里——监听器可以只订阅某一个 agent 的事件，不会被别的 agent 的消息打扰；而且监听器自己抛异常只会记日志，绝不会拖垮主流程。</p>
<pre><code>// 规则一：把服务挂到 Context 类型上（dsh-web 为例）
declare module '@deepseek-ai/cordis' {
  interface Context {
    web: WebRuntime
  }
}

// 规则二：派发器实现（dsh-agent/dispatch）
emit(name, payload) {
  const args: unknown[] = [carrier, name, fused(payload)]
  const callbacks = ctx.events.dispatch('emit', args)
  for (const callback of callbacks) {
    try {
      const returned: unknown = callback(...args)
      void Promise.resolve(returned).catch((error: unknown) =&gt; {
        ctx.logger.warn(\`agent event "\${name}" listener rejected: \${String(error)}\`)
      })
    } catch (error: unknown) { /* 同步抛异常同样只记日志 */ }
  }
}</code></pre>
<p class="src">出处：packages/web/web/src/index.ts、packages/core/agent/src/dispatch.ts</p>`
  },
  "layer-4": {
    title: "一次对话怎么跑：turn / step",
    html: `<p>你发一句话，循环开一个 <b>turn</b>（回合）；回合里反复走 <b>step</b>：认领输入 → 问模型 → 执行它要调的工具 → 把结果记下来 → 再问一次……直到模型不再要工具、收件箱也没有排队的输入，回合才关。</p>
<p>关键纪律：<b>每个动作都先写进 session 日志再往下走</b>。turn/start、step/start、user/message、assistant/chunk、assistant/message、tool/call、tool/result、step/end、turn/end——一个不落。这就是「模型可见 ⟺ 已入账」：模型看到的一切都能从日志重建，没入账的东西模型永远看不到。</p>
<p>收尾前还有一个 <code>agent/turn-stopping</code> 检查点：插件可以在此刻 <code>steer()</code> 塞一条新消息进来，机器重读收件箱发现有货就再走一步，没有才真正关回合。注意 finally 里 <code>step/end</code> 的保证——哪怕中间炸了，边界事件也成对入账。</p>
<pre><code>while (true) {
  signal.throwIfAborted()
  const step = phase.step + 1
  const decision = await this.preStep(target, { turn, step })
  if (decision.kind === 'reject') {
    turnEnds = { kind: 'blocked' }
    return false
  }
  // …
  this.session.append('step/start', { turn, step })
  try {
    for (const message of decision.messages) {
      this.session.append('user/message', message, { surfaceOp: 'append' })
    }
    const stepEnd = await this.step(decision.assembly)
    // …
  } finally {
    this.session.append('step/end', { turn, step })
  }
  if (turnEnds &amp;&amp; this.inbox.nextStep.length === 0) {
    await this.dispatch.serial('agent/turn-stopping', { turn, signal })
  }
  if (turnEnds &amp;&amp; this.inbox.nextStep.length === 0) break
  target = 'next-step'
}</code></pre>
<p class="src">出处：packages/core/agent-loop/src/agent.ts（ReactLoopAgent.turn）</p>
<pre class="mermaid">flowchart LR
  A["认领输入"] --&gt; B["问模型一次&lt;br/&gt;（一个 step）"]
  B --&gt; C{"模型要调工具？"}
  C --&gt;|"是"| D["执行工具&lt;br/&gt;结果入账"]
  D --&gt; B
  C --&gt;|"否"| E["turn-stopping&lt;br/&gt;收尾检查"]
  E --&gt; F["turn/end&lt;br/&gt;关回合"]</pre>`
  },
  "layer-5": {
    title: "怎么拼积木：profile / bundle / patch",
    html: `<p>启动哪些插件不写死在代码里，而是<b>按层叠配置</b>：dsh-base 打底（模型、工具、持久化、沙箱、审批全在这层），上面依次盖应用 bundle（web-app / headless）、profile 的 cordis.patch.yml、home 层 patch、命令行 --patch。</p>
<p>patch 的粒度是「行」：每行一个 <code>id</code>，后层用同一个 id 覆盖前层的<b>整行</b> config——last write wins，不是深合并。文件头注释说得很直白：后层按 id 寻址前层的行。</p>
<p>所以「换模型」= 改 <code>agent-default-model</code> 那行的 config；「关掉某个工具」= 把那行 <code>disabled</code>；「换沙箱」= 换掉 sandbox 那行的 name。大多数时候，定制一个 agent 就是写 YAML，不写代码。</p>
<pre><code># dsh-base bundle patch：每个 profile 共享的核心
- insert:
    - id: llm
      name: '@deepseek-ai/dsh-llm'

    - id: session
      name: '@deepseek-ai/dsh-session'

    # …（持久化、沙箱、审批、几十个工具行）…

    - id: agent-default-model
      name: '@deepseek-ai/dsh-agent-default-model'
      config:
        provider: deepseek-official
        model: deepseek-v4-flash

    - id: agent-loop
      name: '@deepseek-ai/dsh-agent-loop'
      config:
        agents: []</code></pre>
<p class="src">出处：packages/bundle/base/cordis.patch.yml</p>`
  },
  "layer-6": {
    title: "怎么扩展 / 替换：能力三件套",
    html: `<p>每种「能力」（web 访问、shell、子代理……）都拆成三块：<b>Service Definition</b>（声明接口和 ctx key，带注册表）、<b>Service Provider</b>（真干活的实现，可同时注册多个）、<b>Consumer</b>（通常是模型可见的工具）。</p>
<p>以 web 为例：<code>dsh-web</code> 是定义——提供 <code>ctx.web</code> 和 provider 注册表；<code>web-search-deepseek</code> 这类包是 provider——调 <code>registerSearchProvider()</code> 把自己塞进注册表；<code>tool-web</code> 是 Consumer——模型可见的 <code>web_search</code> 工具，内部用 <code>ctx.web</code> 搜。</p>
<p>这套拆分换来两个自由度：<b>换实现</b>时定义和使用都不动（把 DeepSeek 搜索换成 Perplexity 就是注册另一个 provider）；<b>造新能力</b>时三件套一起造，缺任何一角都不算一个完整的 seam。注册表拒绝重复 id、返回 disposer 随 fiber 回收——插件热重载后注册不会泄漏。</p>
<pre><code>declare module '@deepseek-ai/cordis' {
  interface Context {
    web: WebRuntime   // 定义：ctx.web 这个插槽
  }
}

export class WebRuntime extends Service {
  private searchProviders = new Map&lt;string, WebSearchProvider&gt;()
  // …

  /** Register a search provider. Returns a disposer; disposed with the calling fiber. */
  registerSearchProvider(provider: WebSearchProvider): () =&gt; void {
    return this.registerProvider(this.searchProviders, provider)
  }

  private registerProvider(store, provider) {
    if (store.has(provider.id)) {
      throw new WebError(\`a web provider with id "\${provider.id}" is already registered\`, 'WEB_DUPLICATE_PROVIDER')
    }
    const dispose = this.ctx.effect(function* () {
      store.set(provider.id, provider)
      yield () =&gt; store.delete(provider.id)   // fiber 回收时自动注销
    }, 'web.registerProvider()')
    return () =&gt; void dispose()
  }
}</code></pre>
<p class="src">出处：packages/web/web/src/index.ts</p>`
  },
};

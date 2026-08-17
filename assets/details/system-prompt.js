window.DSH_DETAILS = window.DSH_DETAILS || {};
window.DSH_DETAILS['system-prompt'] = {
  "layer-0": {
    title: "它是个拼装工",
    html: `<p>system-prompt 自己几乎不「写」提示词。它维护一个注册表：插件往里塞 prompt 段、动态上下文、工具 schema provider、变量 provider；每次模型请求前调用一次 <code>assemble()</code>，把这些零散贡献收拢成一个 <code>PromptAssembly</code>——段、上下文、工具、变量四件事。</p>
<p>为什么值得单独一个包？因为「系统提示词」天然的属主是模糊的：人设是部署方写的，工具说明是工具注册表给的，时间/工作区上下文是运行时给的。谁独占都会挡住别人。拼装工模式让每个来源只交一小段，最终长什么样由排序和组装决定。</p>
<p>注意组装结果里段文本可能还带着 <code>{{variable}}</code> 占位符——组装只负责「收集和排序」，插值是后面 <code>renderPrompt</code> 的事。收集与渲染分离，变量才能在组装时才求值。</p>
<pre><code>export interface PromptAssembly {
  sections: AssembledSection[]
  contexts: AssembledContext[]
  tools: ToolSchema[]
  variables: Record&lt;string, string | undefined&gt;
}

export class SystemPrompt extends Service {
  // …
  async assemble(context: AssembleContext = {}): Promise&lt;PromptAssembly&gt; {
    // 收集全局 + scoped 的贡献，排序，跑瀑布，强制 complete 段
  }
}</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "layer-1": {
    title: "片段有顺序（order）",
    html: `<p>每个段带一个 <code>order</code>，拼接时按升序排。这不是实现细节，而是公约：<code>-100</code> 留给 harness 身份（"You are an AI agent powered by DeepSeek Harness."），<code>0</code> 是部署人设（persona），工具指导占 <code>100–199</code>。新插件要写段时，按公约选区间就能插到正确的相对位置，不需要知道别人写了什么。</p>
<p>排序用的是稳定的值排序（<code>a.order - b.order</code>），同 order 的段之间相对顺序不变。order 必须是有限数，<code>NaN</code>/<code>Infinity</code> 注册时直接抛错——不然排序结果会依赖引擎实现，不可复现。</p>
<pre><code>/** Prompt order of the persona slot; the first section a model reads. */
export const PERSONA_ORDER = 0

// 构造函数里注册 harness 身份段：
this.section({
  name: 'harness:identity',
  order: -100,
  text: 'You are an AI agent powered by DeepSeek Harness.',
})

// assemble() 里：
const sectionDefinitions = [...sectionByName.values()].sort((a, b) =&gt; a.order - b.order)</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "layer-2": {
    title: "片段可以「动态」或「完整」",
    html: `<p>段的 <code>text</code> 有两种形态：一个字符串，或者一个函数 <code>(context: AssembleContext) =&gt; string</code>。函数形态在<b>每次组装时</b>重新求值——所以「当前 git 分支」「工作区路径」这类每次都可能变的东西，注册一次函数就行，不用每次请求前重新注册。</p>
<p>文本里可以写 <code>{{variable}}</code> 占位符，组装时不展开，等 <code>renderPrompt</code> 统一插值。插值是严格的：未知变量、变量没值、写法畸形（比如 <code>{{}}</code>）都会抛错，而不是悄悄留着一个 <code>{{foo}}</code> 发给模型——模型看到畸形的提示词不会报错，只会表现变差，所以这里选择「fail loud」。</p>
<p><code>complete: true</code> 是另一个开关：这个段宣称「我就是完整的系统提示词」，组装完其他段都被它顶替（详见术语 complete）。</p>
<pre><code>readonly text: string | ((context: AssembleContext) =&gt; string)

// assemble() 里求值：
const sections = sectionDefinitions.map((section) =&gt; ({
  name: section.name,
  text: typeof section.text === 'function' ? section.text(context) : section.text,
}))

// renderPrompt() 里插值并拼接：
return assembly.sections
  .map(section =&gt; interpolate(section, assembly.variables, 'section'))
  .filter(text =&gt; text.length &gt; 0)
  .join('\\n\\n')</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "layer-3": {
    title: "拼接是可插手的",
    html: `<p>组装不是黑盒。收拢完所有贡献之后、返回之前，会跑一个 <code>system-prompt/assemble</code> <b>waterfall</b>（瀑布事件）：每个监听器拿到当前的 assembly，改写后传给下一个，返回值是权威的——不是「建议」，是真的用你改完的版本。</p>
<p>这让插件能做「全局改写」类的事：加一段统一的安全须知、按当前模式删掉某些工具、把整个 prompt 换掉。瀑布是 scope 过滤的：scoped 监听器只收到自己作用域的组装，不会误伤别的 agent。</p>
<p>有个例外保护：<code>complete</code> 段在瀑布之后会被恢复，所以监听器再强势也无法顶替一个声明了 complete 的 prompt。</p>
<pre><code>// 事件声明（cordis 的 Events 接口合并）：
'system-prompt/assemble'(
  this: Scoped&lt;SystemPrompt&gt;,
  assembly: PromptAssembly,
  context: AssembleContext,
  next: () =&gt; Promise&lt;PromptAssembly&gt;,
): Promise&lt;PromptAssembly&gt;

// assemble() 尾部：
const transformed = await this.ctx.waterfall(
  scopeTarget(this, scope), 'system-prompt/assemble', assembly, context,
  () =&gt; Promise.resolve(assembly),
)</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p><pre class="mermaid">flowchart LR
  REG["各插件注册的贡献"] --> COL["assemble()&lt;br/&gt;收集 · 排序 · 求值"]
  COL --> WF["system-prompt/assemble 瀑布&lt;br/&gt;监听器逐个改写"]
  WF --> CP{"有 complete 段？"}
  CP -->|"有"| ONE["恢复为该段&lt;br/&gt;（唯一 prompt 段）"]
  CP -->|"无"| OUT["返回改写后的 assembly"]
  ONE --> OUT</pre>`
  },
  "layer-4": {
    title: "每个 agent 可以有自己的版本",
    html: `<p>注册段的时候，注册动作发生在某个 cordis context 里；如果这个 context 属于某个 agent 的作用域，这个段就是 <b>scoped 段</b>，只对那个 agent 的组装生效。同名的 scoped 段会<b>遮蔽（shadow）</b>全局段——不是追加，是顶替。</p>
<p>per-agent 人设就是这么实现的：全局有一个叫 <code>deployment:persona</code> 的 order-0 段；某 agent 想换人设，就在自己的 <code>agent.ctx</code> 里注册一个同名段。两边叫同一个名字是关键——名字相同才构成「替换」，否则会变成两段并存、模型读到两版人设。</p>
<p>重复注册的报错信息也体现了这个设计：全局重复注册同名段时，错误会提示你「想要 per-agent 覆盖的话，请通过那个 agent 的 <code>agent.ctx</code> 注册」。</p>
<pre><code>export const PERSONA_SECTION = 'deployment:persona'
export const PERSONA_ORDER = 0

// 重复注册的诊断（全局层）：
// prompt section "deployment:persona" is already registered
// (for a per-agent override, register through that agent's \`agent.ctx\` instead)

// assemble() 里：scoped 段在排序前遮蔽同名全局段
const sectionByName = this.layers.merge(scope, layer =&gt; layer.sections)</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "layer-5": {
    title: "结果要入账",
    html: `<p>渲染好的 system 文本和最终工具 schema 不会「发出去就完了」——它们作为 <code>request/header</code> 事件写进 session 日志。harness 有一条铁律：<b>模型可见 ⟺ 日志可重建</b>，任何进了模型请求的东西都必须能从日志里还原出来，系统提示词也不例外。</p>
<p>入账不是每次都写。agent-loop 维护一个 baseline：本次请求的 header 和上一次一样就不写；不一样才追加一条 <code>reason: 'change'</code> 的快照。日志因此保持紧凑，而任意时刻的「当时模型看到了什么」都能用最近一条 header 重建。</p>
<pre><code>// agent-loop 里：
const header = canonicalHeader({
  config,
  ...system ? { system } : {},
  ...tools.length &gt; 0 ? { tools } : {},
})
const baseline = this.session.requestHeader()
if (!this.requestHeaderLogged) {
  this.session.append('request/header', { header, reason: baseline === undefined ? 'initial' : 'resume' })
} else if (baseline === undefined || !headerEquals(baseline, header)) {
  this.session.append('request/header', { header, reason: 'change' })
}</code></pre><p class="src">出处：packages/core/agent-loop/src/agent.ts</p>`
  },
  "term-PromptSection": {
    title: "PromptSection",
    html: `<p>组装的最小单元：一段有名字、有顺序的提示词。<code>name</code> 全局唯一，重复注册直接抛错——这是「遮蔽」机制的反面：同名 scoped 段是合法的替换，同名全局段几乎一定是两个插件撞了车，必须 fail loud。</p>
<p><code>order</code> 决定拼接位置（升序）；<code>text</code> 是静态字符串或每次组装求值的函数；<code>complete</code> 声明「我是唯一段」。四个字段就概括了「一段提示词该怎么进最终的 system」。</p>
<pre><code>export interface PromptSection {
  /** Unique name — a duplicate registration throws. */
  readonly name: string
  /** Sections are concatenated in ascending order. Convention: -100 is the
   *  harness identity, 0 the deployment persona, tool guidance uses 100–199. */
  readonly order: number
  /** Static text or a provider evaluated at each assembly. May reference {{variable}}s. */
  readonly text: string | ((context: AssembleContext) =&gt; string)
  /** Treat this contribution as the complete system prompt. */
  readonly complete?: boolean
}</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "term-PromptContext": {
    title: "PromptContext",
    html: `<p>PromptContext 和 PromptSection 长得很像（name/order/text），但去向不同：section 拼进 <b>system 提示词</b>，context 拼成一条 <b>user 角色的「运行时上下文快照」</b>——当前时间、工作区状态这类「每次请求都可能变、模型需要知道但不是人设」的事实。</p>
<p>快照拼好后会带一句固定前缀「This snapshot supersedes earlier runtime-context snapshots」——新快照取代旧快照，模型不用调和两个版本的时间。返回空文本的 context 不贡献内容，所以「现在没什么可报告的」是合法状态。</p>
<pre><code>/** Dynamic model context materialized as a durable user-role snapshot. */
export interface PromptContext {
  readonly name: string
  /** Contexts are joined in ascending order. */
  readonly order: number
  /** Static text or a provider evaluated for each assembly. Empty text contributes nothing. */
  readonly text: string | ((context: AssembleContext) =&gt; string)
}</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "term-AssembleContext": {
    title: "AssembleContext",
    html: `<p>一次组装的「参数包」。最重要的字段是 <code>scope</code>：它决定这次组装拉进哪些 provider、哪些瀑布监听器能听到。不传 scope 就是纯全局组装——只有全局段、全局变量、不带作用域的监听器参与；传了某个 agent 的 scope，它的 scoped 段就会遮蔽同名全局段。</p>
<p><code>signal</code> 是这次组装的取消信号，只控制这一次显式的组装请求，监听器不许把它存起来控制后续的轮次。接口是「merge-extensible」的：插件可以通过接口合并往上加自己的字段，在 provider 和监听器之间传话。</p>
<pre><code>/** Merge-extensible context for one prompt assembly. */
export interface AssembleContext {
  /** Scope whose providers and waterfall listeners participate. When absent,
   *  only global providers and subject-less listeners participate. */
  scope?: ScopeKey
  /** Explicit control signal for the turn that requested this assembly, when any. */
  signal?: AbortSignal
}</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "term-ToolSchema": {
    title: "ToolSchema",
    html: `<p>发给模型的工具描述三件套：<code>name</code>、<code>description</code>、<code>parameters</code>（JSON Schema）。它定义在 <b>llm 包</b>而不是 tools 包，因为它是 <code>GenerateOptions</code> 的一部分——请求词汇的一员；tools 包和 system-prompt 包都从 llm 包引入它。</p>
<p>system-prompt 收集 schema 时会做一件事：<code>structuredClone(parameters)</code> 把参数 schema 深拷贝一份再放进 assembly。这样 provider 手里的原始对象之后被改掉，也不会污染已经发出去的请求——请求一旦组好就是一份快照。</p>
<pre><code>/** JSON-schema description of a tool, as sent to the model. */
export interface ToolSchema {
  name: string
  description: string
  /** JSON Schema object for the arguments. */
  parameters: Record&lt;string, unknown&gt;
}

// system-prompt 收集时脱钩：
const schemas = result.schemas.map(({ name, description, parameters }): ToolSchema =&gt; ({
  name, description, parameters: structuredClone(parameters),
}))</code></pre><p class="src">出处：packages/llm/llm/src/types.ts、packages/core/system-prompt/src/index.ts</p>`
  },
  "term-complete": {
    title: "complete",
    html: `<p>一个段标记 <code>complete: true</code>，意思是「别拼了，我就是整个系统提示词」。但它不是粗暴地短路：组装<b>照常跑完整个协作瀑布</b>，因为工具 schema、动态上下文、变量仍然需要被解析出来；只是瀑布结束后，sections 被恢复成这一个段。</p>
<p>为什么需要这个机制？有些场景（子代理、外部系统接入）提示词是外部整体给定的，拆开让各插件贡献反而出错；但工具列表和变量插值还是 harness 的活。complete 就是「prompt 我自带，其余照旧」。</p>
<p>边界情况：同一作用域里出现<b>两个</b>生效的 complete 段，组装直接抛错——「谁才是完整 prompt」没有答案，不能悄悄选一个。</p>
<pre><code>const completeSections = sectionDefinitions.filter(section =&gt; section.complete === true)
if (completeSections.length &gt; 1) {
  throw new Error(\`multiple complete prompt sections are active: \${completeSections.map(s =&gt; JSON.stringify(s.name)).join(', ')}\`)
}
// …正常跑瀑布…
const transformed = await this.ctx.waterfall(/* system-prompt/assemble */)
// 瀑布之后恢复 complete 段为唯一 section：
return {
  ...transformed,
  sections: completeSection === undefined ? transformed.sections : [completeSection],
}</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p><pre class="mermaid">flowchart LR
  A["收集所有段"] --> B{"complete 段个数"}
  B -->|"&gt; 1"| E["抛错"]
  B -->|"0 或 1"| C["照常跑瀑布&lt;br/&gt;解析工具/上下文/变量"]
  C --> D{"有 complete？"}
  D -->|"有"| F["sections = 仅该段"]
  D -->|"无"| G["sections = 瀑布结果"]</pre>`
  },
  "term-shadowing": {
    title: "shadowing（遮蔽）",
    html: `<p>遮蔽是 scope 系统的核心语义：组装时把「全局层 + 沿作用域链的各 scoped 层」按名字合并，<b>同名条目里离作用域最近的赢</b>。于是 agent 注册一个同名段/变量，效果就是「只对我换成我的版本」，全局注册原封不动，其他 agent 也不受影响。</p>
<p>变量也是同样规则，而且合并顺序有讲究：先放全局变量，再沿作用域链<b>从远到近</b>覆盖，保证最近的作用域最后写、最终胜出。遮蔽只发生在「按名字合并」的条目上（段、上下文、变量）；工具 provider 是追加制的，全局和 scoped 的贡献都会生效。</p>
<pre><code>// Scoped variables shadow globals.
const variables: Record&lt;string, string | undefined&gt; = {}
for (const [name, provider] of this.layers.global.variables.entries()) {
  variables[name] = provider(context)
}
// Scope-chain variables, farthest first, so the nearest scope wins a name.
for (const layer of scopeLayers) {
  for (const [name, provider] of layer.variables.entries()) {
    variables[name] = provider(context)
  }
}
// Scoped sections shadow globals before the stable order sort.
const sectionByName = this.layers.merge(scope, layer =&gt; layer.sections)</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p><pre class="mermaid">flowchart LR
  G["全局层&lt;br/&gt;persona = 部署版"] --> S["agent 作用域层&lt;br/&gt;persona = agent 版"]
  S --> M["merge(scope)：按名字合并&lt;br/&gt;近者胜"]
  M --> R["该 agent 的组装&lt;br/&gt;只看到 agent 版 persona"]</pre>`
  },
  "row--100": {
    title: "order = -100：harness 身份",
    html: `<p>第一段永远是「你是谁」：<code>You are an AI agent powered by DeepSeek Harness.</code>。它在 <code>SystemPrompt</code> 的构造函数里注册，固定在 order -100，排在人设之前——模型先读到「我是运行在 DeepSeek Harness 上的 agent」，再读到「本次部署里我是怎样的角色」。</p>
<p>可以用配置 <code>includeHarnessIdentity: false</code> 关掉。注释里特别说明：这段身份故意由 system-prompt 自己注册、不挂在某个 loop 插件上，这样换 loop 插件不会把身份弄丢。</p>
<pre><code>// Keep harness-owned openers independent of the selected loop plugin.
if (config.includeHarnessIdentity ?? true) {
  this.section({
    name: 'harness:identity',
    order: -100,
    text: 'You are an AI agent powered by DeepSeek Harness.',
  })
}</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "row-0": {
    title: "order = 0：部署人设（persona）",
    html: `<p>order 0 是给人设预留的「槽位」，段名固定为 <code>deployment:persona</code>。为什么要把名字和位置导出成常量？因为「替换」要靠<b>同名</b>触发：agent 想覆盖人设，就注册一个叫 <code>deployment:persona</code> 的 scoped 段，遮蔽掉全局版。两边如果各叫各的名字，结果会是人设出现两遍而不是被替换。</p>
<p>配置项 <code>persona</code> 就是部署方写人设模板的地方，可以引用 <code>{{variable}}</code>，插值是严格的（写错变量名直接报错）。注释称人设是「模型读到的第一段」——身份段虽然 order 更小，但它是固定的一句；人设是部署方真正控制的开场白。</p>
<pre><code>export const PERSONA_SECTION = 'deployment:persona'
export const PERSONA_ORDER = 0

// 配置契约：
/** Deployment-wide order-0 persona template. A scoped section named
 *  \`deployment:persona\` shadows it; {{variable}} references are strict. */
persona?: string</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "row-100–199": {
    title: "order = 100–199：工具指导",
    html: `<p>工具相关的提示词（「什么时候该用哪个工具」「工具使用的规矩」）约定放在 100–199 这个区间：排在身份和人设<b>之后</b>。人设回答「你是谁」，工具指导回答「你怎么干活」，先立人设再讲规矩，顺序反了模型容易把工具规矩当成性格的一部分。</p>
<p>注意区分两个「工具顺序」：这里是<b>提示词段</b>的 order 区间；另外工具 <b>schema</b> 发给模型时的先后顺序由配置 <code>toolOrder</code> 控制——列出的工具按列出顺序，没列出的插在 <code>&lt;unlisted-tools&gt;</code> 标记处并按名字字典序排，保证任何机器上顺序一致。</p>
<pre><code>export const TOOL_ORDER_REST = '&lt;unlisted-tools&gt;'

function orderTools(tools, toolOrder, knownNames) {
  if (toolOrder === undefined) return tools.sort(compareToolNames)
  // 未列出的工具按字典序插入 rest 标记处：
  const listed = new Set(toolOrder)
  const rest = tools.filter(tool =&gt; !listed.has(tool.name)).sort(compareToolNames)
  return toolOrder.flatMap(name =&gt;
    name === TOOL_ORDER_REST ? rest : tools.filter(tool =&gt; tool.name === name))
}</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
  "row-其它负 order": {
    title: "其它负 order：在人设之前渲染",
    html: `<p>负 order 不只有 -100。任何负数都排在人设（order 0）之前，这是公约明确允许的位置：「other negative orders also render before the persona」。如果某个插件的内容比人设更基础（比如「输出语言约定」「部署环境的硬性事实」），给它一个负 order 即可，不用挤占 -100。</p>
<p>为什么不设一个「最小值」？因为相对顺序才是语义：-100 是身份，-50 比人设靠前但比身份靠后，具体数值没有含义，只有先后关系有含义。排序按数值升序且稳定，同 order 段保持注册顺序。</p>
<pre><code>/**
 * Sections are concatenated in ascending order. Convention: \`-100\` is the
 * harness identity, \`0\` the deployment persona, tool guidance uses 100–199;
 * other negative orders also render before the persona.
 */
readonly order: number

// 排序（assemble 内）：
const sectionDefinitions = [...sectionByName.values()].sort((a, b) =&gt; a.order - b.order)</code></pre><p class="src">出处：packages/core/system-prompt/src/index.ts</p>`
  },
};

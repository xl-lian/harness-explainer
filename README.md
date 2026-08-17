# DeepSeek Harness 逐模块详解（静态站）

纯静态网页，**无构建步骤、无运行时依赖**（Mermaid 已本地化，离线也能渲染图）。
10 个页面、25 张 Mermaid 架构图 / 时序图，逐模块讲解 harness 的核心脊柱与记忆链。

## 本地预览

```sh
python3 -m http.server 8090
# 打开 http://127.0.0.1:8090/
```

## 用 GitHub Pages 部署

1. 新建一个仓库，把**本目录的内容**（`index.html`、`modules/`、`assets/`）作为仓库根 push 上去。
2. 打开仓库 **Settings → Pages**，Source 选 `main` 分支的 `/ (root)`。
3. 等构建完成，访问 `https://<用户名>.github.io/<仓库名>/`。

### 说明

- 目录里的空文件 `.nojekyll` 告诉 GitHub Pages **不要用 Jekyll 处理**，直接原样服务静态文件（避免 Jekyll 改写或跳过任何内容）。
- 如果想作为**子目录**放进已有仓库：把 Pages 的 source 指到该子目录，或把内容放进仓库的 `/docs` 目录并选 `/docs` 作为 source。
- 站点完全自包含：`assets/mermaid.min.js` 是本地渲染器，不依赖任何 CDN。

## 目录结构

```
index.html                 首页（总体架构 + 导读）
modules/
  session.html             ① 会话日志
  system-prompt.html       ② 系统提示词
  llm.html                 ③ LLM 适配
  tools.html               ④ 工具
  agent.html               ⑤ Agent 接口与作用域
  agent-loop.html          ⑥ 主循环
  persistence.html         ⑦ 持久化
  compaction.html          ⑧ 压缩
  session-query.html       ⑨ 检索
assets/
  site.css                 共享样式
  nav.js                   侧边栏导航
  mermaid.min.js           本地化 Mermaid 渲染器
```

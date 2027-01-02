# Flock

**让你的 AI 编程助手，从“单打独斗的命令行”变成“井然有序的并行研发团队”。**

[![CI](https://github.com/danmuking/flock/actions/workflows/ci.yml/badge.svg)](https://github.com/danmuking/flock/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Flock 是一款开源的多智能体协作工作台。你可以直接复用本机已有的 **Claude Code、Codex、Gemini、Cursor Agent、CodeBuddy** 等订阅工具，在一个极简、克制的桌面工作区里同时指挥多个 Bot 并行开发、审查代码、联调页面、自动执行定时任务，并随时在多台设备与手机端掌控全局。

![Flock Workspace](docs/screenshots/03-chat-and-code-editor.png)

---

## 为什么做 Flock？

当你同时用多个 AI 编程工具干活时，往往很快会陷入这些混乱：

- **终端标签页爆炸**：开 5 个终端跑 5 个任务，切来切去忘了谁在改哪个分支、哪一步卡住了。
- **代码互相踩踏**：同一个仓库不敢同时跑多个 Agent，只能串行排队，或者手动折腾 `git stash` 和分支切换。
- **过程太吵，重点被淹没**：满屏滚动的读文件日志里，真正改了哪几行代码反而找不到。
- **改坏了难回退**：AI 一轮操作动了十几个文件，想撤销重来却发现工作区已经一团乱。
- **离开电脑就失联**：长任务跑了二十分钟，出门吃顿饭回来才发现它早在第 3 分钟就卡在一次权限确认上。

**Flock 就是为解决这些问题而生的。** 它不替换你喜欢的 AI 模型，也不赚取 API 差价，而是为你提供一套真正顺手的**多 Bot 编排、审查与交付体验**。

---

## 核心产品体验

### 1. 多 Bot 并行协作，告别分支打架
每个 Bot 都拥有完全独立的工作空间，互不干扰。你可以同时让一个 Bot 重构后端接口、一个 Bot 修前端样式、另一个 Bot 补单元测试；甚至可以让**主 Bot 自动拆解任务并派发给子任务 Bot**，空闲的 Bot 会被智能复用，保留上下文继续干活。

![Delegated Tasks Panel](docs/screenshots/08-delegated-tasks-panel.png)

### 2. 专注的对话流，敢放心让 AI 动手
- **高信号思考与折叠 Diff**：日常读文件、检索等低噪音操作自动收纳，真正的代码修改以紧凑的 Diff 卡片呈现，点开即看高亮变更。
- **每轮自动 Checkpoint，一键回滚**：每次发指令前自动留存快照，AI 改偏了可以随时一键回到任意一轮对话之前，代码和会话同步复原。
- **丝滑的上下文输入**：输入 `/` 快速调用自定义技能或压缩上下文，输入 `@` 直接引用文件、其他 Bot、当前 Diff 或报错日志；支持直接粘贴或拖拽截图提问。

![Structured Chat and Checkpoints](docs/screenshots/10-p0-chat-checkpoints-image.png)

### 3. 一体化审查、编辑与“所见即所得”的浏览器视觉
不用在聊天窗口、编辑器、浏览器和终端之间反复横跳：
- **代码审查与一键交付**：在右侧面板直接查看全量 Diff、针对具体代码行发表评论让 Bot 修改，确认无误后一键合并分支或创建 PR。
- **内置编辑器与富预览**：支持 20+ 语言高亮与自动保存，打开 Markdown、SVG、CSV、PDF 或图片时直接渲染预览。
- **实时浏览器预览与圈选标注**：为 Bot 挂载实时页面预览，看到界面哪里不对，直接在画面上**框选区域并写一句批注**，Flock 会自动把元素信息、截图和控制台报错打包发给 Bot 修复。

### 4. 让每个 Bot 拥有长期记忆与专属人设
每个 Bot 都有独立持久化的记忆空间（人设规范、用户习惯、项目经验与主题笔记），不随单次会话清空，也不会污染你的代码仓库。支持随时编辑、自动整理（Tidy）以及历史版本一键撤销。

### 5. 任务池、定时自动化与外部消息频道
- **统一任务池（Jobs）**：内置待办清单，同时支持接入 GitHub Issues 或自定义 Webhook 任务源，看到任务直接一键派发给新建或空闲的 Bot。
- **定时任务（Automations）**：配置定时巡检、每日代码汇总、依赖更新等例行工作，支持前置条件检查（不满足条件自动跳过，不浪费额度），每次执行记录均可一键直达对应工作区。
- **外部消息频道（Channels）**：支持接入 Slack、Telegram、Discord 等常用协作工具，在聊天软件里直接向你的 Bot 下达指令或接收汇报。

![Scheduled Automations](docs/screenshots/04-scheduled-automations.png)

### 6. 跨设备协同，手机也能随时掌控
把家里的 Mac、公司的开发机和云端服务器连进同一个工作台：在任意设备上统一调度不同机器上的 Bot。外出时用手机浏览器打开（支持添加到主屏幕作为独立应用），随时查看任务进度、回复追问或批准敏感操作。

### 7. 开放生态，无缝兼容你现有的工作流
- **复用现有订阅**：自动检测本机已安装的 AI 编程 CLI，内置账号用量与配额查看，零额外订阅成本。
- **即插即用的 Skills 与 MCP**：自动发现项目中已有的 `.claude`、`.cursor`、`.codex`、`.flock` 技能文件；在设置中可视化管理外部 MCP 工具服务，支持一键连通性测试与标准 `mcp.json` 导入。
- **为长时间使用而打磨**：提供 Geist 浅色、Stealth 暗色与跟随系统三种外观，支持自由调节对话字号、桌面通知提醒、自定义发送快捷键，以及不打扰视线的迷你悬浮状态条（HUD）。

![Stealth Dark Mode](docs/screenshots/07-stealth-dark-workspace.png)

> 想查看更多界面细节与使用场景，请查阅 [界面全景展示（UI Showcase）](docs/UI_SHOWCASE.md)。

---

## 适合谁使用？

- **同时推进多条线的独立开发者**：一边让 Bot 写新功能，一边让另一个 Bot 修线上 Bug，效率倍增且不乱分支。
- **高频使用 Claude Code / Codex / Cursor 的重度用户**：厌倦了黑框终端和零散窗口，希望有一个像现代 IDE 一样安静、可控的统一工作台。
- **需要审查与编排多个任务的 Tech Lead**：把繁琐的调研、初稿编写、单测补齐交给并行 Bot，自己专注架构决策与最终 Diff 审查。

---

## 快速开始

### 环境准备
确保本机已安装 [Node.js 22+](https://nodejs.org/)、[pnpm](https://pnpm.io/)、[Rust](https://www.rust-lang.org/)，以及至少一个你常用的 AI 编程工具（如 `claude`、`codex`、`cursor-agent`、`gemini` 等）。

### 3 步启动体验

```bash
# 1. 安装依赖
pnpm install

# 2. 启动后台引擎
pnpm dev:daemon

# 3. 启动桌面应用（新开一个终端窗口）
pnpm dev:desktop
```

首次打开时，Flock 会引导你创建第一个 Bot：选定项目目录、挑选已安装的 AI 工具和模型，即可开始对话与并行协作。

### 多设备与远程部署
如果你想在云端部署并连接多台 Mac/Linux 开发机，或在手机端随时访问 Flock，请参考 [多设备与服务端部署指南](SERVER_DEPLOY.md)。

---

## 参与贡献

欢迎提交 Issue 反馈使用体验、提出产品建议，或直接发起 Pull Request 一起完善 Flock。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

# Flock UI Showcase — 界面场景全景文档

> 本文档持续维护 Flock 当前各核心业务场景的真实界面截图（Geist Monochrome Light + Stealth Dark 极简双色体系），方便快速回顾产品形态、验证视觉一致性与迭代回归。
>
> **最后更新**：2026-12-25（基于 `main` 最新构建，分辨率 `1280×800`）

---

## 场景总览

| 序号 | 场景 | 核心能力展示 |
| :--- | :--- | :--- |
| 01 | [首次引导 & 新建 Bot 配置弹窗](#1-首次引导--新建-bot-配置弹窗) | 强制命名、Agent Runtime 检测、模型选择、项目目录 + 实时 Git 分支 |
| 02 | [Bot 待命就绪工作区（Light）](#2-bot-待命就绪工作区geist-light) | 统一可拖拽顶栏、左侧多 Bot 列表、对话输入框上方目录/分支/模型切换栏 |
| 03 | [AI 对话 + 内置代码编辑器](#3-ai-对话--内置文件树与代码编辑器) | 中央对话流 + 右侧可折叠文件树与 CodeMirror 6 代码编辑器 |
| 04 | [Orca 风格定时任务 Automations](#4-orca-风格定时任务automations) | 7 种调度模式、Precheck Shell 守卫、双栏列表与运行历史回溯 |
| 05 | [设置 · Agents & 默认模型](#5-设置--agents-检测与默认模型) | 居中弹窗、已安装 / 待安装 CLI 一键复制安装指引、全局默认模型 |
| 06 | [设置 · MCP Servers & Skills](#6-设置--mcp-servers--skills) | MCP（stdio/HTTP）与 `@skill:` 收拢进设置弹窗统一管理 |
| 07 | [Stealth Dark 暗色主题工作区](#7-stealth-dark-暗色主题工作区) | 纯黑微灰高对比暗色模式、多 Bot 并行运行状态 |

---

## 1. 首次引导 & 新建 Bot 配置弹窗

首次启动（0 个 Bot）或点击侧边栏 `+ New Bot`（`⌘N`）时弹出独立配置框，集中完成：
- **Bot Name（必填）**
- **Agent Runtime**（自动按本机已安装 / 未安装分组，支持 Refresh 与一键复制安装命令）
- **Model**（联动当前 CLI 模型目录，支持 `Default (CLI Auto)` 与 `Custom` 自定义输入）
- **Project Folder + Git Branch**（实时解析当前目录的 Git 分支）
- **Strict OS Sandbox** 与折叠式高级选项（Preview URL、串联上游 Bot、可选初始 Prompt）

![New Bot Configuration Modal](./screenshots/01-new-bot-modal.png)

---

## 2. Bot 待命就绪工作区（Geist Light）

无初始 Prompt 创建 Bot 后直接落入干净的 `Ready` 工作区：
- **顶部统一标题栏**：原生 macOS 交通灯避让、全宽可拖拽、`⌘K` 命令面板、主题切换、设置与 HUD 浮窗入口；
- **左侧 Bot 侧边栏**：展示状态灯、Bot 名称、Runtime 与模型标签、耗时统计与底部 `Automations` 入口；
- **对话输入框上方上下文栏**：实时展示当前隔离 worktree 文件夹、Git 分支以及可随时切换的 **Model 下拉选择器**。

![Bot Ready Workspace](./screenshots/02-bot-ready-workspace.png)

---

## 3. AI 对话 + 内置文件树与代码编辑器

发送指令后，中央展示 Objective 与完整 AI 对话/工具步骤流；点击右上角 **Code** 可随时展开内置文件树与 CodeMirror 6 代码编辑器（同时支持 **Terminal**、**Verify**、**Review Diff** 与 **Live Browser Preview**）。

![Active Chat and Built-in Code Editor](./screenshots/03-chat-and-code-editor.png)

---

## 4. Orca 风格定时任务（Automations）

居中宽屏双栏 Automations 工作台：
- 顶部支持按名称/目录/Prompt 搜索、状态筛选（`All` / `Active` / `Paused`）及 `+ New Automation`；
- 左侧任务列表支持一键启停开关、调度标签、Precheck 守卫标识与 **Run / Edit / Delete**；
- 右侧详情与 **Run History** 面板展示每次定时/手动触发结果（`Dispatched` / `Skipped (precheck)` / `Failed`），并支持点击 **`Open Bot workspace ↗`** 直达该次生成的 Bot 工作区。

![Scheduled Automations Modal](./screenshots/04-scheduled-automations.png)

---

## 5. 设置 · Agents 检测与默认模型

居中 Cursor 风格设置弹窗，**Agents & Defaults** 页面展示：
- 本机 PATH 自动探测的 **Installed Agents** 与 **Available to install** 列表；
- **Default Model** 快捷预设标签与自定义模型 ID 输入框。

![Settings Agents and Default Model](./screenshots/05-settings-agents-models.png)

---

## 6. 设置 · MCP Servers & Skills

对齐 Cursor / Orca 标准的 MCP 配置面板（收拢在设置弹窗内）：
- **双模式切换**：顶部支持 **`Servers` 卡片视图** 与 **标准 `mcp.json`（`{ "mcpServers": { ... } }`）源码编辑** 一键切换，可直接粘贴任意 MCP 仓库提供的 JSON 片段保存；
- **完整编辑 & 环境变量**：支持添加/编辑 `stdio` 与 `HTTP` 服务、配置密钥类 **Environment Variables（Env）**；
- **在线探测与 Tools 发现**：支持点击 `Test` 实时探测服务连通性，自动展示可用工具数量（如 `flock-core` 自动发现 `10 tools`）并支持展开查看全部工具名称与说明；
- **Popular MCP Presets**：底部内置 Filesystem、GitHub、Playwright、PostgreSQL、Fetch、Memory 一键预设模板。

![Settings MCP Servers](./screenshots/06-settings-mcp-servers.png)

---

## 7. Stealth Dark 暗色主题工作区

点击顶栏月亮图标一键切换至 **Stealth Dark**（`#09090B` 主画布 + `#0F0F12` 侧边栏 + 极细 1px 描边），高对比且克制，适合长时间并行编排多个 Bot。

![Stealth Dark Mode Workspace](./screenshots/07-stealth-dark-workspace.png)

---

## 8. 主 Bot 派发任务管理（Cursor 风格 Tasks 栏 + 分屏面板）

主 Agent 派发子任务（支持指定任意 CLI 与模型）后：
- **底部常驻 `Tasks` 进度条**锚定在输入框上方，实时展示 `done/total`、各任务的 CLI/模型与进入会话快捷入口；
- **右侧 `Tasks` 分屏面板**可同时浏览全部子任务、手动 `+ New Task` 派发、查看实时步骤流并直接内联回复，无需离开主对话；
- **左侧边栏保持克制**：未点入的子任务不会平铺到侧边栏，只在父 Bot 行上显示总进度角标（如 `2/2`）与底部 `N bots · M tasks`。

![Delegated Tasks Panel and Pinned Tasks Bar](./screenshots/08-delegated-tasks-panel.png)

---

## 9. 点入子任务会话（按需挂载左侧树形结构）

仅当用户点击进入某个 Task 的完整会话（点 `Full View` 或进入会话图标）后：
- **左侧边栏树形结构**才会在父 Bot 下方嵌套展示该已进入的 Task（未点入的其他任务仍隐藏不打扰），并明确展示动态状态图标与运行状态徽章（`Thinking` / `Coding` / `Waiting` / `Done` / `Error`），悬浮支持一键 `×` 从侧边栏收起；
- **顶栏面包屑**清晰标识 `父 Bot > [Task] 任务名`，点击父 Bot 名称即可一键返回主对话。

![Entered Task Session in Sidebar Tree](./screenshots/09-entered-task-tree.png)

---

## 10. P0 核心对话体验：结构化折叠卡片、图片输入与 Checkpoint 回滚

参考 Orca / Cursor 补齐的三大高频对话能力：
- **结构化对话流**：AI 回复原生渲染 GFM Markdown 与带一键复制的代码块；中间工具/分析步骤自动归并折叠为单行活动卡片（如 `2 actions · Opened live browser...`），可随时点击展开详情；
- **多模态图片输入**：输入框支持 `Cmd+V` 粘贴截图、直接拖拽图片或点击 `Image` 选择上传，自动存入 `.flock/attachments/`（已加入 Git 忽略不污染 Diff），在气泡内以缩略图展示并支持点击放大；
- **每轮自动 Checkpoint & Rewind**：每轮发消息前自动创建无侵入 Git 快照，支持在消息悬浮按钮或顶栏 **Checkpoints (Rewind)** 弹窗中一键将代码与对话回滚到指定轮次之前。

![P0 Structured Chat, Image Attachments, and Checkpoints Rewind](./screenshots/10-p0-chat-checkpoints-image.png)

---

## 11. 富文件预览（Markdown / 图片 / SVG / PDF / CSV 表格）

内置编辑器支持 20+ 语言语法高亮与富预览：打开 `.md`、`.svg`、`.csv`、`.tsv` 时默认进入渲染预览视图，顶栏提供 **`Code | Preview`**（或 `Code | Table`）一键切换；打开 `.png`/`.jpg`/`.webp`/`.pdf` 时原生展示缩放画布或 PDF 阅读器。

![Rich Markdown Preview in Built-in Editor](./screenshots/11-rich-markdown-preview.png)



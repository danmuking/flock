# AGENTS.md — Flock Engineering & SDD Guidelines

本文件是所有接入 Flock 仓库的 AI Agent（Antigravity / CodeBuddy / Cursor CLI / Claude Code / Codex / Gemini CLI / OpenCode / Aider）必须遵守的工程规范。

---

## 1. 强制规范：SDD（Spec-Driven Development，规范驱动开发）

所有**新功能、API/WebSocket 协议变更、数据库 Schema 变更、UI 结构调整或跨模块重构**，必须严格遵循 **SDD（Spec-Driven Development）** 流程：

### 1.1 Spec First（先写 Spec，再写代码）
- **禁止**在没有 Spec 的情况下直接编写大段功能代码（仅极小的单文件 typo / 单行 bugfix 可豁免）。
- 每个需求必须先在 `specs/<feature-slug>.md` 创建或更新规范文档（参考 [`specs/README.md`](specs/README.md) 模板）。
- Spec 是唯一事实来源（**Single Source of Truth**）。如果实现过程中发现接口、边界或方案需要变化，**必须先更新 Spec，再改代码**。

### 1.2 每份 Spec 的必备章节
1. **Goal & Background**：解决什么问题、面向什么用户场景。
2. **Non-Goals & Constraints**：明确本次不做什么，避免过度设计。
3. **Contract / Interface**：
   - Rust Daemon：REST API 路由、请求/响应 JSON、WebSocket `ClientCommand`/`ServerEvent`、SQLite 表结构。
   - Desktop / Web UI：状态流转、关键交互路径、快捷键与视觉约束。
4. **Edge Cases & Security**：并发限制、错误降级、路径穿越防护、OS 沙箱、远程 Token 鉴权等边界处理。
5. **Acceptance Criteria & Verification**：可验证的验收条款（Checklist）及对应的单元测试 / 构建验证命令。

### 1.3 标准执行闭环
```text
1. Specify  ──▶ 编写/更新 specs/<feature>.md，明确契约与验收标准
2. Review   ──▶ 确认范围、边界与接口无歧义
3. Implement──▶ 严格按 Spec 最小化、模块化实现前后端代码
4. Verify   ──▶ 编写/更新单元测试，逐条核对 Spec Acceptance Criteria 并跑通全量检查
5. Sync     ──▶ 若有实现微调，回写 Spec 保持文档与代码 100% 一致
```

---

## 2. 项目架构速览

- **分层规范**：采用经典 MVC 三层架构（`controller → service → mapper` + `entity / constants / config / common / utils / runtime`），详见 [`specs/architecture-layering.md`](specs/architecture-layering.md)。
- **Rust Core Daemon (`crates/flock-daemon`)**：单进程核心引擎，负责多 Bot 编排、Git worktree 隔离、PTY 终端、Headless Chromium CDP 视觉感知、SQLite 持久化、MCP Server、定时 Routines 以及服务端静态 Web UI 托管与 Token 鉴权。
- **Desktop & Web UI (`apps/desktop`)**：Electron + React 19 + Tailwind CSS v4 + CodeMirror 6 + xterm.js。所有业务状态通过 HTTP / WebSocket 与 `flock-daemon` 通信，支持本地桌面模式和纯服务端远程模式。

---

## 3. 产品与代码约定

- **视觉风格**：统一使用 **Geist Monochrome Light（`#FFFFFF` 画布 + `#FAFAFA` 侧栏 + `#0A0A0A` 纯黑主按钮）+ Stealth Dark（`#09090B` 画布 + `#0F0F12` 侧栏 + `#F4F4F5` 纯白主按钮）** 极简无边框体系，次要操作使用幽灵按钮，仅保留 6px 语义状态点与 Diff `+/-` 色彩，保持三栏 ADE 布局与 Cursor 风格居中设置弹窗。
- **Bot 命名**：强制用户显式命名 Bot，禁止自动生成随机十六进制 ID 名称。
- **内置代码工作区**：已内置文件树与 CodeMirror 6 编辑器，不再引入外部 IDE 启动逻辑。
- **界面展示文档同步**：凡是涉及页面布局、视觉样式、弹窗或新增界面场景的修改，必须及时重新截取对应场景图并更新 [`docs/UI_SHOWCASE.md`](docs/UI_SHOWCASE.md) 及 `docs/screenshots/`，确保展示文档与当前真实界面保持一致。
- **纯净交付**：不提交 `node_modules/`、`target/`、`apps/desktop/out/`、`apps/desktop/dist-web/` 等构建产物。

---

## 4. 交付前必跑验证命令

任何代码提交前必须通过以下检查：

```bash
# Rust 核心守护进程单元测试
cargo test --manifest-path crates/flock-daemon/Cargo.toml

# 前端 TypeScript 类型检查 + 桌面端构建 + 独立 Web 服务端包构建
pnpm --filter @flock/desktop typecheck
pnpm --filter @flock/desktop build
pnpm --filter @flock/desktop build:web
```

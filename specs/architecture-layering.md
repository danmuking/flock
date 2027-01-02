# Flock 分层架构规范（经典 MVC 三层）

## 1. Goal & Background

随着 Flock 仓库规模增长（`crates/flock-daemon` 与 `apps/desktop` 合计近 6 万行代码），部分核心单文件职责过重（如 `bot_manager/mod.rs`、`storage.rs`、`main.rs`、`BotStage.tsx`、`SettingsPage.tsx`），容易出现重复实现、静默吞错以及跨层耦合。

本规范采用业界最常见、上手成本最低的 **经典 MVC 三层分层架构**（参考 Spring Boot `controller → service → mapper` 约定，结合 Flock 的 Rust Daemon / Electron + React 双端特征），作为后续新模块开发与老文件渐进拆分的统一标准。

## 2. Non-Goals & Constraints

- **不追求重型 DDD 仪式感**：不强制引入多层 Entity / VO / DTO mapper 包装，避免不必要的样板代码。
- **不做一次性全量搬迁**：现存代码按需渐进迁移，优先确保每次拆分小步、可编译、全量测试通过。
- **保持单向依赖**：严禁下层反向依赖上层或绕层直调。

## 3. Contract / Interface（目录与分层约定）

### 3.1 后端：`crates/flock-daemon/src/`

```text
crates/flock-daemon/src/
├── main.rs            # 启动入口（类似 BackendApplication）：只做装配、监听、优雅退出
├── controller/        # 控制器层：HTTP/REST 路由、MCP、WebSocket 处理（薄层，只做参数解析与响应）
│   ├── bots.rs
│   ├── files.rs
│   ├── extensions.rs
│   ├── settings.rs
│   └── ws.rs
├── interceptor/       # 拦截器层：Token 鉴权、请求校验、限流/日志中间件
├── service/           # 服务层：核心业务逻辑、状态机、并发调度、编排中继
│   ├── bot_service.rs
│   ├── acp_turn.rs
│   ├── orchestration.rs
│   ├── browser.rs
│   ├── scheduler.rs
│   ├── jobs.rs
│   └── channels.rs
├── mapper/            # 持久层（DAO/Mapper）：SQLite 表结构、迁移与 SQL CRUD
│   ├── bot_mapper.rs
│   ├── step_mapper.rs
│   ├── orchestration_mapper.rs
│   └── settings_mapper.rs
├── entity/            # 实体与传输对象：BotState、BotTimelineStep、Dispatch、WS 消息等
├── constants/         # 枚举与常量：AgentRuntime、BotStatus、超时/上限常量
├── config/            # 配置加载：端口、auth_token、默认超时与环境变量解析
├── common/            # 通用基础：统一响应格式、公共错误类型、Settings JSON 构造
├── utils/             # 无状态工具：guard、reply、steps_window 等纯辅助函数
└── runtime/           # 外部驱动层（Flock 特有）：ACP、CLI、CDP、Git worktree、文件系统
```

#### 当前文件 → 目标层映射（持续渐进迁移）

| 当前路径 | 目标层 | 状态 |
|---|---|---|
| `main.rs` | `main.rs` | 保留启动、路由挂载与剩余 handler/WS，继续逐步移出 |
| `controller/{channels,extensions,files,jobs,memory,settings}.rs`, `mcp.rs` | `controller/` | ✅ HTTP 路由与 settings/health 已归位 |
| `interceptor/auth.rs` | `interceptor/` | ✅ 鉴权中间件已独立 |
| `bot_manager/{mod,acp_turn,structured_turn,browser,extensions_api,git_ops,orchestration,prompts}.rs`, `scheduler.rs`, `jobs.rs`, `channels.rs`, `bot_memory.rs` | `service/` | ⏳ `acp_turn.rs` 与 `structured_turn.rs` 已拆出，后续可整体迁入 `service/` |
| `mapper/{mod,bot_mapper,extensions_mapper,jobs_channels_mapper,memory_settings_mapper,orchestration_mapper,tests}.rs` | `mapper/` | ✅ 已从原 `storage.rs`（2,945 行）按域拆分 |
| `protocol.rs`（数据结构） | `entity/` | ⏳ 待拆 |
| `protocol.rs`（枚举与常量） | `constants/` | ⏳ 待拆 |
| `acp_session.rs`, `acp_pool.rs`, `runtimes.rs`, `cli_driver.rs`, `cdp.rs`, `sandbox.rs`, `hooks.rs`, `workspace.rs`, `files.rs` | `runtime/` | ⏳ 待归组 |
| `guard.rs`, `reply.rs`, `steps_window.rs` | `utils/` | ⏳ 待归组 |

#### 后端调用方向铁律

```text
interceptor → controller → service → mapper / runtime
                              ↓
                 entity / constants / config / common / utils
```

- `controller/` **禁止**直接写 SQL 或直接启动子进程。
- `mapper/` 只做数据持久化与查询，不包含业务编排逻辑。
- `utils/` 与 `constants/` **禁止**反向依赖 `service/`、`controller/` 或 `mapper/`。
- 每个目录内部按业务域拆小文件，避免再次出现数千行单文件。

### 3.2 前端：`apps/desktop/src/`

```text
apps/desktop/src/
├── main/              # Electron 主进程（窗口生命周期、IPC、daemon 管理）
├── preload/           # Preload 桥接（最小权限暴露 window.flockNative）
└── renderer/src/
    ├── main.tsx       # 入口（主窗口与独立窗口路由）
    ├── App.tsx        # 顶层布局与全局状态装配
    ├── types/         # 共享协议类型与常量（protocol.ts：DaemonSettingsInfo 等）
    ├── utils/         # 纯函数工具（serverUrl、fileSync、botStateMerge、botViewState），禁止依赖 React
    ├── hooks/         # 通信与状态 hook（useDaemon、useFilesApi、useSettings）
    └── components/    # UI 组件（按业务目录组织：inspector/、chat/、bot-stage/ 等）
```

#### 前端约定

- **`utils/` 保持纯函数**：禁止 import React 或组件，核心逻辑必须配备 Vitest 单元测试。
- **共享类型单一来源**：跨组件/跨 hook 的接口定义（如 `DaemonSettingsInfo` / `DaemonSettingsPatch`）与 `localStorage` key 常量（如 `SERVER_URL_KEY` / `AUTH_TOKEN_KEY`）统一放在 `types/protocol.ts` 与 `utils/serverUrl.ts`。
- **大组件渐进拆分**：按功能区块拆分为子目录/子组件，避免把输入区、附件上传、弹窗和视图切换全堆在同一文件。

## 4. Edge Cases & Security

- **禁止静默吞掉持久化错误**：关键 SQLite 写入禁止新增 `let _ = storage.*`，必须显式处理错误或通过 `persist_bot` / `persist_step` 记录 `warn!` 日志。
- **凭证不落盘、不泄出**：Daemon `auth_token` 仅允许通过内部运行时方法（如 `list_mcp_servers_for_runtime()`）在内存中注入子进程/ACP 会话，**禁止**返回到 REST API 响应或写入 worktree `.flock/mcp.json`。
- **路径与安全边界**：文件读写、重命名、删除必须继续经过 `files.rs` 的安全路径校验，严禁绕过目录穿越与符号链接逃逸检查。
- **WS 流量控制**：首帧 `snapshot` 对本地与远端 Bot 均执行窗口裁剪；订阅后非当前选中 Bot 的 `BotUpdated` 仅发元数据帧（`steps: []`、`steps_has_more: true`）。

## 5. Acceptance Criteria & Verification

- [ ] 新增后端路由/业务逻辑/持久化代码按 `controller / interceptor / service / mapper / entity / runtime / utils` 归属放置。
- [ ] 新增前端纯逻辑放入 `renderer/src/utils/` 并附带 `*.test.ts` 单元测试。
- [ ] 不新增 `let _ = storage.*` 静默吞错、不新增重复的 URL / Settings 类型或工具函数。
- [ ] 每次结构拆分或重构后均通过以下全量验证：

```bash
# Rust 测试与 Clippy 零警告
cargo test --manifest-path crates/flock-daemon/Cargo.toml
cargo clippy --manifest-path crates/flock-daemon/Cargo.toml --all-targets -- -D warnings

# 前端类型检查、单元测试、桌面端与 Web 端构建
pnpm --filter @flock/desktop typecheck
pnpm --filter @flock/desktop test:unit
pnpm --filter @flock/desktop build
pnpm --filter @flock/desktop build:web
```

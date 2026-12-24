# Flock Specifications (SDD)

本目录存放所有功能与架构变更的规范文档（Spec），遵循 [`AGENTS.md`](../AGENTS.md) 中的 **SDD（Spec-Driven Development）** 流程。

## 命名规范
- 文件名：`specs/<kebab-case-feature-name>.md`（例如 `specs/remote-server-auth.md`）

## Spec 模板

```markdown
# Spec: <Feature Name>

- Status: Draft | Approved | Implemented
- Owner: <Author / Bot>

## 1. Goal & Background
...

## 2. Non-Goals & Constraints
...

## 3. Contract / Interface
### Backend (REST / WebSocket / SQLite / CLI)
...

### Frontend (UI / State / Shortcuts)
...

## 4. Edge Cases & Security
...

## 5. Acceptance Criteria & Verification
- [ ] Criterion 1
- [ ] Criterion 2
- [ ] `cargo test --manifest-path crates/flock-daemon/Cargo.toml` passes
- [ ] `pnpm --filter @flock/desktop typecheck && build` passes
```

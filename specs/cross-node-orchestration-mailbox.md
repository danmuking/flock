# Spec: Cross-Node Orchestration Mailbox & Reliable Delivery

## 1. Goal & Background

When a Hub-resident Coordinator Bot dispatches a Worker Bot onto a remote DeviceNode (e.g. `macbook`), status updates (`BotUpdated`) mirror correctly back to the Hub over `/ws/node`, so `flock_list_bots` reports `status = "done"`. However, orchestration mailbox messages (`worker_done`, `question`, `escalation`, `reply`, `handoff`, `status`) never cross the node boundary:

1. `BotManager::send_orchestration_message` checks `self.bots.contains_key(&to_bot_id)` locally and writes only to local SQLite + local `schedule_mailbox_wake`.
2. `NodeToHubMessage` / `HubToNodeMessage` have no mailbox delivery or ACK tunnel variants, and `node_hub.rs` drops unknown `ServerEvent` variants (including `DispatchUpdated`).
3. `settle_worker_turn_end` exits early when `!map.contains_key(&parent_id)`.
4. `start_bot_execution` looks up `parent_name` only in local `self.bots`, skipping both dispatch row creation and worker preamble injection when the parent lives on another node.
5. HTTP `/api/orchestration/*` and MCP tools (`flock_report_done`, `flock_ask_parent`, `flock_reply_message`, `flock_check_inbox`, `flock_message_bot`) lack cross-node routing.
6. On restart, `LiveBotEntry.dispatch_id` is regenerated randomly instead of restored from SQLite, risking stale-dispatch fencing errors.

This spec defines a reliable, idempotent, auth-protected cross-node orchestration mailbox spanning Hub ↔ DeviceNodes (and sibling nodes via Hub).

## 2. Non-Goals & Constraints

- No UI layout or visual design changes are required.
- Do not change existing same-node orchestration semantics or break existing tests.
- Avoid introducing external message brokers; reuse SQLite + the existing `/ws/node` reverse tunnel and authenticated Hub REST API.
- Preserve `AGENTS.md` SDD conventions and keep changes strictly scoped to cross-node orchestration reliability.

## 3. Contract / Interface

### 3.1 Protocol (`protocol.rs`)

- **`CreateBotRequest`**:
  - Add optional `parent_name: Option<String>` (`#[serde(default)]`) so Hub forwards parent display name when creating remote workers.
- **`OrchestrationMessage`**:
  - Add optional `origin_node_id: Option<String>` and `target_node_id: Option<String>` (`#[serde(default)]`).
- **`NodeToHubMessage`**:
  - `OrchestrationDeliver { message: OrchestrationMessage }`
  - `OrchestrationAck { message_id: String, ok: bool, error: Option<String> }`
- **`HubToNodeMessage`**:
  - `OrchestrationDeliver { message: OrchestrationMessage }`
  - `OrchestrationAck { message_id: String, ok: bool, error: Option<String> }`

### 3.2 Storage (`storage.rs`)

- **`orchestration_messages` columns**:
  - Add nullable `origin_node_id TEXT` and `target_node_id TEXT` via idempotent `ALTER TABLE` migration if missing.
  - Use `INSERT OR IGNORE` so duplicate deliveries by `id` are idempotent.
  - Add partial unique index:
    ```sql
    CREATE UNIQUE INDEX IF NOT EXISTS idx_orch_msg_worker_done_unique
      ON orchestration_messages (from_bot_id, dispatch_id)
      WHERE kind = 'worker_done' AND from_bot_id IS NOT NULL AND dispatch_id IS NOT NULL;
    ```
- **Outbox table (`orchestration_outbox`)**:
  - Columns: `message_id TEXT PRIMARY KEY`, `target_node_id TEXT`, `payload_json TEXT NOT NULL`, `attempts INTEGER NOT NULL DEFAULT 0`, `next_retry_at TEXT NOT NULL`, `created_at TEXT NOT NULL`, `last_error TEXT`.
  - Methods: `enqueue_orchestration_outbox`, `list_due_orchestration_outbox`, `mark_orchestration_outbox_attempt`, `delete_orchestration_outbox`, `delete_expired_orchestration_outbox` (TTL 7 days / max attempts dead-letter logging).
- **Dispatch persistence**:
  - Add `latest_dispatch_id_for_worker(&self, worker_bot_id: &str) -> Result<Option<String>, String>` so restarts restore the active `dispatch_id` instead of generating a random one.

### 3.3 Relay Abstraction (`bot_manager/orchestration.rs`)

- Define `OrchestrationRelay` trait (`Send + Sync`):
  - `fn self_node_id(&self) -> String`
  - `async fn resolve_bot_owner(&self, bot_id: &str) -> Option<String>` (returns `None` if local, `Some(node_id)` if remote, or `Some("hub")` for upstream hub)
  - `async fn bot_exists(&self, bot_id: &str) -> bool`
  - `async fn deliver(&self, msg: &OrchestrationMessage) -> Result<(), String>`
  - `async fn fetch_inbox(&self, bot_id: &str, pending_only: bool, limit: usize) -> Result<Vec<OrchestrationMessage>, String>`
  - `async fn get_message(&self, message_id: &str) -> Result<Option<OrchestrationMessage>, String>`
- Inject optional `relay: Arc<RwLock<Option<Arc<dyn OrchestrationRelay>>>>` on `BotManager` with `set_orchestration_relay(...)`.
- **`send_orchestration_message`**:
  - Allow target when local OR `relay.bot_exists(&to_bot_id)` is true (when a worker reports to its `parent_bot_id`, trust the parent reference even if temporarily offline and enqueue to outbox).
  - Persist `origin_node_id` and `target_node_id` on `OrchestrationMessage`.
  - For local targets: `INSERT OR IGNORE` + `schedule_mailbox_wake` (unless `status`).
  - For remote targets: persist to local `orchestration_outbox`, attempt immediate delivery via relay; on success delete from outbox, on failure keep in outbox for background retry with exponential backoff.
  - Set `entry.notified_parent = true` **only after** local insert or outbox enqueue succeeds.
- **`deliver_incoming_orchestration_message(&self, msg: OrchestrationMessage) -> Result<bool, String>`**:
  - Validate body safety via `evaluate_command(&msg.body)`.
  - Deduplicate via `INSERT OR IGNORE` + `worker_done` partial unique index.
  - If inserted and not passive `status`, call `schedule_mailbox_wake(&msg.to_bot_id)`.
- **`reply_orchestration_message` / `list_inbox`**:
  - Look up original message locally first, then via `relay.get_message`.
  - `list_inbox` checks local owner first, otherwise forwards to `relay.fetch_inbox`.

### 3.4 Hub, Node Client, REST & MCP

- **`node_hub.rs`**:
  - Handle `NodeToHubMessage::OrchestrationDeliver`: stamp/verify `origin_node_id == registered_node_id` (prevent forged origin!), route locally if target is Hub-local or forward via `HubToNodeMessage::OrchestrationDeliver` to target node, reply with `HubToNodeMessage::OrchestrationAck`.
  - Forward `ServerEvent::DispatchUpdated` through `node_hub.rs`.
  - Implement `OrchestrationRelay` for `NodeHub`.
- **`node_client.rs`**:
  - Handle `HubToNodeMessage::OrchestrationDeliver` by invoking `manager.deliver_incoming_orchestration_message` and replying with `NodeToHubMessage::OrchestrationAck`.
  - Handle `HubToNodeMessage::OrchestrationAck` by deleting the outbox entry on `ok: true` or scheduling backoff on `ok: false`.
  - Flush due outbox rows over WS on reconnect and periodically in a background loop.
  - Add node RPC methods: `orchestration_deliver`, `orchestration_send`, `orchestration_reply`, `orchestration_inbox`, `list_bot_dispatches`.
- **`main.rs`**:
  - Add authenticated `POST /api/orchestration/deliver` (verifies bearer auth when auth is enabled).
  - Route `/api/orchestration/send`, `/api/orchestration/reply`, `/api/orchestration/inbox/{id}` via `BotManager` + `NodeHub` relay.
  - Inject `Arc::new(hub.clone())` as `OrchestrationRelay` on `BotManager` during startup.
- **`mcp.rs`**:
  - `flock_message_bot`: forward `from_bot_id` in remote `send_message` RPC payload as well.
  - `flock_report_done`, `flock_ask_parent`, `flock_reply_message`, `flock_check_inbox`: use `BotManager` (which routes seamlessly via `OrchestrationRelay`).

### 3.5 Worker Dispatch & Settlement (`bot_manager/mod.rs`)

- Restore `dispatch_id` from `storage.latest_dispatch_id_for_worker(&bot.id)` on startup when present.
- Persist `parent_name: Option<String>` in `LiveBotEntry` (populated from `CreateBotRequest.parent_name` on remote nodes or local parent lookup on Hub).
- `enrich_remote_create_request`: also populate `req.parent_name = Some(p.name.clone())` when missing.
- `start_bot_execution`: use `parent_info` built from local parent lookup OR `(parent_bot_id, entry.parent_name.unwrap_or_else(|| parent_bot_id))`, so remote workers always record a `bot_dispatches` row and receive the worker dispatch preamble with `dispatch_id` and reporting instructions.
- `settle_worker_turn_end`: remove `!map.contains_key(&parent_id)` early return so remote-parent workers automatically enqueue a fallback `worker_done` if they didn't explicitly report one.

## 4. Edge Cases & Security

- **Forged origin**: On Hub `/ws/node`, `OrchestrationDeliver` overwrites `origin_node_id` with the authenticated connection's `registered_node_id`.
- **Auth**: `POST /api/orchestration/deliver` sits behind the standard bearer auth middleware when `auth_token` is configured.
- **Command guard**: Incoming cross-node messages run through `evaluate_command(&msg.body)` before persisting/waking.
- **Idempotency**: Duplicate deliveries by `id` or duplicate `worker_done` for `(from_bot_id, dispatch_id)` return `Ok` / ACK cleanly without creating duplicate rows or double-waking the parent.
- **Offline resilience**: Disconnecting a node preserves outbox rows in SQLite; reconnect triggers flush with exponential backoff (1s → 2s → 4s → ... capped at 60s) and expires rows after 7 days / 50 attempts with a warning log.
- **Notified-parent ordering**: `notified_parent` is flipped only after local insert or outbox enqueue succeeds so transient errors never suppress the fallback report.

## 5. Acceptance Criteria & Verification

- [ ] Hub parent Bot dispatching a remote Worker receives exactly 1 `worker_done` message in `flock_check_inbox` and is woken with a Mail Card.
- [ ] Duplicate explicit `worker_done` + automatic `settle_worker_turn_end` fallback still produces exactly 1 row.
- [ ] Outbox retains messages while offline, delivers on reconnect, and deletes after ACK.
- [ ] `question` / `escalation` / `reply` work across nodes.
- [ ] `POST /api/orchestration/deliver` rejects unauthenticated requests when auth token is enabled.
- [ ] Existing orchestration and auth tests remain green.
- [ ] Verification commands pass:
  - `cargo test --manifest-path crates/flock-daemon/Cargo.toml`
  - `cargo clippy --manifest-path crates/flock-daemon/Cargo.toml --all-targets -- -D warnings`
  - `pnpm --filter @flock/desktop typecheck && pnpm --filter @flock/desktop build && pnpm --filter @flock/desktop build:web`

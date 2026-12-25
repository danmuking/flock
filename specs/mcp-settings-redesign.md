# Spec: Cursor / Orca-Style MCP Settings Redesign

## 1. Goal
Align Flock's MCP Servers configuration experience inside Settings with modern ADEs (Cursor, Orca, Windsurf, Claude Code):
- Standard `mcp.json` (`{ "mcpServers": { ... } }`) raw JSON editing & direct paste import.
- Clean server list with live status, **Test / Discover Tools** (`tools/list`), expandable tool inspection, full **Edit** (including **Environment Variables `env`**), and one-click popular MCP presets.

## 2. Backend Contract (`crates/flock-daemon`)
1. **Full Edit (`PATCH /api/mcp-servers/{id}`)**:
   - Accept `UpdateMcpServerRequest`: optional `name`, `transport`, `command`, `args`, `url`, `env`, `enabled`.
2. **Standard `mcp.json` Sync**:
   - `GET /api/mcp-servers/json`: returns `{ "mcpServers": { "<name>": { "command", "args", "env" } | { "url" } } }` for all persisted custom servers.
   - `PUT /api/mcp-servers/json`: accepts `{ "mcpServers": { ... } }`, validates every entry, and reconciles persisted `mcp_servers` in SQLite (preserving `id`/`enabled` for unchanged names, adding new entries, updating modified entries, deleting removed entries).
3. **Live Tool Discovery (`POST /api/mcp-servers/{id}/probe`)**:
   - Returns `McpProbeResult { ok: bool, status: "connected" | "error", tool_count: usize, tools: Vec<McpToolSummary>, error: Option<String> }`.
   - For `http` servers (including built-in `flock-core`): sends JSON-RPC `initialize` + `tools/list` via HTTP POST (timeout 6s).
   - For `stdio` servers: resolves binary via hydrated PATH, spawns process with configured `env`, exchanges newline-delimited JSON-RPC `initialize` + `tools/list` over stdio (timeout 5s), and terminates child cleanly.

## 3. Frontend UI (`McpSettingsPanel.tsx` mounted in `SettingsPage.tsx`)
- **Top Header**: Segmented switch **`Servers`** | **`mcp.json`** + primary **`+ Add Server`** button.
- **`Servers` View**:
  - Server cards with live status dot, transport badge, `Built-in` badge, clickable **`N tools`** pill (expands discovered tools list), **Test/Refresh**, **Edit**, **Enable/Disable switch**, and **Delete**.
  - Full **Add / Edit Server** form supporting `stdio` / `HTTP`, `Command`, `Args`, and key-value **Environment Variables (`env`)**.
  - Compact **Popular Presets** row (`Filesystem`, `GitHub`, `Postgres`, `Playwright`, `Fetch`, `Memory`) that pre-fills the editor with standard package args and required env keys.
- **`mcp.json` View**:
  - Direct monospace JSON editor for `{ "mcpServers": { ... } }` with **Format** and **Save `mcp.json`** actions plus inline validation feedback.

## 4. Acceptance Criteria
- Users can paste standard `{ "mcpServers": { ... } }` JSON directly and save to sync servers.
- Users can edit existing servers including `env` variables.
- Clicking **Test / Refresh** on `flock-core` discovers and displays all 10 native MCP tools.
- `cargo clippy --all-targets -- -D warnings`, `cargo test`, `pnpm --filter @flock/desktop typecheck`, `build`, and `build:web` all pass.
- `docs/screenshots/06-settings-mcp-servers.png` and `docs/UI_SHOWCASE.md` are updated to reflect the new MCP UI.

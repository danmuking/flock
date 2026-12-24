# Spec: Orca-Style Scheduled Automations (`Routines`)

## 1. Goal
Upgrade Flock's scheduled tasks ("Routines / Automations") to match Orca ADE's ergonomics and power while preserving Flock's Geist Light / Stealth Dark borderless aesthetic.

## 2. Functional Requirements

### 2.1 Flexible Schedule Engine
Support 7 schedule modes (backward-compatible with existing `interval_minutes` routines):
- `interval`: Every `N` minutes (`15m`, `30m`, `60m`, `360m`, or custom).
- `hourly`: Every hour at `:MM` (5-field cron `MM * * * *`).
- `daily`: Every day at `HH:MM` (5-field cron `MM HH * * *`).
- `weekdays`: Monday–Friday at `HH:MM` (5-field cron `MM HH * * 1-5`).
- `weekly`: Selected weekdays (`0=Sun..6=Sat`) at `HH:MM` (5-field cron `MM HH * * d1,d2`).
- `once`: One-off execution at a specific RFC 3339 timestamp (`run_at`); automatically disables (`enabled = false`) after firing.
- `cron`: Custom 5-field crontab expression (`min hour dom month dow`), supporting `*`, `*/step`, `a-b`, `a-b/step`, comma lists, and weekday names (`SUN`..`SAT`).

All schedule evaluations compute the next future `DateTime<Utc>` using the configured UTC offset / local timezone (defaulting to the host's local timezone).

### 2.2 Precheck Shell Command (Orca Pattern)
- Each automation may define an optional `precheck_cmd` (shell command executed in `repo_path`) and `precheck_timeout_secs` (default `60`).
- Before a **scheduled** run dispatches a Bot, the scheduler runs `precheck_cmd`:
  - Exit code `0` → proceed and dispatch Bot.
  - Non-zero exit code, spawn error, or timeout → skip the run, record a `RoutineRun` with `status = "skipped_precheck"` and captured output, and advance `next_run_at`.
- Manual **Run Now** intentionally **bypasses** `precheck_cmd` so the user can test or override the condition immediately.

### 2.3 Run History & Observability
- Persist every execution in SQLite table `routine_runs`:
  - `id`, `routine_id`, `trigger_source` (`"scheduled"` | `"manual"`), `status` (`"dispatched"` | `"skipped_precheck"` | `"failed"`), `bot_id` (optional), `precheck_output` (optional), `error_message` (optional), `started_at`, `finished_at`.
- Expose `GET /api/routines/:id/runs` returning the most recent runs (newest first, up to 50).
- Store `last_run_status` on `Routine` for instant list-view visibility.
- Clicking a dispatched run's Bot link in the UI jumps directly to that Bot in `BotStage`.

### 2.4 Full Edit Support
- `PATCH /api/routines/:id` accepts partial updates for `name`, `goal`, `runtime`, `sandbox_mode`, `repo_path`, `preview_url`, `schedule_kind`, `cron_expr`, `interval_minutes`, `run_at`, `timezone_offset_minutes`, `precheck_cmd`, `precheck_timeout_secs`, and `enabled`.

## 3. UI Design (Geist Light / Stealth Dark)
Replace the narrow right-side drawer with a spacious centered **Automations Modal** (`max-w-[960px] h-[640px]`):
- **Header**: Title, count, search filter (by name, folder, prompt), status filter pills (`All` / `Active` / `Paused`), and primary **`+ New Automation`** button.
- **Left List**: Compact Orca-style automation rows with inline Enable/Pause toggle, human-readable schedule summary, next run time, runtime & folder metadata, precheck indicator, last run status badge, and quick `Run now` / `Edit` / `Delete` actions.
- **Right Inspector**: Selected automation details (full prompt, workspace, runtime, precheck command) + **Run History** timeline with status pills, precheck/error output preview, and clickable **"Open Bot →"** jump links.
- **Create / Edit View**: Clean form with visual schedule builder (mode pills, time picker, weekday toggles, one-off datetime, or raw cron with live summary), runtime picker (installed/uninstalled grouping), folder selector, and collapsible Advanced section (Precheck command + timeout, Preview URL).

## 4. Acceptance Criteria
1. All 7 schedule modes calculate accurate `next_run_at` values and validate invalid cron expressions cleanly.
2. Precheck command returning 0 dispatches a Bot; returning non-zero skips and records `skipped_precheck`; manual `run_now` bypasses precheck.
3. One-off (`once`) routines fire once and automatically set `enabled = false`.
4. Full CRUD + Run History works end-to-end via REST API and SQLite (with idempotent migrations for existing `flock.db`).
5. `cargo test`, `pnpm --filter @flock/desktop typecheck`, `build`, and `build:web` all pass.

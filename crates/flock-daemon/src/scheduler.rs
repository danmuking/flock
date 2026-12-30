use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use chrono::{
    DateTime, Datelike, Duration as ChronoDuration, FixedOffset, Local, TimeZone, Timelike, Utc,
};
use tracing::{info, warn};
use uuid::Uuid;

use crate::bot_manager::BotManager;
use crate::protocol::{
    CreateBotRequest, CreateRoutineRequest, Routine, RoutineRun, ScheduleKind,
    UpdateRoutineRequest,
};
use crate::storage::Storage;

/// Background scheduler that periodically checks persisted `routines` in SQLite and dispatches
/// Bots automatically (respecting BotManager's `max_concurrency` queue, cron/once schedules,
/// shell prechecks, and persistent run history).
#[derive(Clone)]
pub struct RoutineScheduler {
    storage: Arc<Storage>,
    manager: BotManager,
}

impl RoutineScheduler {
    pub fn new(storage: Arc<Storage>, manager: BotManager) -> Self {
        Self { storage, manager }
    }

    pub fn spawn_background_loop(self) {
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(15));
            loop {
                ticker.tick().await;
                self.tick_due_routines().await;
            }
        });
    }

    pub fn list(&self) -> Result<Vec<Routine>, String> {
        self.storage.load_all_routines()
    }

    pub fn list_runs(&self, routine_id: &str) -> Result<Vec<RoutineRun>, String> {
        self.storage.load_routine_runs(routine_id, 50)
    }

    pub fn create(&self, req: CreateRoutineRequest) -> Result<Routine, String> {
        if req.goal.trim().is_empty() {
            return Err("Automation prompt/goal cannot be empty".into());
        }
        let now = Utc::now();
        let id = Uuid::new_v4().to_string();
        let name = req
            .name
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| format!("Automation-{}", &id[..6]));
        let repo_path = req
            .repo_path
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                std::env::current_dir()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|_| ".".to_string())
            });

        let schedule_kind = req.schedule_kind.unwrap_or_else(|| {
            if req.run_at.is_some() {
                ScheduleKind::Once
            } else if req
                .cron_expr
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
            {
                ScheduleKind::Cron
            } else {
                ScheduleKind::Interval
            }
        });

        let interval = req.interval_minutes.max(1);
        let cron_expr = req
            .cron_expr
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let tz_offset = req
            .timezone_offset_minutes
            .unwrap_or_else(local_tz_offset_minutes);
        let precheck_cmd = req
            .precheck_cmd
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let precheck_timeout_secs = req.precheck_timeout_secs.unwrap_or(60).clamp(5, 600);

        let next_run_at = compute_next_run(
            schedule_kind,
            cron_expr.as_deref(),
            interval,
            req.run_at,
            tz_offset,
            now,
        )?;

        let routine = Routine {
            id,
            name,
            goal: req.goal.trim().to_string(),
            runtime: req.runtime.unwrap_or_default(),
            model: req
                .model
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default")),
            sandbox_mode: req.sandbox_mode.unwrap_or_default(),
            repo_path,
            preview_url: req.preview_url.filter(|s| !s.trim().is_empty()),
            schedule_kind,
            cron_expr,
            interval_minutes: interval,
            run_at: req.run_at,
            timezone_offset_minutes: tz_offset,
            precheck_cmd,
            precheck_timeout_secs,
            enabled: req.enabled.unwrap_or(true),
            last_run_at: None,
            last_run_status: None,
            next_run_at,
            created_at: now,
        };

        self.storage.upsert_routine(&routine)?;
        Ok(routine)
    }

    pub fn update(&self, id: &str, req: UpdateRoutineRequest) -> Result<Routine, String> {
        let mut list = self.storage.load_all_routines()?;
        let Some(routine) = list.iter_mut().find(|r| r.id == id) else {
            return Err(format!("Routine not found: {id}"));
        };

        let mut schedule_changed = false;

        if let Some(name) = req.name {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                routine.name = trimmed.to_string();
            }
        }
        if let Some(goal) = req.goal {
            let trimmed = goal.trim();
            if trimmed.is_empty() {
                return Err("Automation prompt/goal cannot be empty".into());
            }
            routine.goal = trimmed.to_string();
        }
        if let Some(rt) = req.runtime {
            routine.runtime = rt;
        }
        if let Some(m) = req.model {
            let trimmed = m.trim();
            routine.model = if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("default") {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
        if let Some(sb) = req.sandbox_mode {
            routine.sandbox_mode = sb;
        }
        if let Some(rp) = req.repo_path {
            if !rp.trim().is_empty() {
                routine.repo_path = rp.trim().to_string();
            }
        }
        if let Some(url) = req.preview_url {
            routine.preview_url = if url.trim().is_empty() {
                None
            } else {
                Some(url.trim().to_string())
            };
        }
        if let Some(kind) = req.schedule_kind {
            routine.schedule_kind = kind;
            schedule_changed = true;
        }
        if let Some(expr) = req.cron_expr {
            routine.cron_expr = if expr.trim().is_empty() {
                None
            } else {
                Some(expr.trim().to_string())
            };
            schedule_changed = true;
        }
        if let Some(interval) = req.interval_minutes {
            routine.interval_minutes = interval.max(1);
            schedule_changed = true;
        }
        if let Some(run_at) = req.run_at {
            routine.run_at = Some(run_at);
            schedule_changed = true;
        }
        if let Some(tz) = req.timezone_offset_minutes {
            routine.timezone_offset_minutes = tz;
            schedule_changed = true;
        }
        if let Some(cmd) = req.precheck_cmd {
            routine.precheck_cmd = if cmd.trim().is_empty() {
                None
            } else {
                Some(cmd.trim().to_string())
            };
        }
        if let Some(timeout) = req.precheck_timeout_secs {
            routine.precheck_timeout_secs = timeout.clamp(5, 600);
        }
        if let Some(enabled) = req.enabled {
            routine.enabled = enabled;
            if enabled && routine.next_run_at < Utc::now() {
                schedule_changed = true;
            }
        }

        if schedule_changed {
            routine.next_run_at = compute_next_run(
                routine.schedule_kind,
                routine.cron_expr.as_deref(),
                routine.interval_minutes,
                routine.run_at,
                routine.timezone_offset_minutes,
                Utc::now(),
            )?;
        }

        let updated = routine.clone();
        self.storage.upsert_routine(&updated)?;
        Ok(updated)
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.storage.delete_routine(id)
    }

    /// Manually triggers a routine right now (intentionally bypassing precheck, just like Orca).
    pub async fn run_now(&self, id: &str) -> Result<RoutineRun, String> {
        let list = self.storage.load_all_routines()?;
        let Some(routine) = list.into_iter().find(|r| r.id == id) else {
            return Err(format!("Routine not found: {id}"));
        };
        self.execute_routine(routine, true).await
    }

    /// Evaluates all enabled routines and fires any whose `next_run_at <= now`.
    pub async fn tick_due_routines(&self) -> usize {
        let Ok(routines) = self.storage.load_all_routines() else {
            return 0;
        };
        let now = Utc::now();
        let mut fired = 0;

        for r in routines {
            if r.enabled && r.next_run_at <= now {
                match self.execute_routine(r, false).await {
                    Ok(run) => {
                        if run.status == "dispatched" {
                            fired += 1;
                        }
                    }
                    Err(err) => warn!("Failed to execute scheduled routine: {err}"),
                }
            }
        }
        fired
    }

    async fn execute_routine(
        &self,
        mut routine: Routine,
        is_manual: bool,
    ) -> Result<RoutineRun, String> {
        let started_at = Utc::now();
        let trigger_source = if is_manual { "manual" } else { "scheduled" }.to_string();

        // Advance next_run_at before executing so a slow run cannot double-fire
        if !is_manual {
            if routine.schedule_kind == ScheduleKind::Once {
                routine.enabled = false;
            } else if let Ok(next) = compute_next_run(
                routine.schedule_kind,
                routine.cron_expr.as_deref(),
                routine.interval_minutes,
                routine.run_at,
                routine.timezone_offset_minutes,
                started_at,
            ) {
                routine.next_run_at = next;
            } else {
                routine.next_run_at =
                    started_at + ChronoDuration::minutes(routine.interval_minutes.max(1) as i64);
            }
        }

        // Run optional precheck shell command for scheduled runs (manual runs bypass precheck)
        let mut precheck_output: Option<String> = None;
        if !is_manual {
            if let Some(cmd) = routine.precheck_cmd.as_deref() {
                if !cmd.trim().is_empty() {
                    let outcome =
                        run_precheck(cmd, &routine.repo_path, routine.precheck_timeout_secs).await;
                    precheck_output = if outcome.output.is_empty() {
                        None
                    } else {
                        Some(outcome.output.clone())
                    };
                    if !outcome.passed {
                        let finished_at = Utc::now();
                        routine.last_run_at = Some(started_at);
                        routine.last_run_status = Some("skipped_precheck".into());
                        let _ = self.storage.upsert_routine(&routine);

                        let run = RoutineRun {
                            id: Uuid::new_v4().to_string(),
                            routine_id: routine.id.clone(),
                            trigger_source,
                            status: "skipped_precheck".into(),
                            bot_id: None,
                            precheck_output,
                            error_message: None,
                            started_at,
                            finished_at,
                        };
                        let _ = self.storage.insert_routine_run(&run);
                        info!(
                            "Routine `{}` skipped by precheck command",
                            routine.name
                        );
                        return Ok(run);
                    }
                }
            }
        }

        let bot_res = self
            .manager
            .create_bot(CreateBotRequest {
                name: Some(format!("{} (Auto)", routine.name)),
                goal: routine.goal.clone(),
                node_id: None,
                runtime: Some(routine.runtime.clone()),
                model: routine.model.clone(),
                context_window: None,
                reasoning_effort: None,
                sandbox_mode: Some(routine.sandbox_mode),
                coordinator_mode: None,
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(routine.repo_path.clone()),
                preview_url: routine.preview_url.clone(),
                command: None,
                enable_cdp: None,
                allow_simulated: (routine.runtime == crate::protocol::AgentRuntime::Simulated)
                    .then_some(true),
                ..Default::default()
            })
            .await;

        let finished_at = Utc::now();
        routine.last_run_at = Some(started_at);

        let run = match bot_res {
            Ok(bot) => {
                routine.last_run_status = Some("dispatched".into());
                let _ = self.storage.upsert_routine(&routine);
                info!("Routine `{}` dispatched Bot {}", routine.name, bot.id);
                RoutineRun {
                    id: Uuid::new_v4().to_string(),
                    routine_id: routine.id.clone(),
                    trigger_source,
                    status: "dispatched".into(),
                    bot_id: Some(bot.id),
                    precheck_output,
                    error_message: None,
                    started_at,
                    finished_at,
                }
            }
            Err(err) => {
                routine.last_run_status = Some("failed".into());
                let _ = self.storage.upsert_routine(&routine);
                warn!("Routine `{}` failed to dispatch Bot: {err}", routine.name);
                RoutineRun {
                    id: Uuid::new_v4().to_string(),
                    routine_id: routine.id.clone(),
                    trigger_source,
                    status: "failed".into(),
                    bot_id: None,
                    precheck_output,
                    error_message: Some(err),
                    started_at,
                    finished_at,
                }
            }
        };

        let _ = self.storage.insert_routine_run(&run);
        Ok(run)
    }
}

struct PrecheckOutcome {
    passed: bool,
    output: String,
}

async fn run_precheck(cmd: &str, repo_path: &str, timeout_secs: u64) -> PrecheckOutcome {
    let mut command = if cfg!(target_os = "windows") {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", cmd]);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", cmd]);
        c
    };

    if std::path::Path::new(repo_path).is_dir() {
        command.current_dir(repo_path);
    }
    command.stdout(Stdio::piped()).stderr(Stdio::piped());

    let fut = command.output();
    match tokio::time::timeout(Duration::from_secs(timeout_secs.max(1)), fut).await {
        Ok(Ok(out)) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let stderr = String::from_utf8_lossy(&out.stderr);
            let mut combined = String::new();
            if !stdout.trim().is_empty() {
                combined.push_str(stdout.trim());
            }
            if !stderr.trim().is_empty() {
                if !combined.is_empty() {
                    combined.push('\n');
                }
                combined.push_str(stderr.trim());
            }
            if combined.len() > 1500 {
                combined.truncate(1500);
                combined.push('…');
            }
            PrecheckOutcome {
                passed: out.status.success(),
                output: if combined.is_empty() {
                    format!("exit code {}", out.status.code().unwrap_or(-1))
                } else {
                    combined
                },
            }
        }
        Ok(Err(err)) => PrecheckOutcome {
            passed: false,
            output: format!("Failed to spawn precheck: {err}"),
        },
        Err(_) => PrecheckOutcome {
            passed: false,
            output: format!("Precheck timed out after {timeout_secs}s"),
        },
    }
}

pub fn local_tz_offset_minutes() -> i32 {
    Local::now().offset().local_minus_utc() / 60
}

pub fn compute_next_run(
    kind: ScheduleKind,
    cron_expr: Option<&str>,
    interval_minutes: u64,
    run_at: Option<DateTime<Utc>>,
    tz_offset_minutes: i32,
    after: DateTime<Utc>,
) -> Result<DateTime<Utc>, String> {
    match kind {
        ScheduleKind::Interval => Ok(after + ChronoDuration::minutes(interval_minutes.max(1) as i64)),
        ScheduleKind::Once => {
            let ts = run_at.ok_or_else(|| "One-off schedule requires a run_at timestamp".to_string())?;
            Ok(ts)
        }
        ScheduleKind::Hourly
        | ScheduleKind::Daily
        | ScheduleKind::Weekdays
        | ScheduleKind::Weekly
        | ScheduleKind::Cron => {
            let expr = cron_expr
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("Schedule `{}` requires a cron_expr", kind.as_str()))?;
            let parsed = CronSchedule::parse(expr)?;
            parsed.next_after(after, tz_offset_minutes)
        }
    }
}

/// Lightweight 5-field crontab parser (`minute hour day-of-month month day-of-week`).
#[derive(Debug, Clone)]
pub struct CronSchedule {
    minutes: [bool; 60],
    hours: [bool; 24],
    days: [bool; 32],   // 1..=31
    months: [bool; 13], // 1..=12
    dows: [bool; 7],    // 0=Sun..=6=Sat
    dom_wildcard: bool,
    dow_wildcard: bool,
}

impl CronSchedule {
    pub fn parse(expr: &str) -> Result<Self, String> {
        let parts: Vec<&str> = expr.split_whitespace().collect();
        if parts.len() != 5 {
            return Err(format!(
                "Invalid cron expression `{expr}`: expected 5 fields (min hour dom month dow)"
            ));
        }

        let mut minutes = [false; 60];
        parse_cron_field(parts[0], 0, 59, false, &mut minutes)?;

        let mut hours = [false; 24];
        parse_cron_field(parts[1], 0, 23, false, &mut hours)?;

        let mut days = [false; 32];
        let dom_wildcard = parts[2] == "*";
        parse_cron_field(parts[2], 1, 31, false, &mut days)?;

        let mut months = [false; 13];
        parse_cron_field(parts[3], 1, 12, false, &mut months)?;

        let mut dows = [false; 7];
        let dow_wildcard = parts[4] == "*";
        parse_cron_field(parts[4], 0, 6, true, &mut dows)?;

        Ok(Self {
            minutes,
            hours,
            days,
            months,
            dows,
            dom_wildcard,
            dow_wildcard,
        })
    }

    pub fn next_after(
        &self,
        after_utc: DateTime<Utc>,
        tz_offset_minutes: i32,
    ) -> Result<DateTime<Utc>, String> {
        let clamped_secs = tz_offset_minutes.clamp(-12 * 60, 14 * 60) * 60;
        let offset = FixedOffset::east_opt(clamped_secs)
            .unwrap_or_else(|| FixedOffset::east_opt(0).unwrap());

        // Start strictly after `after_utc`, aligned to the next whole minute
        let local_after = after_utc.with_timezone(&offset);
        let mut cursor = (local_after + ChronoDuration::minutes(1))
            .with_second(0)
            .and_then(|dt| dt.with_nanosecond(0))
            .unwrap_or(local_after + ChronoDuration::minutes(1));

        let max_year = cursor.year() + 4;

        while cursor.year() <= max_year {
            let month = cursor.month() as usize;
            if !self.months[month] {
                // Jump to 1st of next month 00:00
                let (ny, nm) = if month == 12 {
                    (cursor.year() + 1, 1)
                } else {
                    (cursor.year(), (month + 1) as u32)
                };
                cursor = offset
                    .with_ymd_and_hms(ny, nm, 1, 0, 0, 0)
                    .single()
                    .ok_or_else(|| "Failed to advance cron month".to_string())?;
                continue;
            }

            let dom = cursor.day() as usize;
            let dow = cursor.weekday().num_days_from_sunday() as usize;
            let day_matches = match (self.dom_wildcard, self.dow_wildcard) {
                (true, true) => true,
                (false, true) => self.days[dom],
                (true, false) => self.dows[dow],
                (false, false) => self.days[dom] || self.dows[dow],
            };

            if !day_matches {
                // Jump to next day 00:00
                let next_day = (cursor.date_naive() + ChronoDuration::days(1))
                    .and_hms_opt(0, 0, 0)
                    .ok_or_else(|| "Failed to advance cron day".to_string())?;
                cursor = offset
                    .from_local_datetime(&next_day)
                    .single()
                    .ok_or_else(|| "Failed to construct cron day".to_string())?;
                continue;
            }

            let hour = cursor.hour() as usize;
            if !self.hours[hour] {
                cursor = (cursor + ChronoDuration::hours(1))
                    .with_minute(0)
                    .unwrap_or(cursor + ChronoDuration::hours(1));
                continue;
            }

            let min = cursor.minute() as usize;
            if !self.minutes[min] {
                cursor += ChronoDuration::minutes(1);
                continue;
            }

            return Ok(cursor.with_timezone(&Utc));
        }

        Err("No matching cron fire time found within 4 years".into())
    }
}

fn parse_cron_field(
    field: &str,
    min: usize,
    max: usize,
    is_dow: bool,
    table: &mut [bool],
) -> Result<(), String> {
    for part in field.split(',') {
        let part = part.trim();
        if part.is_empty() {
            return Err(format!("Empty segment in cron field `{field}`"));
        }

        let (range_str, step) = if let Some((lhs, rhs)) = part.split_once('/') {
            let step: usize = rhs
                .parse()
                .map_err(|_| format!("Invalid cron step `{rhs}` in `{field}`"))?;
            if step == 0 {
                return Err(format!("Cron step cannot be 0 in `{field}`"));
            }
            (lhs, step)
        } else {
            (part, 1)
        };

        let (start, end) = if range_str == "*" {
            (min, max)
        } else if let Some((a, b)) = range_str.split_once('-') {
            let s = parse_cron_value(a, is_dow)?;
            let e = parse_cron_value(b, is_dow)?;
            if s < min || e > max || s > e {
                return Err(format!("Cron range `{range_str}` out of bounds ({min}-{max})"));
            }
            (s, e)
        } else {
            let v = parse_cron_value(range_str, is_dow)?;
            if v < min || v > max {
                return Err(format!("Cron value `{range_str}` out of bounds ({min}-{max})"));
            }
            (v, if part.contains('/') { max } else { v })
        };

        let mut cur = start;
        while cur <= end {
            table[cur] = true;
            cur += step;
        }
    }
    Ok(())
}

fn parse_cron_value(raw: &str, is_dow: bool) -> Result<usize, String> {
    if is_dow {
        match raw.to_ascii_uppercase().as_str() {
            "SUN" | "7" => return Ok(0),
            "MON" => return Ok(1),
            "TUE" => return Ok(2),
            "WED" => return Ok(3),
            "THU" => return Ok(4),
            "FRI" => return Ok(5),
            "SAT" => return Ok(6),
            _ => {}
        }
    }
    raw.parse::<usize>()
        .map_err(|_| format!("Invalid cron token `{raw}`"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::AgentRuntime;

    #[test]
    fn parses_and_computes_next_cron_times() {
        // Friday 2026-12-25 09:30 UTC -> next weekdays 09:00 UTC should be Monday 2026-12-28 09:00 UTC
        let base = Utc.with_ymd_and_hms(2026, 12, 25, 9, 30, 0).unwrap();
        let sched = CronSchedule::parse("0 9 * * 1-5").unwrap();
        let next = sched.next_after(base, 0).unwrap();
        assert_eq!(next, Utc.with_ymd_and_hms(2026, 12, 28, 9, 0, 0).unwrap());

        // Timezone offset +8h (UTC+8): 09:00 UTC+8 = 01:00 UTC
        let base2 = Utc.with_ymd_and_hms(2026, 12, 25, 0, 30, 0).unwrap();
        let next_cn = sched.next_after(base2, 480).unwrap();
        assert_eq!(next_cn, Utc.with_ymd_and_hms(2026, 12, 25, 1, 0, 0).unwrap());

        // Invalid cron expression fails cleanly
        assert!(CronSchedule::parse("bad cron").is_err());
        assert!(CronSchedule::parse("99 * * * *").is_err());
    }

    #[tokio::test]
    async fn fires_due_routine_and_dispatches_bot() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::new(store.clone(), 17420);
        let sched = RoutineScheduler::new(store.clone(), mgr.clone());

        let mut routine = sched
            .create(CreateRoutineRequest {
                name: Some("Nightly-QA".into()),
                goal: "Run test suite and fix failures".into(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                sandbox_mode: None,
                repo_path: Some("/tmp".into()),
                preview_url: None,
                schedule_kind: Some(ScheduleKind::Interval),
                cron_expr: None,
                interval_minutes: 60,
                run_at: None,
                timezone_offset_minutes: Some(0),
                precheck_cmd: None,
                precheck_timeout_secs: None,
                enabled: Some(true),
            })
            .unwrap();

        // Force due now
        routine.next_run_at = Utc::now() - ChronoDuration::seconds(5);
        store.upsert_routine(&routine).unwrap();

        let fired = sched.tick_due_routines().await;
        assert_eq!(fired, 1);
        assert_eq!(mgr.list_bots().await.len(), 1);
        assert_eq!(mgr.list_bots().await[0].name, "Nightly-QA (Auto)");

        // Run history recorded
        let runs = sched.list_runs(&routine.id).unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].status, "dispatched");
        assert_eq!(runs[0].trigger_source, "scheduled");
        assert!(runs[0].bot_id.is_some());

        // Subsequent immediate tick should not double-fire
        assert_eq!(sched.tick_due_routines().await, 0);
    }

    #[tokio::test]
    async fn precheck_skips_scheduled_run_but_manual_run_bypasses_precheck() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::new(store.clone(), 17420);
        let sched = RoutineScheduler::new(store.clone(), mgr.clone());

        let mut routine = sched
            .create(CreateRoutineRequest {
                name: Some("Guarded-Audit".into()),
                goal: "Check PRs".into(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                sandbox_mode: None,
                repo_path: Some("/tmp".into()),
                preview_url: None,
                schedule_kind: Some(ScheduleKind::Interval),
                cron_expr: None,
                interval_minutes: 60,
                run_at: None,
                timezone_offset_minutes: Some(0),
                precheck_cmd: Some("echo 'no work' && exit 1".into()),
                precheck_timeout_secs: Some(15),
                enabled: Some(true),
            })
            .unwrap();

        routine.next_run_at = Utc::now() - ChronoDuration::seconds(5);
        store.upsert_routine(&routine).unwrap();

        // Scheduled tick should skip due to exit 1
        let fired = sched.tick_due_routines().await;
        assert_eq!(fired, 0);
        assert_eq!(mgr.list_bots().await.len(), 0);

        let runs = sched.list_runs(&routine.id).unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].status, "skipped_precheck");
        assert!(runs[0]
            .precheck_output
            .as_deref()
            .unwrap_or("")
            .contains("no work"));

        // Manual run_now intentionally bypasses precheck
        let manual = sched.run_now(&routine.id).await.unwrap();
        assert_eq!(manual.status, "dispatched");
        assert_eq!(manual.trigger_source, "manual");
        assert_eq!(mgr.list_bots().await.len(), 1);
    }

    #[tokio::test]
    async fn once_routine_auto_disables_after_firing() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let mgr = BotManager::new(store.clone(), 17420);
        let sched = RoutineScheduler::new(store.clone(), mgr.clone());

        let routine = sched
            .create(CreateRoutineRequest {
                name: Some("One-Off-Release".into()),
                goal: "Cut release tag".into(),
                runtime: Some(AgentRuntime::Simulated),
                model: None,
                sandbox_mode: None,
                repo_path: Some("/tmp".into()),
                preview_url: None,
                schedule_kind: Some(ScheduleKind::Once),
                cron_expr: None,
                interval_minutes: 60,
                run_at: Some(Utc::now() - ChronoDuration::seconds(2)),
                timezone_offset_minutes: Some(0),
                precheck_cmd: None,
                precheck_timeout_secs: None,
                enabled: Some(true),
            })
            .unwrap();

        assert_eq!(sched.tick_due_routines().await, 1);
        let updated = sched
            .list()
            .unwrap()
            .into_iter()
            .find(|r| r.id == routine.id)
            .unwrap();
        assert!(!updated.enabled);
        assert_eq!(updated.last_run_status.as_deref(), Some("dispatched"));
    }
}

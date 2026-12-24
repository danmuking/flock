use std::sync::Arc;
use std::time::Duration;

use chrono::{Duration as ChronoDuration, Utc};
use tracing::{info, warn};
use uuid::Uuid;

use crate::bot_manager::BotManager;
use crate::protocol::{CreateBotRequest, CreateRoutineRequest, Routine};
use crate::storage::Storage;

/// Background scheduler that periodically checks persisted `routines` in SQLite and dispatches
/// Bots automatically (respecting BotManager's `max_concurrency` queue).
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

    pub fn create(&self, req: CreateRoutineRequest) -> Result<Routine, String> {
        let interval = req.interval_minutes.max(1);
        let now = Utc::now();
        let id = Uuid::new_v4().to_string();
        let name = req
            .name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("Routine-{}", &id[..6]));
        let repo_path = req
            .repo_path
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                std::env::current_dir()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|_| ".".to_string())
            });

        let routine = Routine {
            id,
            name,
            goal: req.goal,
            runtime: req.runtime.unwrap_or_default(),
            sandbox_mode: req.sandbox_mode.unwrap_or_default(),
            repo_path,
            preview_url: req.preview_url.filter(|s| !s.trim().is_empty()),
            interval_minutes: interval,
            enabled: true,
            last_run_at: None,
            next_run_at: now + ChronoDuration::minutes(interval as i64),
            created_at: now,
        };

        self.storage.upsert_routine(&routine)?;
        Ok(routine)
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<Routine, String> {
        let mut list = self.storage.load_all_routines()?;
        let Some(routine) = list.iter_mut().find(|r| r.id == id) else {
            return Err(format!("Routine not found: {id}"));
        };
        routine.enabled = enabled;
        if enabled && routine.next_run_at < Utc::now() {
            routine.next_run_at = Utc::now() + ChronoDuration::minutes(routine.interval_minutes as i64);
        }
        let updated = routine.clone();
        self.storage.upsert_routine(&updated)?;
        Ok(updated)
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.storage.delete_routine(id)
    }

    /// Manually triggers a routine right now and advances its schedule.
    pub async fn run_now(&self, id: &str) -> Result<String, String> {
        let list = self.storage.load_all_routines()?;
        let Some(routine) = list.into_iter().find(|r| r.id == id) else {
            return Err(format!("Routine not found: {id}"));
        };
        self.execute_routine(routine).await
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
                match self.execute_routine(r).await {
                    Ok(_) => fired += 1,
                    Err(err) => warn!("Failed to execute scheduled routine: {err}"),
                }
            }
        }
        fired
    }

    async fn execute_routine(&self, mut routine: Routine) -> Result<String, String> {
        let now = Utc::now();
        routine.last_run_at = Some(now);
        routine.next_run_at = now + ChronoDuration::minutes(routine.interval_minutes as i64);
        self.storage.upsert_routine(&routine)?;

        let bot = self
            .manager
            .create_bot(CreateBotRequest {
                name: Some(format!("{} (Auto)", routine.name)),
                goal: routine.goal.clone(),
                runtime: Some(routine.runtime.clone()),
                sandbox_mode: Some(routine.sandbox_mode),
                parent_bot_id: None,
                depends_on: vec![],
                repo_path: Some(routine.repo_path.clone()),
                preview_url: routine.preview_url.clone(),
                command: None,
                enable_cdp: None,
            })
            .await?;

        info!("Routine `{}` dispatched Bot {}", routine.name, bot.id);
        Ok(bot.id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::AgentRuntime;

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
                sandbox_mode: None,
                repo_path: Some("/tmp".into()),
                preview_url: None,
                interval_minutes: 60,
            })
            .unwrap();

        // Force due now
        routine.next_run_at = Utc::now() - ChronoDuration::seconds(5);
        store.upsert_routine(&routine).unwrap();

        let fired = sched.tick_due_routines().await;
        assert_eq!(fired, 1);
        assert_eq!(mgr.list_bots().await.len(), 1);
        assert_eq!(mgr.list_bots().await[0].name, "Nightly-QA (Auto)");

        // Subsequent immediate tick should not double-fire
        assert_eq!(sched.tick_due_routines().await, 0);
    }
}

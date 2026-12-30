//! Orca-aligned ACP server pooling primitives:
//! - [`AcpSharedServerPool`]: lease-counted shared ACP server pool keyed by launch config,
//!   draining idle servers after `DEFAULT_IDLE_STOP_MS` (60s).
//! - [`AcpWarmSidecarPool`]: bounded warm pool (`max_workers = 2`, `idle_timeout = 5m`,
//!   circuit breaker: 3 failures → 2m cooldown) for tool-free short tasks (e.g. summaries/titles).

#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::acp_session::AcpSession;

/// Matches Orca's `DEFAULT_IDLE_STOP_MS = 60_000` in `acp-shared-server-pool.ts`.
pub const DEFAULT_SHARED_SERVER_IDLE_STOP: Duration = Duration::from_secs(60);

/// Matches Orca's `resolveWarmSidecarPoolOptions` defaults in `acp-warm-sidecar-turn.ts`.
pub const DEFAULT_WARM_SIDECAR_MAX_WORKERS: usize = 2;
pub const DEFAULT_WARM_SIDECAR_IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
pub const DEFAULT_WARM_SIDECAR_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
pub const DEFAULT_WARM_SIDECAR_BREAKER_THRESHOLD: u32 = 3;
pub const DEFAULT_WARM_SIDECAR_BREAKER_COOLDOWN: Duration = Duration::from_secs(2 * 60);

/// Deterministic key grouping compatible ACP sessions onto one shared server process.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SharedServerKey {
    pub runtime: String,
    pub workdir: String,
    pub mcp_digest: String,
    pub sandbox_mode: String,
    pub coordinator_mode: String,
}

impl SharedServerKey {
    pub fn new(
        runtime: impl Into<String>,
        workdir: impl Into<String>,
        mcp_digest: impl Into<String>,
        sandbox_mode: impl Into<String>,
        coordinator_mode: impl Into<String>,
    ) -> Self {
        Self {
            runtime: runtime.into(),
            workdir: workdir.into(),
            mcp_digest: mcp_digest.into(),
            sandbox_mode: sandbox_mode.into(),
            coordinator_mode: coordinator_mode.into(),
        }
    }
}

struct PooledServerEntry {
    session: Arc<AcpSession>,
    leases: AtomicUsize,
    draining: AtomicBool,
    last_freed_at: Mutex<Option<Instant>>,
}

impl PooledServerEntry {
    fn is_idle(&self) -> bool {
        self.leases.load(Ordering::SeqCst) == 0
    }
}

/// Snapshot of shared-server pool metrics exposed via `/api/health` and `/api/settings`.
#[derive(Debug, Clone, Serialize)]
pub struct AcpPoolStats {
    pub shared_servers: usize,
    pub active_leases: usize,
    pub warm_sidecar_workers: usize,
    pub warm_sidecar_max_workers: usize,
    pub warm_sidecar_open_breakers: usize,
}

/// Lease handle keeping a pooled [`AcpSession`] alive until dropped.
pub struct AcpSharedServerLease {
    key: SharedServerKey,
    entry: Arc<PooledServerEntry>,
    pool: Arc<AcpSharedServerPoolInner>,
    released: AtomicBool,
}

impl AcpSharedServerLease {
    pub fn session(&self) -> &Arc<AcpSession> {
        &self.entry.session
    }

    pub fn key(&self) -> &SharedServerKey {
        &self.key
    }
}

impl Drop for AcpSharedServerLease {
    fn drop(&mut self) {
        if self.released.swap(true, Ordering::SeqCst) {
            return;
        }
        let prev = self.entry.leases.fetch_sub(1, Ordering::SeqCst);
        if prev == 1 {
            if let Ok(mut guard) = self.entry.last_freed_at.lock() {
                *guard = Some(Instant::now());
            }
            if self.entry.draining.load(Ordering::SeqCst) || !self.entry.session.is_alive() {
                self.pool.remove_and_terminate(&self.key, &self.entry);
            }
        }
    }
}

struct AcpSharedServerPoolInner {
    servers: Mutex<HashMap<SharedServerKey, Arc<PooledServerEntry>>>,
    idle_stop: Duration,
}

impl AcpSharedServerPoolInner {
    fn remove_and_terminate(&self, key: &SharedServerKey, target: &Arc<PooledServerEntry>) {
        let should_terminate = if let Ok(mut map) = self.servers.lock() {
            if map
                .get(key)
                .is_some_and(|existing| Arc::ptr_eq(existing, target))
            {
                map.remove(key);
                true
            } else {
                false
            }
        } else {
            false
        };
        if should_terminate {
            target.session.terminate();
        }
    }
}

/// Lease-counted pool of shared ACP server sessions (Orca-aligned).
#[derive(Clone)]
pub struct AcpSharedServerPool {
    inner: Arc<AcpSharedServerPoolInner>,
}

impl Default for AcpSharedServerPool {
    fn default() -> Self {
        Self::new(DEFAULT_SHARED_SERVER_IDLE_STOP)
    }
}

impl AcpSharedServerPool {
    pub fn new(idle_stop: Duration) -> Self {
        Self {
            inner: Arc::new(AcpSharedServerPoolInner {
                servers: Mutex::new(HashMap::new()),
                idle_stop,
            }),
        }
    }

    /// Acquires a lease on an existing healthy non-draining server for `key`, if present.
    pub fn try_acquire(&self, key: &SharedServerKey) -> Option<AcpSharedServerLease> {
        let map = self.inner.servers.lock().ok()?;
        let entry = map.get(key)?;
        if entry.draining.load(Ordering::SeqCst) || !entry.session.is_alive() {
            return None;
        }
        entry.leases.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = entry.last_freed_at.lock() {
            *guard = None;
        }
        Some(AcpSharedServerLease {
            key: key.clone(),
            entry: entry.clone(),
            pool: self.inner.clone(),
            released: AtomicBool::new(false),
        })
    }

    /// Registers a newly connected server session under `key` and returns its initial lease.
    pub fn insert_and_lease(
        &self,
        key: SharedServerKey,
        session: Arc<AcpSession>,
    ) -> AcpSharedServerLease {
        let entry = Arc::new(PooledServerEntry {
            session,
            leases: AtomicUsize::new(1),
            draining: AtomicBool::new(false),
            last_freed_at: Mutex::new(None),
        });
        if let Ok(mut map) = self.inner.servers.lock() {
            if let Some(old) = map.insert(key.clone(), entry.clone()) {
                old.draining.store(true, Ordering::SeqCst);
                if old.is_idle() {
                    old.session.terminate();
                }
            }
        }
        AcpSharedServerLease {
            key,
            entry,
            pool: self.inner.clone(),
            released: AtomicBool::new(false),
        }
    }

    /// Marks matching servers as draining: idle ones stop immediately, leased ones stop
    /// when their last lease drops.
    pub fn retire_matching<F>(&self, predicate: F) -> usize
    where
        F: Fn(&SharedServerKey) -> bool,
    {
        let mut retired_now = Vec::new();
        if let Ok(mut map) = self.inner.servers.lock() {
            let keys: Vec<SharedServerKey> = map.keys().filter(|k| predicate(k)).cloned().collect();
            for key in keys {
                if let Some(entry) = map.get(&key) {
                    entry.draining.store(true, Ordering::SeqCst);
                    if entry.is_idle() {
                        if let Some(removed) = map.remove(&key) {
                            retired_now.push(removed);
                        }
                    }
                }
            }
        }
        let count = retired_now.len();
        for entry in retired_now {
            entry.session.terminate();
        }
        count
    }

    /// Stops all pooled servers whose leases have been idle for at least `idle_stop`
    /// (or whose underlying process exited).
    pub fn sweep_idle(&self, now: Instant) -> usize {
        let mut to_stop = Vec::new();
        if let Ok(mut map) = self.inner.servers.lock() {
            let keys: Vec<SharedServerKey> = map
                .iter()
                .filter_map(|(k, entry)| {
                    if !entry.session.is_alive() {
                        return Some(k.clone());
                    }
                    if !entry.is_idle() {
                        return None;
                    }
                    let freed_at = entry.last_freed_at.lock().ok().and_then(|g| *g);
                    if entry.draining.load(Ordering::SeqCst)
                        || freed_at.is_some_and(|t| now.saturating_duration_since(t) >= self.inner.idle_stop)
                    {
                        Some(k.clone())
                    } else {
                        None
                    }
                })
                .collect();
            for key in keys {
                if let Some(removed) = map.remove(&key) {
                    to_stop.push(removed);
                }
            }
        }
        let count = to_stop.len();
        for entry in to_stop {
            entry.session.terminate();
        }
        count
    }

    pub fn stats(&self) -> (usize, usize) {
        if let Ok(map) = self.inner.servers.lock() {
            let active_leases: usize = map
                .values()
                .map(|e| e.leases.load(Ordering::SeqCst))
                .sum();
            (map.len(), active_leases)
        } else {
            (0, 0)
        }
    }

    /// Terminates all pooled servers on daemon shutdown.
    pub fn close_all(&self) {
        let drained: Vec<Arc<PooledServerEntry>> = if let Ok(mut map) = self.inner.servers.lock() {
            map.drain().map(|(_, v)| v).collect()
        } else {
            Vec::new()
        };
        for entry in drained {
            entry.draining.store(true, Ordering::SeqCst);
            entry.session.terminate();
        }
    }
}

#[derive(Debug, Clone)]
struct BreakerState {
    failures: u32,
    open_until: Option<Instant>,
}

#[derive(Debug, Clone)]
struct WarmWorkerSlot {
    id: String,
    last_used_at: Instant,
    busy: bool,
}

/// Configuration for [`AcpWarmSidecarPool`] (mirrors Orca's `AcpWarmSidecarPoolOptions`).
#[derive(Debug, Clone)]
pub struct WarmSidecarConfig {
    pub max_workers: usize,
    pub idle_timeout: Duration,
    pub request_timeout: Duration,
    pub breaker_threshold: u32,
    pub breaker_cooldown: Duration,
}

impl Default for WarmSidecarConfig {
    fn default() -> Self {
        Self {
            max_workers: DEFAULT_WARM_SIDECAR_MAX_WORKERS,
            idle_timeout: DEFAULT_WARM_SIDECAR_IDLE_TIMEOUT,
            request_timeout: DEFAULT_WARM_SIDECAR_REQUEST_TIMEOUT,
            breaker_threshold: DEFAULT_WARM_SIDECAR_BREAKER_THRESHOLD,
            breaker_cooldown: DEFAULT_WARM_SIDECAR_BREAKER_COOLDOWN,
        }
    }
}

/// Bounded warm pool coordinator with per-key circuit breakers for short tool-free tasks.
#[derive(Clone)]
pub struct AcpWarmSidecarPool {
    config: WarmSidecarConfig,
    workers: Arc<Mutex<HashMap<String, WarmWorkerSlot>>>,
    breakers: Arc<Mutex<HashMap<String, BreakerState>>>,
}

impl Default for AcpWarmSidecarPool {
    fn default() -> Self {
        Self::new(WarmSidecarConfig::default())
    }
}

impl AcpWarmSidecarPool {
    pub fn new(config: WarmSidecarConfig) -> Self {
        Self {
            config,
            workers: Arc::new(Mutex::new(HashMap::new())),
            breakers: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn config(&self) -> &WarmSidecarConfig {
        &self.config
    }

    /// Returns `true` if the circuit breaker for `key` is currently open.
    pub fn is_breaker_open(&self, key: &str, now: Instant) -> bool {
        let Ok(map) = self.breakers.lock() else {
            return false;
        };
        map.get(key)
            .and_then(|b| b.open_until)
            .is_some_and(|until| until > now)
    }

    /// Reserves or allocates a worker slot respecting `max_workers` and circuit breaker state.
    /// Evicts the oldest idle worker if the pool is at capacity.
    pub fn acquire_slot(&self, key: &str, now: Instant) -> Option<String> {
        if self.is_breaker_open(key, now) {
            return None;
        }
        let mut workers = self.workers.lock().ok()?;
        if let Some(slot) = workers.get_mut(key) {
            if !slot.busy {
                slot.busy = true;
                slot.last_used_at = now;
                return Some(slot.id.clone());
            }
            return None;
        }
        if workers.len() >= self.config.max_workers {
            let oldest_idle = workers
                .iter()
                .filter(|(_, s)| !s.busy)
                .min_by_key(|(_, s)| s.last_used_at)
                .map(|(k, _)| k.clone())?;
            workers.remove(&oldest_idle);
        }
        let id = format!("sidecar-{key}");
        workers.insert(
            key.to_string(),
            WarmWorkerSlot {
                id: id.clone(),
                last_used_at: now,
                busy: true,
            },
        );
        Some(id)
    }

    /// Releases a worker slot and resets its circuit breaker on success.
    pub fn release_slot(&self, key: &str, success: bool, now: Instant) {
        if let Ok(mut workers) = self.workers.lock() {
            if let Some(slot) = workers.get_mut(key) {
                slot.busy = false;
                slot.last_used_at = now;
            }
        }
        if success {
            if let Ok(mut breakers) = self.breakers.lock() {
                breakers.remove(key);
            }
        } else {
            self.record_failure(key, now);
        }
    }

    pub fn record_failure(&self, key: &str, now: Instant) {
        if let Ok(mut breakers) = self.breakers.lock() {
            let entry = breakers.entry(key.to_string()).or_insert(BreakerState {
                failures: 0,
                open_until: None,
            });
            entry.failures += 1;
            if entry.failures >= self.config.breaker_threshold {
                entry.open_until = Some(now + self.config.breaker_cooldown);
            }
        }
    }

    /// Evicts idle workers older than `idle_timeout`.
    pub fn sweep_idle(&self, now: Instant) -> usize {
        let Ok(mut workers) = self.workers.lock() else {
            return 0;
        };
        let before = workers.len();
        workers.retain(|_, slot| {
            slot.busy || now.saturating_duration_since(slot.last_used_at) < self.config.idle_timeout
        });
        before - workers.len()
    }

    pub fn stats(&self, now: Instant) -> (usize, usize) {
        let worker_count = self.workers.lock().map(|w| w.len()).unwrap_or(0);
        let open_breakers = self
            .breakers
            .lock()
            .map(|b| {
                b.values()
                    .filter(|s| s.open_until.is_some_and(|u| u > now))
                    .count()
            })
            .unwrap_or(0);
        (worker_count, open_breakers)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn warm_sidecar_pool_enforces_cap_idle_eviction_and_circuit_breaker() {
        let pool = AcpWarmSidecarPool::new(WarmSidecarConfig {
            max_workers: 2,
            idle_timeout: Duration::from_secs(300),
            request_timeout: Duration::from_secs(30),
            breaker_threshold: 3,
            breaker_cooldown: Duration::from_secs(120),
        });
        let t0 = Instant::now();

        // Fill pool to max_workers=2
        assert!(pool.acquire_slot("a", t0).is_some());
        assert!(pool.acquire_slot("b", t0).is_some());
        // Both busy -> third cannot evict
        assert!(pool.acquire_slot("c", t0).is_none());

        // Release oldest ("a"), now "c" evicts "a"
        pool.release_slot("a", true, t0 + Duration::from_secs(1));
        assert!(pool.acquire_slot("c", t0 + Duration::from_secs(2)).is_some());
        assert_eq!(pool.stats(t0 + Duration::from_secs(2)).0, 2);

        // Idle sweep removes workers idle >= 300s
        pool.release_slot("b", true, t0 + Duration::from_secs(10));
        assert_eq!(pool.sweep_idle(t0 + Duration::from_secs(309)), 0);
        assert_eq!(pool.sweep_idle(t0 + Duration::from_secs(311)), 1);

        // Circuit breaker opens after 3 failures and closes after cooldown
        pool.record_failure("x", t0);
        pool.record_failure("x", t0);
        assert!(!pool.is_breaker_open("x", t0));
        pool.record_failure("x", t0);
        assert!(pool.is_breaker_open("x", t0 + Duration::from_secs(60)));
        assert!(pool.acquire_slot("x", t0 + Duration::from_secs(60)).is_none());
        assert!(!pool.is_breaker_open("x", t0 + Duration::from_secs(121)));
    }
}

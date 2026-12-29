//! CLI Account Usage & Quota Tracking (Orca-aligned).
//!
//! Fetches real plan quota windows from locally signed-in CLI credentials:
//! - Claude Code (`claude_code`): `GET https://api.anthropic.com/api/oauth/usage`
//! - Codex (`codex`): `GET https://chatgpt.com/backend-api/wham/usage`
//! - Cursor (`cursor_cli`): `GET https://cursor.com/api/usage-summary`
//! - Gemini CLI (`gemini_cli`): `POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota`
//! - CodeBuddy (`codebuddy`): local auth presence + Flock session token telemetry
//!
//! Security guarantees:
//! - Raw OAuth tokens / cookies are read strictly in-memory inside fetchers and are
//!   NEVER serialized into API responses, WebSocket events, or logs.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{broadcast, RwLock};
use tracing::debug;

use crate::bot_manager::BotManager;
use crate::protocol::{AgentRuntime, ServerEvent};

const API_TIMEOUT_SECS: u64 = 10;
const DEFAULT_POLL_INTERVAL_SECS: u64 = 300;
const MIN_REFRESH_COOLDOWN_SECS: u64 = 15;

const CLAUDE_USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
const CODEX_USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
const CURSOR_USAGE_SUMMARY_URL: &str = "https://cursor.com/api/usage-summary";
const CURSOR_OAUTH_REFRESH_URL: &str = "https://api2.cursor.sh/oauth/token";
const CURSOR_KEYCHAIN_ACCESS_SERVICE: &str = "cursor-access-token";
const CURSOR_KEYCHAIN_REFRESH_SERVICE: &str = "cursor-refresh-token";
const CURSOR_KEYCHAIN_ACCOUNT: &str = "cursor-user";
const GEMINI_QUOTA_URL: &str =
    "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct UsageWindow {
    pub label: String,
    pub used_percent: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_minutes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderUsageSnapshot {
    pub provider: String,
    pub label: String,
    /// `"ok" | "not_configured" | "auth_expired" | "rate_limited" | "error"`
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<UsageWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weekly: Option<UsageWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monthly: Option<UsageWindow>,
    #[serde(default)]
    pub buckets: Vec<UsageWindow>,
    /// Local Flock telemetry: total context tokens observed across Bots using this CLI.
    #[serde(default)]
    pub local_tokens: u64,
    /// Local Flock telemetry: number of Bots configured with this CLI.
    #[serde(default)]
    pub local_bots: usize,
    /// Local Flock telemetry: whether any Bot on this CLI is currently rate-limited.
    #[serde(default)]
    pub any_rate_limited: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountUsageSnapshot {
    pub providers: Vec<ProviderUsageSnapshot>,
    pub updated_at: String,
}

impl Default for AccountUsageSnapshot {
    fn default() -> Self {
        Self {
            providers: Vec::new(),
            updated_at: Utc::now().to_rfc3339(),
        }
    }
}

#[derive(Clone)]
pub struct UsageService {
    client: reqwest::Client,
    manager: BotManager,
    events_tx: broadcast::Sender<ServerEvent>,
    cache: Arc<RwLock<Option<(AccountUsageSnapshot, Instant)>>>,
}

impl UsageService {
    pub fn new(manager: BotManager, events_tx: broadcast::Sender<ServerEvent>) -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(API_TIMEOUT_SECS))
            .user_agent(concat!("flock-daemon/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            manager,
            events_tx,
            cache: Arc::new(RwLock::new(None)),
        }
    }

    /// Returns cached usage snapshot if fresh, otherwise fetches live from configured providers.
    pub async fn get_or_fetch(&self) -> AccountUsageSnapshot {
        {
            let guard = self.cache.read().await;
            if let Some((snap, at)) = guard.as_ref() {
                if at.elapsed() < Duration::from_secs(DEFAULT_POLL_INTERVAL_SECS) {
                    return snap.clone();
                }
            }
        }
        self.refresh(false).await
    }

    /// Refreshes usage across all supported CLI providers.
    /// When `force == false`, honors a short cooldown so bursts don't hammer upstream APIs.
    pub async fn refresh(&self, force: bool) -> AccountUsageSnapshot {
        if !force {
            let guard = self.cache.read().await;
            if let Some((snap, at)) = guard.as_ref() {
                if at.elapsed() < Duration::from_secs(MIN_REFRESH_COOLDOWN_SECS) {
                    return snap.clone();
                }
            }
        }

        let local_stats = self.collect_local_runtime_stats().await;

        let (claude, codex, cursor, gemini, codebuddy) = tokio::join!(
            fetch_claude_usage(&self.client, local_stats.get(&AgentRuntime::ClaudeCode)),
            fetch_codex_usage(&self.client, local_stats.get(&AgentRuntime::Codex)),
            fetch_cursor_usage(&self.client, local_stats.get(&AgentRuntime::CursorCli)),
            fetch_gemini_usage(&self.client, local_stats.get(&AgentRuntime::GeminiCli)),
            fetch_codebuddy_usage(local_stats.get(&AgentRuntime::CodeBuddy)),
        );

        let snap = AccountUsageSnapshot {
            providers: vec![claude, codex, cursor, gemini, codebuddy],
            updated_at: Utc::now().to_rfc3339(),
        };

        {
            let mut guard = self.cache.write().await;
            *guard = Some((snap.clone(), Instant::now()));
        }

        let _ = self.events_tx.send(ServerEvent::UsageUpdated {
            usage: snap.clone(),
        });

        snap
    }

    /// Spawns a background poller that refreshes CLI account usage periodically.
    pub fn spawn_background_poller(&self) {
        let svc = self.clone();
        let interval_secs = std::env::var("FLOCK_USAGE_POLL_INTERVAL_SECS")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_POLL_INTERVAL_SECS)
            .clamp(60, 3600);

        tokio::spawn(async move {
            // Brief startup delay so daemon boot is never slowed down
            tokio::time::sleep(Duration::from_secs(4)).await;
            let _ = svc.refresh(true).await;

            let mut ticker = tokio::time::interval(Duration::from_secs(interval_secs));
            ticker.tick().await;
            loop {
                ticker.tick().await;
                let _ = svc.refresh(true).await;
            }
        });
    }

    async fn collect_local_runtime_stats(&self) -> HashMap<AgentRuntime, LocalRuntimeStats> {
        let bots = self.manager.list_bots().await;
        let mut map: HashMap<AgentRuntime, LocalRuntimeStats> = HashMap::new();
        for bot in bots {
            let entry = map.entry(bot.runtime).or_default();
            entry.bot_count += 1;
            entry.total_tokens = entry.total_tokens.saturating_add(bot.context_tokens);
            if bot.rate_limited {
                entry.any_rate_limited = true;
            }
        }
        map
    }
}

#[derive(Default, Clone, Copy)]
struct LocalRuntimeStats {
    bot_count: usize,
    total_tokens: u64,
    any_rate_limited: bool,
}

fn apply_local_stats(snap: &mut ProviderUsageSnapshot, stats: Option<&LocalRuntimeStats>) {
    if let Some(st) = stats {
        snap.local_bots = st.bot_count;
        snap.local_tokens = st.total_tokens;
        snap.any_rate_limited = st.any_rate_limited;
        if st.any_rate_limited && snap.status == "ok" {
            snap.status = "rate_limited".into();
        }
    }
}

fn base_provider(provider: &str, label: &str, status: &str) -> ProviderUsageSnapshot {
    ProviderUsageSnapshot {
        provider: provider.into(),
        label: label.into(),
        status: status.into(),
        plan_type: None,
        session: None,
        weekly: None,
        monthly: None,
        buckets: Vec::new(),
        local_tokens: 0,
        local_bots: 0,
        any_rate_limited: false,
        error: None,
        updated_at: Utc::now().to_rfc3339(),
    }
}

fn clamp_percent(v: f64) -> f64 {
    if !v.is_finite() {
        return 0.0;
    }
    (v.clamp(0.0, 100.0) * 10.0).round() / 10.0
}

fn parse_reset_timestamp(val: Option<&Value>) -> Option<String> {
    let v = val?;
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(n) = v.as_i64() {
        let secs = if n > 10_000_000_000 { n / 1000 } else { n };
        return DateTime::from_timestamp(secs, 0).map(|dt| dt.to_rfc3339());
    }
    if let Some(f) = v.as_f64() {
        if f.is_finite() && f > 0.0 {
            let secs = if f > 10_000_000_000.0 {
                (f / 1000.0) as i64
            } else {
                f as i64
            };
            return DateTime::from_timestamp(secs, 0).map(|dt| dt.to_rfc3339());
        }
    }
    None
}

// ---------------------------------------------------------------------------
// 1. Claude Code (`~/.claude/.credentials.json` + macOS Keychain fallback)
// ---------------------------------------------------------------------------

struct ClaudeCreds {
    access_token: String,
    plan_type: Option<String>,
}

fn read_claude_credentials() -> Option<ClaudeCreds> {
    let config_dir = std::env::var("CLAUDE_CONFIG_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".claude")));

    if let Some(dir) = config_dir {
        let cred_path = dir.join(".credentials.json");
        if let Ok(raw) = std::fs::read_to_string(&cred_path) {
            if let Some(creds) = parse_claude_credentials_json(&raw) {
                return Some(creds);
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("security")
            .args([
                "find-generic-password",
                "-s",
                "Claude Code-credentials",
                "-w",
            ])
            .output()
        {
            if out.status.success() {
                if let Ok(raw) = String::from_utf8(out.stdout) {
                    if let Some(creds) = parse_claude_credentials_json(raw.trim()) {
                        return Some(creds);
                    }
                }
            }
        }
    }

    None
}

fn parse_claude_credentials_json(raw: &str) -> Option<ClaudeCreds> {
    let cleaned = raw.trim_start_matches('\u{feff}').trim();
    let v: Value = serde_json::from_str(cleaned).ok()?;
    let oauth = v.get("claudeAiOauth")?;
    let token = oauth
        .get("accessToken")
        .and_then(|t| t.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let plan_type = oauth
        .get("rateLimitTier")
        .or_else(|| oauth.get("subscriptionType"))
        .and_then(|p| p.as_str())
        .map(format_plan_label);
    Some(ClaudeCreds {
        access_token: token,
        plan_type,
    })
}

pub fn parse_claude_usage_response(
    data: &Value,
    fallback_plan: Option<String>,
) -> ProviderUsageSnapshot {
    let mut snap = base_provider("claude_code", "Claude Code", "ok");
    snap.plan_type = fallback_plan;

    let map_window = |obj: Option<&Value>, label: &str, mins: u64| -> Option<UsageWindow> {
        let obj = obj?;
        let pct = obj
            .get("utilization")
            .or_else(|| obj.get("used_percentage"))
            .or_else(|| obj.get("percent"))
            .and_then(|v| v.as_f64())?;
        Some(UsageWindow {
            label: label.into(),
            used_percent: clamp_percent(pct),
            resets_at: parse_reset_timestamp(obj.get("resets_at")),
            window_minutes: Some(mins),
            detail: None,
        })
    };

    snap.session = map_window(data.get("five_hour"), "5h Session", 300);
    snap.weekly = map_window(data.get("seven_day"), "7d Weekly", 10_080);

    if let Some(extra) = data.get("extra_usage") {
        let is_enabled = extra
            .get("is_enabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if is_enabled {
            let used = extra
                .get("used_credits")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let limit = extra
                .get("monthly_limit")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            if limit > 0.0 {
                snap.monthly = Some(UsageWindow {
                    label: "Extra Usage".into(),
                    used_percent: clamp_percent((used / limit) * 100.0),
                    resets_at: None,
                    window_minutes: None,
                    detail: Some(format!("${:.2} / ${:.2}", used / 100.0, limit / 100.0)),
                });
            }
        }
    }

    if snap.session.as_ref().is_some_and(|w| w.used_percent >= 100.0)
        || snap.weekly.as_ref().is_some_and(|w| w.used_percent >= 100.0)
    {
        snap.status = "rate_limited".into();
    }

    snap
}

async fn fetch_claude_usage(
    client: &reqwest::Client,
    local: Option<&LocalRuntimeStats>,
) -> ProviderUsageSnapshot {
    let Some(creds) = read_claude_credentials() else {
        let mut snap = base_provider("claude_code", "Claude Code", "not_configured");
        apply_local_stats(&mut snap, local);
        return snap;
    };

    let resp = client
        .get(CLAUDE_USAGE_URL)
        .header("Authorization", format!("Bearer {}", creds.access_token))
        .header("anthropic-beta", "oauth-2025-04-20")
        .header("Accept", "application/json")
        .send()
        .await;

    let mut snap = match resp {
        Ok(r) if r.status().is_success() => match r.json::<Value>().await {
            Ok(json) => parse_claude_usage_response(&json, creds.plan_type),
            Err(e) => {
                let mut s = base_provider("claude_code", "Claude Code", "error");
                s.plan_type = creds.plan_type;
                s.error = Some(format!("Invalid usage payload: {e}"));
                s
            }
        },
        Ok(r) if r.status().as_u16() == 401 || r.status().as_u16() == 403 => {
            let mut s = base_provider("claude_code", "Claude Code", "auth_expired");
            s.plan_type = creds.plan_type;
            s.error = Some("Claude Code sign-in expired — run `claude` to re-authenticate".into());
            s
        }
        Ok(r) if r.status().as_u16() == 429 => {
            let mut s = base_provider("claude_code", "Claude Code", "rate_limited");
            s.plan_type = creds.plan_type;
            s.error = Some("Usage API rate limited (HTTP 429)".into());
            s
        }
        Ok(r) => {
            let mut s = base_provider("claude_code", "Claude Code", "error");
            s.plan_type = creds.plan_type;
            s.error = Some(format!("HTTP {}", r.status().as_u16()));
            s
        }
        Err(e) => {
            debug!("Claude usage fetch failed: {e}");
            let mut s = base_provider("claude_code", "Claude Code", "error");
            s.plan_type = creds.plan_type;
            s.error = Some(format!("Network error: {e}"));
            s
        }
    };

    apply_local_stats(&mut snap, local);
    snap
}

// ---------------------------------------------------------------------------
// 2. Codex (`~/.codex/auth.json` -> `chatgpt.com/backend-api/wham/usage`)
// ---------------------------------------------------------------------------

struct CodexCreds {
    access_token: String,
    account_id: Option<String>,
}

fn read_codex_credentials() -> Option<CodexCreds> {
    let codex_dir = std::env::var("CODEX_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".codex")));

    let auth_path = codex_dir?.join("auth.json");
    let raw = std::fs::read_to_string(&auth_path).ok()?;
    parse_codex_credentials_json(&raw)
}

fn parse_codex_credentials_json(raw: &str) -> Option<CodexCreds> {
    let v: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}').trim()).ok()?;
    let tokens = v.get("tokens").unwrap_or(&v);
    let access_token = tokens
        .get("access_token")
        .and_then(|t| t.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let account_id = tokens
        .get("account_id")
        .and_then(|a| a.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    Some(CodexCreds {
        access_token,
        account_id,
    })
}

pub fn parse_codex_usage_response(data: &Value) -> ProviderUsageSnapshot {
    let mut snap = base_provider("codex", "Codex", "ok");
    snap.plan_type = data
        .get("plan_type")
        .and_then(|p| p.as_str())
        .map(format_plan_label);

    let map_win = |w: Option<&Value>, default_label: &str, default_mins: u64| -> Option<UsageWindow> {
        let w = w?;
        let pct = w.get("used_percent").and_then(|v| v.as_f64())?;
        let mins = w
            .get("limit_window_seconds")
            .and_then(|s| s.as_u64())
            .filter(|&s| s > 0)
            .map(|s| s.div_ceil(60))
            .unwrap_or(default_mins);
        Some(UsageWindow {
            label: default_label.into(),
            used_percent: clamp_percent(pct),
            resets_at: parse_reset_timestamp(w.get("reset_at")),
            window_minutes: Some(mins),
            detail: None,
        })
    };

    if let Some(rl) = data.get("rate_limit") {
        snap.session = map_win(rl.get("primary_window"), "5h Session", 300);
        snap.weekly = map_win(rl.get("secondary_window"), "7d Weekly", 10_080);
    }

    if let Some(credits) = data.get("credits") {
        if credits
            .get("has_credits")
            .and_then(|b| b.as_bool())
            .unwrap_or(false)
        {
            let unlimited = credits
                .get("unlimited")
                .and_then(|b| b.as_bool())
                .unwrap_or(false);
            let balance = credits
                .get("balance")
                .map(|b| match b {
                    Value::String(s) => s.clone(),
                    Value::Number(n) => n.to_string(),
                    _ => String::new(),
                })
                .filter(|s| !s.is_empty());
            if unlimited || balance.is_some() {
                snap.buckets.push(UsageWindow {
                    label: "Credits".into(),
                    used_percent: 0.0,
                    resets_at: None,
                    window_minutes: None,
                    detail: Some(if unlimited {
                        "Unlimited".into()
                    } else {
                        format!("Balance: {}", balance.unwrap_or_default())
                    }),
                });
            }
        }
    }

    if snap.session.as_ref().is_some_and(|w| w.used_percent >= 100.0)
        || snap.weekly.as_ref().is_some_and(|w| w.used_percent >= 100.0)
    {
        snap.status = "rate_limited".into();
    }

    snap
}

async fn fetch_codex_usage(
    client: &reqwest::Client,
    local: Option<&LocalRuntimeStats>,
) -> ProviderUsageSnapshot {
    let Some(creds) = read_codex_credentials() else {
        let mut snap = base_provider("codex", "Codex", "not_configured");
        apply_local_stats(&mut snap, local);
        return snap;
    };

    let mut req = client
        .get(CODEX_USAGE_URL)
        .header("Authorization", format!("Bearer {}", creds.access_token))
        .header("Accept", "application/json");
    if let Some(acc) = creds.account_id {
        req = req.header("ChatGPT-Account-Id", acc);
    }

    let mut snap = match req.send().await {
        Ok(r) if r.status().is_success() => match r.json::<Value>().await {
            Ok(json) => parse_codex_usage_response(&json),
            Err(e) => {
                let mut s = base_provider("codex", "Codex", "error");
                s.error = Some(format!("Invalid Codex usage payload: {e}"));
                s
            }
        },
        Ok(r) if r.status().as_u16() == 401 || r.status().as_u16() == 403 => {
            let mut s = base_provider("codex", "Codex", "auth_expired");
            s.error = Some("Codex sign-in expired — run `codex login`".into());
            s
        }
        Ok(r) if r.status().as_u16() == 429 => {
            let mut s = base_provider("codex", "Codex", "rate_limited");
            s.error = Some("Usage API rate limited (HTTP 429)".into());
            s
        }
        Ok(r) => {
            let mut s = base_provider("codex", "Codex", "error");
            s.error = Some(format!("HTTP {}", r.status().as_u16()));
            s
        }
        Err(e) => {
            debug!("Codex usage fetch failed: {e}");
            let mut s = base_provider("codex", "Codex", "error");
            s.error = Some(format!("Network error: {e}"));
            s
        }
    };

    apply_local_stats(&mut snap, local);
    snap
}

// ---------------------------------------------------------------------------
// 3. Cursor (`CURSOR_AUTH_TOKEN`, `auth.json`, or macOS Keychain)
// ---------------------------------------------------------------------------

#[derive(Default)]
struct CursorCreds {
    access_token: Option<String>,
    refresh_token: Option<String>,
}

fn read_macos_keychain_secret(service: &str, account: &str) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("security")
            .args(["find-generic-password", "-w", "-s", service, "-a", account])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let secret = String::from_utf8(output.stdout).ok()?;
        let trimmed = secret.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (service, account);
        None
    }
}

fn parse_cursor_auth_json(raw: &str) -> CursorCreds {
    let Ok(v) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
        return CursorCreds::default();
    };
    let pick = |keys: &[&str]| -> Option<String> {
        for key in keys {
            if let Some(tok) = v
                .get(*key)
                .and_then(|t| t.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(tok.to_string());
            }
        }
        None
    };
    CursorCreds {
        access_token: pick(&["accessToken", "access_token", "token", "sessionToken"]),
        refresh_token: pick(&["refreshToken", "refresh_token"]),
    }
}

fn read_cursor_credentials() -> CursorCreds {
    let mut creds = CursorCreds::default();

    if let Ok(tok) = std::env::var("CURSOR_AUTH_TOKEN") {
        let trimmed = tok.trim();
        if !trimmed.is_empty() {
            creds.access_token = Some(trimmed.to_string());
        }
    }

    if let Some(home) = dirs::home_dir() {
        for candidate in [
            home.join(".config").join("cursor").join("auth.json"),
            home.join(".cursor").join("auth.json"),
        ] {
            if creds.access_token.is_some() && creds.refresh_token.is_some() {
                break;
            }
            if let Ok(raw) = std::fs::read_to_string(&candidate) {
                let parsed = parse_cursor_auth_json(&raw);
                if creds.access_token.is_none() {
                    creds.access_token = parsed.access_token;
                }
                if creds.refresh_token.is_none() {
                    creds.refresh_token = parsed.refresh_token;
                }
            }
        }
    }

    // Newer cursor-agent builds store OAuth tokens in macOS Keychain rather than auth.json.
    if creds.access_token.is_none() {
        creds.access_token =
            read_macos_keychain_secret(CURSOR_KEYCHAIN_ACCESS_SERVICE, CURSOR_KEYCHAIN_ACCOUNT);
    }
    if creds.refresh_token.is_none() {
        creds.refresh_token =
            read_macos_keychain_secret(CURSOR_KEYCHAIN_REFRESH_SERVICE, CURSOR_KEYCHAIN_ACCOUNT);
    }

    creds
}

/// Refreshes a Cursor OAuth access token in memory using `refresh_token`.
/// Never logs or persists either token.
async fn refresh_cursor_access_token(
    client: &reqwest::Client,
    refresh_token: &str,
) -> Option<String> {
    let resp = client
        .post(CURSOR_OAUTH_REFRESH_URL)
        .header("Accept", "application/json")
        .json(&serde_json::json!({
            "grant_type": "refresh_token",
            "refresh_token": refresh_token
        }))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        debug!(
            "Cursor OAuth token refresh failed with HTTP {}",
            resp.status().as_u16()
        );
        return None;
    }
    let body = resp.json::<Value>().await.ok()?;
    for key in ["access_token", "accessToken"] {
        if let Some(tok) = body
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(tok.to_string());
        }
    }
    None
}

pub fn parse_cursor_usage_response(data: &Value) -> ProviderUsageSnapshot {
    let mut snap = base_provider("cursor_cli", "Cursor", "ok");
    snap.plan_type = data
        .get("membershipType")
        .or_else(|| data.get("plan"))
        .and_then(|p| p.as_str())
        .map(format_plan_label);

    let resets_at = parse_reset_timestamp(
        data.get("billingCycleEnd")
            .or_else(|| data.pointer("/billingCycle/end")),
    );

    if let Some(plan) = data.pointer("/individualUsage/plan") {
        let pct = plan
            .get("totalPercentUsed")
            .and_then(|v| v.as_f64())
            .or_else(|| {
                let used = plan.get("used").and_then(|v| v.as_f64())?;
                let limit = plan.get("limit").and_then(|v| v.as_f64())?;
                if limit > 0.0 {
                    Some((used / limit) * 100.0)
                } else {
                    None
                }
            });
        if let Some(used_percent) = pct {
            let detail = match (
                plan.get("used").and_then(|v| v.as_f64()),
                plan.get("limit").and_then(|v| v.as_f64()),
            ) {
                (Some(u), Some(l)) if l > 0.0 => {
                    Some(format!("${:.2} / ${:.2}", u / 100.0, l / 100.0))
                }
                _ => None,
            };
            snap.monthly = Some(UsageWindow {
                label: "Monthly Plan".into(),
                used_percent: clamp_percent(used_percent),
                resets_at,
                window_minutes: None,
                detail,
            });
        }
    }

    if snap.monthly.as_ref().is_some_and(|w| w.used_percent >= 100.0) {
        snap.status = "rate_limited".into();
    }

    snap
}

async fn request_cursor_usage(
    client: &reqwest::Client,
    token: &str,
) -> Result<reqwest::Response, reqwest::Error> {
    client
        .get(CURSOR_USAGE_SUMMARY_URL)
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/json")
        .send()
        .await
}

async fn fetch_cursor_usage(
    client: &reqwest::Client,
    local: Option<&LocalRuntimeStats>,
) -> ProviderUsageSnapshot {
    let creds = read_cursor_credentials();
    let mut token = creds.access_token;

    if token.is_none() {
        if let Some(ref rt) = creds.refresh_token {
            token = refresh_cursor_access_token(client, rt).await;
        }
    }

    let Some(active_token) = token else {
        let mut snap = if creds.refresh_token.is_some() {
            let mut s = base_provider("cursor_cli", "Cursor", "auth_expired");
            s.error = Some("Cursor sign-in expired — run `cursor-agent login`".into());
            s
        } else {
            base_provider("cursor_cli", "Cursor", "not_configured")
        };
        apply_local_stats(&mut snap, local);
        return snap;
    };

    let mut resp = request_cursor_usage(client, &active_token).await;

    // On 401, attempt a single in-memory refresh via cursor-refresh-token and retry.
    if let Ok(ref r) = resp {
        if r.status().as_u16() == 401 {
            if let Some(ref rt) = creds.refresh_token {
                if let Some(fresh_token) = refresh_cursor_access_token(client, rt).await {
                    resp = request_cursor_usage(client, &fresh_token).await;
                }
            }
        }
    }

    let mut snap = match resp {
        Ok(r) if r.status().is_success() => match r.json::<Value>().await {
            Ok(json) => parse_cursor_usage_response(&json),
            Err(e) => {
                let mut s = base_provider("cursor_cli", "Cursor", "error");
                s.error = Some(format!("Invalid Cursor usage payload: {e}"));
                s
            }
        },
        Ok(r) if r.status().as_u16() == 401 || r.status().as_u16() == 403 => {
            let mut s = base_provider("cursor_cli", "Cursor", "auth_expired");
            s.error = Some("Cursor sign-in expired — run `cursor-agent login`".into());
            s
        }
        Ok(r) => {
            let mut s = base_provider("cursor_cli", "Cursor", "error");
            s.error = Some(format!("HTTP {}", r.status().as_u16()));
            s
        }
        Err(e) => {
            debug!("Cursor usage fetch failed: {e}");
            let mut s = base_provider("cursor_cli", "Cursor", "error");
            s.error = Some(format!("Network error: {e}"));
            s
        }
    };

    apply_local_stats(&mut snap, local);
    snap
}

// ---------------------------------------------------------------------------
// 4. Gemini CLI (`~/.gemini/oauth_creds.json` -> retrieveUserQuota)
// ---------------------------------------------------------------------------

struct GeminiCreds {
    access_token: String,
    project_id: Option<String>,
}

fn read_gemini_credentials() -> Option<GeminiCreds> {
    let home = dirs::home_dir()?;
    let gemini_dir = home.join(".gemini");
    let raw = std::fs::read_to_string(gemini_dir.join("oauth_creds.json")).ok()?;
    let v: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    let access_token = v
        .get("access_token")
        .and_then(|t| t.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();

    let project_id = std::env::var("GOOGLE_CLOUD_PROJECT")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::fs::read_to_string(gemini_dir.join("settings.json"))
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .and_then(|j| {
                    j.get("project")
                        .or_else(|| j.get("projectId"))
                        .and_then(|p| p.as_str())
                        .map(|s| s.trim().to_string())
                })
                .filter(|s| !s.is_empty())
        });

    Some(GeminiCreds {
        access_token,
        project_id,
    })
}

pub fn parse_gemini_quota_response(data: &Value) -> ProviderUsageSnapshot {
    let mut snap = base_provider("gemini_cli", "Gemini CLI", "ok");
    let raw_buckets = if let Some(arr) = data.as_array() {
        arr.as_slice()
    } else if let Some(arr) = data.get("buckets").and_then(|b| b.as_array()) {
        arr.as_slice()
    } else {
        &[]
    };

    let mut worst: Option<UsageWindow> = None;
    for b in raw_buckets {
        let Some(remaining) = b.get("remainingFraction").and_then(|v| v.as_f64()) else {
            continue;
        };
        let model_id = b
            .get("modelId")
            .and_then(|m| m.as_str())
            .unwrap_or("gemini")
            .to_string();
        let used_percent = clamp_percent((1.0 - remaining.clamp(0.0, 1.0)) * 100.0);
        let resets_at = parse_reset_timestamp(b.get("resetTime"));
        let win = UsageWindow {
            label: model_id,
            used_percent,
            resets_at: resets_at.clone(),
            window_minutes: None,
            detail: None,
        };
        if worst
            .as_ref()
            .is_none_or(|cur| win.used_percent > cur.used_percent)
        {
            worst = Some(UsageWindow {
                label: "Quota".into(),
                used_percent,
                resets_at,
                window_minutes: None,
                detail: Some(win.label.clone()),
            });
        }
        snap.buckets.push(win);
    }

    snap.session = worst;
    if snap.session.as_ref().is_some_and(|w| w.used_percent >= 100.0) {
        snap.status = "rate_limited".into();
    }
    snap
}

async fn fetch_gemini_usage(
    client: &reqwest::Client,
    local: Option<&LocalRuntimeStats>,
) -> ProviderUsageSnapshot {
    let Some(creds) = read_gemini_credentials() else {
        let mut snap = base_provider("gemini_cli", "Gemini CLI", "not_configured");
        apply_local_stats(&mut snap, local);
        return snap;
    };

    let body = match creds.project_id {
        Some(project) => serde_json::json!({ "project": project }),
        None => serde_json::json!({}),
    };

    let resp = client
        .post(GEMINI_QUOTA_URL)
        .header("Authorization", format!("Bearer {}", creds.access_token))
        .json(&body)
        .send()
        .await;

    let mut snap = match resp {
        Ok(r) if r.status().is_success() => match r.json::<Value>().await {
            Ok(json) => parse_gemini_quota_response(&json),
            Err(e) => {
                let mut s = base_provider("gemini_cli", "Gemini CLI", "error");
                s.error = Some(format!("Invalid Gemini quota payload: {e}"));
                s
            }
        },
        Ok(r) if r.status().as_u16() == 401 || r.status().as_u16() == 403 => {
            let mut s = base_provider("gemini_cli", "Gemini CLI", "auth_expired");
            s.error = Some("Gemini CLI OAuth expired — run `gemini` to re-authenticate".into());
            s
        }
        Ok(r) => {
            let mut s = base_provider("gemini_cli", "Gemini CLI", "error");
            s.error = Some(format!("HTTP {}", r.status().as_u16()));
            s
        }
        Err(e) => {
            debug!("Gemini usage fetch failed: {e}");
            let mut s = base_provider("gemini_cli", "Gemini CLI", "error");
            s.error = Some(format!("Network error: {e}"));
            s
        }
    };

    apply_local_stats(&mut snap, local);
    snap
}

// ---------------------------------------------------------------------------
// 5. CodeBuddy (local auth presence + Flock session token telemetry)
// ---------------------------------------------------------------------------

async fn fetch_codebuddy_usage(local: Option<&LocalRuntimeStats>) -> ProviderUsageSnapshot {
    let has_config = dirs::home_dir().is_some_and(|h| {
        h.join(".codebuddy").exists() || h.join(".config").join("codebuddy").exists()
    });
    let has_local_activity = local.is_some_and(|l| l.bot_count > 0 || l.total_tokens > 0);
    let status = if has_config || has_local_activity {
        "ok"
    } else {
        "not_configured"
    };
    let mut snap = base_provider("codebuddy", "CodeBuddy", status);
    if status == "ok" {
        snap.plan_type = Some("Local Telemetry".into());
    }
    apply_local_stats(&mut snap, local);
    snap
}

fn format_plan_label(raw: &str) -> String {
    let cleaned = raw.trim().replace('_', " ");
    if cleaned.is_empty() {
        return "Pro".into();
    }
    cleaned
        .split_whitespace()
        .map(|w| {
            let mut chars = w.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_claude_oauth_usage_windows_and_extra_usage() {
        let payload = json!({
            "five_hour": { "utilization": 42.34, "resets_at": "2026-12-29T14:00:00Z" },
            "seven_day": { "utilization": 68.0, "resets_at": "2027-01-04T00:00:00Z" },
            "extra_usage": { "is_enabled": true, "used_credits": 1250, "monthly_limit": 5000 }
        });
        let snap = parse_claude_usage_response(&payload, Some("Max 20x".into()));
        assert_eq!(snap.status, "ok");
        assert_eq!(snap.plan_type.as_deref(), Some("Max 20x"));
        assert_eq!(snap.session.as_ref().unwrap().used_percent, 42.3);
        assert_eq!(snap.weekly.as_ref().unwrap().used_percent, 68.0);
        assert_eq!(snap.monthly.as_ref().unwrap().used_percent, 25.0);
        assert_eq!(
            snap.monthly.as_ref().unwrap().detail.as_deref(),
            Some("$12.50 / $50.00")
        );
    }

    #[test]
    fn parses_codex_backend_usage_and_marks_rate_limited_at_100() {
        let payload = json!({
            "plan_type": "chatgpt_plus",
            "rate_limit": {
                "primary_window": { "used_percent": 100.0, "limit_window_seconds": 18000, "reset_at": 1798550400 },
                "secondary_window": { "used_percent": 31.5, "limit_window_seconds": 604800, "reset_at": 1799000000 }
            },
            "credits": { "has_credits": true, "unlimited": false, "balance": "14.20" }
        });
        let snap = parse_codex_usage_response(&payload);
        assert_eq!(snap.status, "rate_limited");
        assert_eq!(snap.plan_type.as_deref(), Some("Chatgpt Plus"));
        assert_eq!(snap.session.as_ref().unwrap().window_minutes, Some(300));
        assert_eq!(snap.weekly.as_ref().unwrap().used_percent, 31.5);
        assert_eq!(snap.buckets.len(), 1);
        assert_eq!(snap.buckets[0].detail.as_deref(), Some("Balance: 14.20"));
    }

    #[test]
    fn parses_cursor_and_gemini_quota_responses() {
        let cursor_json = json!({
            "membershipType": "pro_plus",
            "billingCycleEnd": "2027-01-15T00:00:00Z",
            "individualUsage": {
                "plan": { "used": 800, "limit": 2000, "totalPercentUsed": 40.0 }
            }
        });
        let c_snap = parse_cursor_usage_response(&cursor_json);
        assert_eq!(c_snap.status, "ok");
        assert_eq!(c_snap.plan_type.as_deref(), Some("Pro Plus"));
        assert_eq!(c_snap.monthly.as_ref().unwrap().used_percent, 40.0);

        let gemini_json = json!({
            "buckets": [
                { "modelId": "gemini-2.5-pro", "remainingFraction": 0.25, "resetTime": "2026-12-30T00:00:00Z" },
                { "modelId": "gemini-2.5-flash", "remainingFraction": 0.90, "resetTime": "2026-12-30T00:00:00Z" }
            ]
        });
        let g_snap = parse_gemini_quota_response(&gemini_json);
        assert_eq!(g_snap.status, "ok");
        assert_eq!(g_snap.buckets.len(), 2);
        assert_eq!(g_snap.session.as_ref().unwrap().used_percent, 75.0);
        assert_eq!(
            g_snap.session.as_ref().unwrap().detail.as_deref(),
            Some("gemini-2.5-pro")
        );
    }

    #[test]
    fn credential_parsers_handle_bom_and_never_leak_tokens() {
        let raw = "\u{feff}{\"claudeAiOauth\":{\"accessToken\":\"secret-tok-123\",\"rateLimitTier\":\"max_5x\"}}";
        let creds = parse_claude_credentials_json(raw).unwrap();
        assert_eq!(creds.access_token, "secret-tok-123");
        assert_eq!(creds.plan_type.as_deref(), Some("Max 5x"));

        let snap = parse_claude_usage_response(&json!({}), creds.plan_type);
        let serialized = serde_json::to_string(&snap).unwrap();
        assert!(!serialized.contains("secret-tok-123"));
    }

    #[test]
    fn parses_cursor_auth_json_with_refresh_token_and_never_leaks() {
        let raw = "\u{feff}{\"accessToken\":\"cur-access-xyz\",\"refreshToken\":\"cur-refresh-abc\"}";
        let creds = parse_cursor_auth_json(raw);
        assert_eq!(creds.access_token.as_deref(), Some("cur-access-xyz"));
        assert_eq!(creds.refresh_token.as_deref(), Some("cur-refresh-abc"));

        let snake = "{\"access_token\":\"  tok-a  \",\"refresh_token\":\"\"}";
        let parsed = parse_cursor_auth_json(snake);
        assert_eq!(parsed.access_token.as_deref(), Some("tok-a"));
        assert!(parsed.refresh_token.is_none());

        let snap = parse_cursor_usage_response(&json!({ "membershipType": "pro" }));
        let serialized = serde_json::to_string(&snap).unwrap();
        assert!(!serialized.contains("cur-access-xyz"));
        assert!(!serialized.contains("cur-refresh-abc"));
    }
}

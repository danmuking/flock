//! Pluggable Jobs / Todo & external Issue provider architecture.
//!
//! Built-in providers:
//! - `local` (`LocalTodoProvider`): SQLite-backed Todo list with full CRUD and Bot dispatch.
//! - `github` (`GitHubIssuesProvider`): Reads issues from `owner/repo` via the signed-in `gh` CLI.
//! - `webhook` (`WebhookJsonProvider`): Fetches a JSON list of jobs from an HTTP(S) endpoint.
//!
//! Additional providers (Linear, Jira, Google Sheets, etc.) can register by implementing
//! [`JobProvider`] and adding a descriptor to [`provider_catalog`].

use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::storage::Storage;

pub const LOCAL_SOURCE_ID: &str = "local";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Todo,
    InProgress,
    Done,
}

impl JobStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            JobStatus::Todo => "todo",
            JobStatus::InProgress => "in_progress",
            JobStatus::Done => "done",
        }
    }

    pub fn from_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "in_progress" | "doing" | "running" | "active" => JobStatus::InProgress,
            "done" | "closed" | "completed" | "resolved" => JobStatus::Done,
            _ => JobStatus::Todo,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum JobPriority {
    Low,
    Normal,
    High,
}

impl JobPriority {
    pub fn as_str(&self) -> &'static str {
        match self {
            JobPriority::Low => "low",
            JobPriority::Normal => "normal",
            JobPriority::High => "high",
        }
    }

    pub fn from_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "low" | "p3" | "p4" => JobPriority::Low,
            "high" | "urgent" | "critical" | "p0" | "p1" => JobPriority::High,
            _ => JobPriority::Normal,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobItem {
    pub id: String,
    pub source_id: String,
    pub source_kind: String,
    pub source_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_id: Option<String>,
    pub title: String,
    pub description: String,
    pub status: JobStatus,
    pub priority: JobPriority,
    pub labels: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_bot_id: Option<String>,
    pub writable: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobSourceConfig {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub enabled: bool,
    pub config: Value,
    pub built_in: bool,
    pub writable: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobProviderDescriptor {
    pub kind: String,
    pub name: String,
    pub description: String,
    pub available: bool,
    pub writable: bool,
    pub config_hint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobSourceError {
    pub source_id: String,
    pub source_name: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobsListResponse {
    pub jobs: Vec<JobItem>,
    pub sources: Vec<JobSourceConfig>,
    pub providers: Vec<JobProviderDescriptor>,
    pub errors: Vec<JobSourceError>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateJobRequest {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub priority: Option<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub source_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateJobRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub priority: Option<String>,
    #[serde(default)]
    pub labels: Option<Vec<String>>,
    #[serde(default)]
    pub linked_bot_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateJobSourceRequest {
    pub kind: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub config: Value,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateJobSourceRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub config: Option<Value>,
}

fn default_true() -> bool {
    true
}

/// Catalog of built-in and planned pluggable job/issue providers.
pub fn provider_catalog() -> Vec<JobProviderDescriptor> {
    vec![
        JobProviderDescriptor {
            kind: "local".into(),
            name: "Local Todo".into(),
            description: "Built-in SQLite task list with full CRUD and one-click Bot dispatch."
                .into(),
            available: true,
            writable: true,
            config_hint: "Built-in — no configuration required.".into(),
        },
        JobProviderDescriptor {
            kind: "github".into(),
            name: "GitHub Issues".into(),
            description: "Sync issues from a GitHub repository using the signed-in `gh` CLI."
                .into(),
            available: true,
            writable: false,
            config_hint: r#"{"repo": "owner/repo", "limit": 30}"#.into(),
        },
        JobProviderDescriptor {
            kind: "webhook".into(),
            name: "HTTP JSON Feed".into(),
            description:
                "Pull tasks from any custom HTTP(S) JSON endpoint (array or { items: [...] })."
                    .into(),
            available: true,
            writable: false,
            config_hint: r#"{"url": "https://example.com/jobs.json", "token_env": "MY_API_TOKEN"}"#
                .into(),
        },
        JobProviderDescriptor {
            kind: "linear".into(),
            name: "Linear".into(),
            description: "Connect Linear team issues (plugin slot ready).".into(),
            available: false,
            writable: false,
            config_hint: "Coming soon".into(),
        },
        JobProviderDescriptor {
            kind: "jira".into(),
            name: "Jira".into(),
            description: "Connect Jira project boards (plugin slot ready).".into(),
            available: false,
            writable: false,
            config_hint: "Coming soon".into(),
        },
        JobProviderDescriptor {
            kind: "google_sheets".into(),
            name: "Google Sheets".into(),
            description: "Connect a spreadsheet backlog (plugin slot ready).".into(),
            available: false,
            writable: false,
            config_hint: "Coming soon".into(),
        },
    ]
}

fn builtin_local_source() -> JobSourceConfig {
    let ts = "1970-01-01T00:00:00Z".to_string();
    JobSourceConfig {
        id: LOCAL_SOURCE_ID.into(),
        kind: "local".into(),
        name: "Local Todo".into(),
        enabled: true,
        config: serde_json::json!({}),
        built_in: true,
        writable: true,
        created_at: ts.clone(),
        updated_at: ts,
    }
}

/// Validates external provider source configuration without ever storing raw secrets.
pub fn validate_source_config(kind: &str, config: &Value) -> Result<(), String> {
    match kind {
        "local" => Ok(()),
        "github" => {
            let repo = config
                .get("repo")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("");
            if !repo.contains('/') || repo.split('/').count() != 2 || repo.contains(' ') {
                return Err(
                    "GitHub source requires config.repo in `owner/repo` format".into(),
                );
            }
            Ok(())
        }
        "webhook" => {
            let url = config
                .get("url")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("");
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                return Err(
                    "HTTP JSON Feed source requires config.url starting with http:// or https://"
                        .into(),
                );
            }
            Ok(())
        }
        other => Err(format!(
            "Unsupported job provider kind `{other}`. Supported: local, github, webhook"
        )),
    }
}

#[derive(Clone)]
pub struct JobService {
    storage: Arc<Storage>,
    client: reqwest::Client,
}

impl JobService {
    pub fn new(storage: Arc<Storage>) -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_default();
        Self { storage, client }
    }

    pub fn list_sources(&self) -> Result<Vec<JobSourceConfig>, String> {
        let mut sources = vec![builtin_local_source()];
        sources.extend(self.storage.list_job_sources()?);
        Ok(sources)
    }

    pub fn create_source(
        &self,
        req: CreateJobSourceRequest,
    ) -> Result<JobSourceConfig, String> {
        let kind = req.kind.trim().to_ascii_lowercase();
        if kind == "local" {
            return Err("Local Todo is built-in and cannot be added twice".into());
        }
        let name = req.name.trim();
        if name.is_empty() {
            return Err("Source name cannot be empty".into());
        }
        validate_source_config(&kind, &req.config)?;
        let now = Utc::now().to_rfc3339();
        let source = JobSourceConfig {
            id: format!("src-{}", Uuid::new_v4().simple()),
            kind,
            name: name.to_string(),
            enabled: req.enabled,
            config: if req.config.is_null() {
                serde_json::json!({})
            } else {
                req.config
            },
            built_in: false,
            writable: false,
            created_at: now.clone(),
            updated_at: now,
        };
        self.storage.insert_job_source(&source)?;
        Ok(source)
    }

    pub fn update_source(
        &self,
        id: &str,
        req: UpdateJobSourceRequest,
    ) -> Result<JobSourceConfig, String> {
        if id == LOCAL_SOURCE_ID {
            return Err("Built-in Local Todo source cannot be modified".into());
        }
        let existing = self
            .storage
            .get_job_source(id)?
            .ok_or_else(|| format!("Job source `{id}` not found"))?;
        let next_config = req.config.unwrap_or(existing.config);
        validate_source_config(&existing.kind, &next_config)?;
        let updated = JobSourceConfig {
            name: req
                .name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(existing.name),
            enabled: req.enabled.unwrap_or(existing.enabled),
            config: next_config,
            updated_at: Utc::now().to_rfc3339(),
            ..existing
        };
        self.storage.update_job_source(&updated)?;
        Ok(updated)
    }

    pub fn delete_source(&self, id: &str) -> Result<(), String> {
        if id == LOCAL_SOURCE_ID {
            return Err("Built-in Local Todo source cannot be deleted".into());
        }
        self.storage.delete_job_source(id)
    }

    pub async fn list_all(&self) -> Result<JobsListResponse, String> {
        let sources = self.list_sources()?;
        let mut jobs = self.storage.list_local_jobs()?;
        let mut errors = Vec::new();

        let mut join_set = tokio::task::JoinSet::new();
        for source in sources.iter().filter(|s| !s.built_in && s.enabled).cloned() {
            let client = self.client.clone();
            join_set.spawn(async move {
                let fetched = match source.kind.as_str() {
                    "github" => fetch_github_issues(&source).await,
                    "webhook" => fetch_webhook_jobs(&client, &source).await,
                    other => Err(format!("Unsupported provider kind: {other}")),
                };
                (source, fetched)
            });
        }
        while let Some(joined) = join_set.join_next().await {
            if let Ok((source, fetched)) = joined {
                match fetched {
                    Ok(items) => jobs.extend(items),
                    Err(msg) => errors.push(JobSourceError {
                        source_id: source.id,
                        source_name: source.name,
                        message: msg,
                    }),
                }
            }
        }

        jobs.sort_by(|a, b| {
            let rank = |s: &JobStatus| match s {
                JobStatus::InProgress => 0,
                JobStatus::Todo => 1,
                JobStatus::Done => 2,
            };
            rank(&a.status)
                .cmp(&rank(&b.status))
                .then_with(|| b.updated_at.cmp(&a.updated_at))
        });

        Ok(JobsListResponse {
            jobs,
            sources,
            providers: provider_catalog(),
            errors,
        })
    }

    pub fn create_local_job(&self, req: CreateJobRequest) -> Result<JobItem, String> {
        let title = req.title.trim();
        if title.is_empty() {
            return Err("Job title cannot be empty".into());
        }
        let source_id = req
            .source_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(LOCAL_SOURCE_ID);
        if source_id != LOCAL_SOURCE_ID {
            return Err(format!(
                "Source `{source_id}` is currently read-only; create jobs under `local`."
            ));
        }
        let now = Utc::now().to_rfc3339();
        let item = JobItem {
            id: format!("job-{}", &Uuid::new_v4().simple().to_string()[..12]),
            source_id: LOCAL_SOURCE_ID.into(),
            source_kind: "local".into(),
            source_name: "Local Todo".into(),
            external_id: None,
            title: title.to_string(),
            description: req.description.trim().to_string(),
            status: JobStatus::Todo,
            priority: req
                .priority
                .as_deref()
                .map(JobPriority::from_lossy)
                .unwrap_or(JobPriority::Normal),
            labels: req
                .labels
                .into_iter()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .collect(),
            url: None,
            linked_bot_id: None,
            writable: true,
            created_at: now.clone(),
            updated_at: now,
        };
        self.storage.insert_job(&item)?;
        Ok(item)
    }

    pub fn update_local_job(
        &self,
        id: &str,
        req: UpdateJobRequest,
    ) -> Result<JobItem, String> {
        let existing = self
            .storage
            .get_job(id)?
            .ok_or_else(|| format!("Job `{id}` not found"))?;
        let updated = JobItem {
            title: req
                .title
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(existing.title),
            description: req
                .description
                .map(|s| s.trim().to_string())
                .unwrap_or(existing.description),
            status: req
                .status
                .as_deref()
                .map(JobStatus::from_lossy)
                .unwrap_or(existing.status),
            priority: req
                .priority
                .as_deref()
                .map(JobPriority::from_lossy)
                .unwrap_or(existing.priority),
            labels: req.labels.unwrap_or(existing.labels),
            linked_bot_id: req.linked_bot_id.or(existing.linked_bot_id),
            updated_at: Utc::now().to_rfc3339(),
            ..existing
        };
        self.storage.update_job(&updated)?;
        Ok(updated)
    }

    pub fn get_local_job(&self, id: &str) -> Result<Option<JobItem>, String> {
        self.storage.get_job(id)
    }

    pub fn delete_local_job(&self, id: &str) -> Result<(), String> {
        self.storage.delete_job(id)
    }
}

async fn fetch_github_issues(source: &JobSourceConfig) -> Result<Vec<JobItem>, String> {
    let repo = source
        .config
        .get("repo")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing config.repo".to_string())?;
    let limit = source
        .config
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(30)
        .clamp(1, 100);

    let output = tokio::process::Command::new("gh")
        .args([
            "issue",
            "list",
            "--repo",
            repo,
            "--state",
            "all",
            "--limit",
            &limit.to_string(),
            "--json",
            "number,title,body,state,url,labels,createdAt,updatedAt",
        ])
        .output()
        .await
        .map_err(|e| format!("Failed to invoke `gh` CLI: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("gh issue list failed: {}", stderr.trim()));
    }

    let arr: Vec<Value> = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Invalid JSON from gh issue list: {e}"))?;

    Ok(arr
        .into_iter()
        .map(|item| {
            let number = item
                .get("number")
                .and_then(|v| v.as_u64())
                .map(|n| n.to_string())
                .unwrap_or_default();
            let state = item
                .get("state")
                .and_then(|v| v.as_str())
                .unwrap_or("OPEN");
            let labels: Vec<String> = item
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|ls| {
                    ls.iter()
                        .filter_map(|l| l.get("name").and_then(|n| n.as_str()).map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let now = Utc::now().to_rfc3339();
            JobItem {
                id: format!("{}:{}", source.id, number),
                source_id: source.id.clone(),
                source_kind: "github".into(),
                source_name: source.name.clone(),
                external_id: Some(format!("#{number}")),
                title: item
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Untitled issue")
                    .to_string(),
                description: item
                    .get("body")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                status: if state.eq_ignore_ascii_case("CLOSED") {
                    JobStatus::Done
                } else {
                    JobStatus::Todo
                },
                priority: JobPriority::Normal,
                labels,
                url: item.get("url").and_then(|v| v.as_str()).map(String::from),
                linked_bot_id: None,
                writable: false,
                created_at: item
                    .get("createdAt")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .unwrap_or_else(|| now.clone()),
                updated_at: item
                    .get("updatedAt")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .unwrap_or(now),
            }
        })
        .collect())
}

async fn fetch_webhook_jobs(
    client: &reqwest::Client,
    source: &JobSourceConfig,
) -> Result<Vec<JobItem>, String> {
    let url = source
        .config
        .get("url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing config.url".to_string())?;

    let mut req = client.get(url).header("Accept", "application/json");
    if let Some(env_name) = source
        .config
        .get("token_env")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Ok(tok) = std::env::var(env_name) {
            if !tok.trim().is_empty() {
                req = req.bearer_auth(tok.trim());
            }
        }
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Webhook fetch failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Webhook returned HTTP {}", resp.status().as_u16()));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from webhook: {e}"))?;
    let items = parse_webhook_items(&body, source);
    Ok(items)
}

pub fn parse_webhook_items(body: &Value, source: &JobSourceConfig) -> Vec<JobItem> {
    let arr = body
        .as_array()
        .or_else(|| body.get("items").and_then(|v| v.as_array()))
        .or_else(|| body.get("jobs").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default();
    let now = Utc::now().to_rfc3339();
    arr.into_iter()
        .enumerate()
        .filter_map(|(idx, item)| {
            let title = item.get("title").and_then(|v| v.as_str())?.trim();
            if title.is_empty() {
                return None;
            }
            let ext_id = item
                .get("id")
                .and_then(|v| {
                    v.as_str()
                        .map(String::from)
                        .or_else(|| v.as_u64().map(|n| n.to_string()))
                })
                .unwrap_or_else(|| idx.to_string());
            let labels = item
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|ls| {
                    ls.iter()
                        .filter_map(|l| l.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            Some(JobItem {
                id: format!("{}:{ext_id}", source.id),
                source_id: source.id.clone(),
                source_kind: "webhook".into(),
                source_name: source.name.clone(),
                external_id: Some(ext_id),
                title: title.to_string(),
                description: item
                    .get("description")
                    .or_else(|| item.get("body"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                status: item
                    .get("status")
                    .and_then(|v| v.as_str())
                    .map(JobStatus::from_lossy)
                    .unwrap_or(JobStatus::Todo),
                priority: item
                    .get("priority")
                    .and_then(|v| v.as_str())
                    .map(JobPriority::from_lossy)
                    .unwrap_or(JobPriority::Normal),
                labels,
                url: item.get("url").and_then(|v| v.as_str()).map(String::from),
                linked_bot_id: None,
                writable: false,
                created_at: item
                    .get("created_at")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .unwrap_or_else(|| now.clone()),
                updated_at: item
                    .get("updated_at")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .unwrap_or_else(|| now.clone()),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_job_crud_and_pluggable_source_validation() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let svc = JobService::new(store);

        let created = svc
            .create_local_job(CreateJobRequest {
                title: "Refactor auth middleware".into(),
                description: "Extract bearer check".into(),
                priority: Some("high".into()),
                labels: vec!["backend".into()],
                source_id: None,
            })
            .unwrap();
        assert_eq!(created.status, JobStatus::Todo);
        assert_eq!(created.priority, JobPriority::High);

        let updated = svc
            .update_local_job(
                &created.id,
                UpdateJobRequest {
                    title: None,
                    description: None,
                    status: Some("in_progress".into()),
                    priority: None,
                    labels: None,
                    linked_bot_id: Some("bot-abc".into()),
                },
            )
            .unwrap();
        assert_eq!(updated.status, JobStatus::InProgress);
        assert_eq!(updated.linked_bot_id.as_deref(), Some("bot-abc"));

        let list = svc.list_all().await.unwrap();
        assert_eq!(list.jobs.len(), 1);
        assert_eq!(list.sources.len(), 1);
        assert!(list.providers.len() >= 3);

        // Validate external pluggable sources
        assert!(validate_source_config("github", &serde_json::json!({ "repo": "bad" })).is_err());
        let gh = svc
            .create_source(CreateJobSourceRequest {
                kind: "github".into(),
                name: "Flock Issues".into(),
                enabled: false,
                config: serde_json::json!({ "repo": "danmuking/flock" }),
            })
            .unwrap();
        assert_eq!(gh.kind, "github");
        assert_eq!(svc.list_sources().unwrap().len(), 2);

        let wh_items = parse_webhook_items(
            &serde_json::json!({
                "items": [{ "id": "42", "title": "Ship release", "status": "done", "priority": "high" }]
            }),
            &gh,
        );
        assert_eq!(wh_items.len(), 1);
        assert_eq!(wh_items[0].status, JobStatus::Done);

        svc.delete_source(&gh.id).unwrap();
        svc.delete_local_job(&created.id).unwrap();
        assert!(svc.list_all().await.unwrap().jobs.is_empty());
    }
}

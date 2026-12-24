use std::collections::HashMap;
use std::path::Path;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// External MCP server configuration (stdio or streamable HTTP) synced to Bots.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    /// "stdio" | "http"
    pub transport: String,
    /// For stdio: executable command (e.g. "npx")
    pub command: Option<String>,
    /// For stdio: command arguments (e.g. ["-y", "@modelcontextprotocol/server-filesystem", "."])
    #[serde(default)]
    pub args: Vec<String>,
    /// For http: endpoint URL (e.g. "http://127.0.0.1:17420/mcp")
    pub url: Option<String>,
    /// Optional environment variables passed to stdio server
    #[serde(default)]
    pub env: HashMap<String, String>,
    pub enabled: bool,
    #[serde(default)]
    pub builtin: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateMcpServerRequest {
    pub name: String,
    pub transport: String,
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    pub url: Option<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

/// Reusable Skill definition invokable via `@skill:<name>` in any AI prompt.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillConfig {
    pub id: String,
    pub name: String,
    pub description: String,
    pub instructions: String,
    pub enabled: bool,
    /// "user" | "workspace" | "builtin"
    pub source: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateSkillRequest {
    pub name: String,
    pub description: String,
    pub instructions: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateSkillRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub instructions: Option<String>,
    pub enabled: Option<bool>,
}

/// Returns built-in Flock MCP server entry so users always see Flock's native MCP tools.
pub fn builtin_flock_mcp(port: u16) -> McpServerConfig {
    McpServerConfig {
        id: "builtin-flock-mcp".into(),
        name: "flock-core".into(),
        transport: "http".into(),
        command: None,
        args: vec![],
        url: Some(format!("http://127.0.0.1:{port}/mcp")),
        env: HashMap::new(),
        enabled: true,
        builtin: true,
        created_at: Utc::now(),
    }
}

/// Starter skills seeded into a fresh SQLite DB so `@skill` works out of the box.
pub fn default_starter_skills() -> Vec<SkillConfig> {
    let now = Utc::now();
    vec![
        SkillConfig {
            id: "skill-code-review".into(),
            name: "code-review".into(),
            description: "Audit current diff for bugs, security risks, and edge cases".into(),
            instructions: "Review the current branch changes carefully. Flag any logic bugs, race conditions, missing error handling, or security issues with exact file paths and line numbers, then propose minimal fixes.".into(),
            enabled: true,
            source: "builtin".into(),
            created_at: now,
        },
        SkillConfig {
            id: "skill-fix-tests".into(),
            name: "fix-tests".into(),
            description: "Run test suite, diagnose failures, and patch root causes".into(),
            instructions: "Run the project test suite and typechecker. For each failure, trace the root cause, apply a clean minimal fix without disabling tests, and re-run until all checks pass.".into(),
            enabled: true,
            source: "builtin".into(),
            created_at: now,
        },
        SkillConfig {
            id: "skill-ui-polish".into(),
            name: "ui-polish".into(),
            description: "Inspect live preview UI and refine spacing, contrast, and responsiveness".into(),
            instructions: "Inspect the live browser viewport, check visual hierarchy, spacing, alignment, light/dark contrast, and console errors. Apply crisp Tailwind refinements and re-verify in the live preview.".into(),
            enabled: true,
            source: "builtin".into(),
            created_at: now,
        },
    ]
}

/// Scans `.flock/skills/*/SKILL.md` and `.claude/skills/*/SKILL.md` inside a repository
/// to auto-discover project-local skills.
pub fn discover_workspace_skills(repo_path: &Path) -> Vec<SkillConfig> {
    let mut found = Vec::new();
    for rel_dir in [".flock/skills", ".claude/skills"] {
        let dir = repo_path.join(rel_dir);
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let skill_md = entry.path().join("SKILL.md");
            if !skill_md.is_file() {
                continue;
            }
            let Ok(raw) = std::fs::read_to_string(&skill_md) else {
                continue;
            };
            let folder_name = entry.file_name().to_string_lossy().to_string();
            let (name, description, body) = parse_skill_markdown(&folder_name, &raw);
            found.push(SkillConfig {
                id: format!("ws-{name}"),
                name,
                description,
                instructions: body,
                enabled: true,
                source: "workspace".into(),
                created_at: Utc::now(),
            });
        }
    }
    found
}

fn parse_skill_markdown(fallback_name: &str, raw: &str) -> (String, String, String) {
    let mut name = fallback_name.to_string();
    let mut description = String::new();
    let mut body = raw.trim().to_string();

    if let Some(rest) = raw.strip_prefix("---") {
        if let Some(end_idx) = rest.find("\n---") {
            let fm = &rest[..end_idx];
            body = rest[end_idx + 4..].trim().to_string();
            for line in fm.lines() {
                if let Some(v) = line.strip_prefix("name:") {
                    let trimmed = v.trim().trim_matches('"').trim_matches('\'');
                    if !trimmed.is_empty() {
                        name = trimmed.to_string();
                    }
                } else if let Some(v) = line.strip_prefix("description:") {
                    description = v.trim().trim_matches('"').trim_matches('\'').to_string();
                }
            }
        }
    }

    if description.is_empty() {
        description = body
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("Workspace skill")
            .trim_start_matches('#')
            .trim()
            .chars()
            .take(80)
            .collect();
    }

    (name, description, body)
}

/// Writes enabled MCP servers into `<workdir>/.flock/mcp.json` so CLI agents
/// (Claude Code, Codex, Gemini CLI, OpenCode) can load them automatically.
pub fn write_worktree_mcp_config(
    workdir: &Path,
    servers: &[McpServerConfig],
) -> Option<String> {
    let mut map = serde_json::Map::new();
    for srv in servers.iter().filter(|s| s.enabled) {
        if srv.transport == "http" {
            if let Some(url) = &srv.url {
                map.insert(
                    srv.name.clone(),
                    serde_json::json!({
                        "type": "http",
                        "url": url,
                    }),
                );
            }
        } else if let Some(cmd) = &srv.command {
            map.insert(
                srv.name.clone(),
                serde_json::json!({
                    "type": "stdio",
                    "command": cmd,
                    "args": srv.args,
                    "env": srv.env,
                }),
            );
        }
    }

    let flock_dir = workdir.join(".flock");
    let _ = std::fs::create_dir_all(&flock_dir);
    let target = flock_dir.join("mcp.json");
    let payload = serde_json::json!({ "mcpServers": map });
    if let Ok(pretty) = serde_json::to_string_pretty(&payload) {
        if std::fs::write(&target, pretty).is_ok() {
            return Some(target.to_string_lossy().to_string());
        }
    }
    None
}

/// Expands `@file:<path>`, `@skill:<name>`, `@bot:<name>`, `@diff`, and `@errors` tokens
/// in a user prompt into structured context blocks for the backing AI CLI.
pub fn expand_mentions(
    raw_text: &str,
    workdir: &Path,
    skills: &[SkillConfig],
    bots: &[(String, String, Option<String>)], // (name, summary, branch)
    diff_excerpt: Option<&str>,
    console_errors: &[String],
) -> String {
    let mut blocks: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for token in raw_text.split_whitespace() {
        let clean = token.trim_end_matches(|c: char| matches!(c, ',' | '.' | ';' | ')' | ']' | ':'));
        if !clean.starts_with('@') || clean.len() < 2 || !seen.insert(clean.to_string()) {
            continue;
        }

        if let Some(rel) = clean.strip_prefix("@file:") {
            if !rel.is_empty() && !rel.contains("..") {
                let path = workdir.join(rel);
                if let Ok(content) = std::fs::read_to_string(&path) {
                    let snippet: String = content.chars().take(4000).collect();
                    blocks.push(format!("[ATTACHED FILE `{rel}`]\n```\n{snippet}\n```"));
                }
            }
        } else if let Some(skill_name) = clean.strip_prefix("@skill:") {
            if let Some(sk) = skills
                .iter()
                .find(|s| s.enabled && s.name.eq_ignore_ascii_case(skill_name))
            {
                blocks.push(format!(
                    "[ACTIVE SKILL `{}` — {}]\n{}",
                    sk.name, sk.description, sk.instructions
                ));
            }
        } else if let Some(bot_name) = clean.strip_prefix("@bot:") {
            if let Some((name, summary, branch)) = bots
                .iter()
                .find(|(n, _, _)| n.eq_ignore_ascii_case(bot_name))
            {
                let br = branch
                    .as_deref()
                    .map(|b| format!(" (branch `{b}`)"))
                    .unwrap_or_default();
                blocks.push(format!(
                    "[REFERENCED BOT `{name}`{br}]\nLatest status: {summary}"
                ));
            }
        } else if clean == "@diff" {
            if let Some(diff) = diff_excerpt.filter(|d| !d.trim().is_empty()) {
                let snippet: String = diff.chars().take(4000).collect();
                blocks.push(format!("[CURRENT WORKTREE DIFF]\n```diff\n{snippet}\n```"));
            }
        } else if clean == "@errors" && !console_errors.is_empty() {
            blocks.push(format!(
                "[BROWSER CONSOLE ERRORS]\n{}",
                console_errors.join("\n")
            ));
        }
    }

    if blocks.is_empty() {
        raw_text.to_string()
    } else {
        format!("{raw_text}\n\n{}", blocks.join("\n\n"))
    }
}

pub fn make_mcp_server(req: CreateMcpServerRequest) -> McpServerConfig {
    McpServerConfig {
        id: Uuid::new_v4().to_string(),
        name: req.name.trim().to_string(),
        transport: if req.transport == "http" {
            "http".into()
        } else {
            "stdio".into()
        },
        command: req.command.filter(|s| !s.trim().is_empty()),
        args: req.args,
        url: req.url.filter(|s| !s.trim().is_empty()),
        env: req.env,
        enabled: true,
        builtin: false,
        created_at: Utc::now(),
    }
}

pub fn make_skill(req: CreateSkillRequest) -> SkillConfig {
    let slug = req
        .name
        .trim()
        .to_lowercase()
        .replace(' ', "-");
    SkillConfig {
        id: Uuid::new_v4().to_string(),
        name: slug,
        description: req.description.trim().to_string(),
        instructions: req.instructions.trim().to_string(),
        enabled: true,
        source: "user".into(),
        created_at: Utc::now(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_file_skill_bot_diff_and_error_mentions() {
        let dir = std::env::temp_dir().join(format!("flock-ext-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("app.ts"), "export const x = 42;\n").unwrap();

        let skills = default_starter_skills();
        let bots = vec![(
            "Bot-api".to_string(),
            "Implemented /api/checkout".to_string(),
            Some("flock/bot-api".to_string()),
        )];
        let errors = vec!["TypeError: Cannot read properties of null".to_string()];

        let expanded = expand_mentions(
            "Please check @file:app.ts using @skill:code-review against @bot:Bot-api with @diff and @errors",
            &dir,
            &skills,
            &bots,
            Some("+export const x = 42;"),
            &errors,
        );

        assert!(expanded.contains("[ATTACHED FILE `app.ts`]"));
        assert!(expanded.contains("export const x = 42;"));
        assert!(expanded.contains("[ACTIVE SKILL `code-review`"));
        assert!(expanded.contains("[REFERENCED BOT `Bot-api` (branch `flock/bot-api`)]"));
        assert!(expanded.contains("[CURRENT WORKTREE DIFF]"));
        assert!(expanded.contains("[BROWSER CONSOLE ERRORS]"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn discovers_workspace_skill_markdown() {
        let dir = std::env::temp_dir().join(format!("flock-ws-skill-{}", Uuid::new_v4()));
        let skill_dir = dir.join(".flock").join("skills").join("perf-audit");
        std::fs::create_dir_all(&skill_dir).unwrap();
        std::fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: perf-audit\ndescription: Profile hot paths\n---\nRun flamegraph and optimize.",
        )
        .unwrap();

        let found = discover_workspace_skills(&dir);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "perf-audit");
        assert_eq!(found[0].description, "Profile hot paths");
        assert!(found[0].instructions.contains("Run flamegraph"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}

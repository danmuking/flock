use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::{Deserialize, Serialize};

const MAX_FILE_BYTES: u64 = 1_024 * 1_024; // 1 MB safety cap for in-app text editor
const MAX_BINARY_PREVIEW_BYTES: u64 = 10 * 1_024 * 1_024; // 10 MB cap for image/PDF previews
const MAX_TREE_DEPTH: usize = 12;
const MAX_ENTRIES_PER_DIR: usize = 500;
const MAX_INDEX_FILES: usize = 20_000;
const FILE_TREE_CACHE_TTL: Duration = Duration::from_secs(3);

type TreeCacheEntry = (Instant, Vec<FileTreeNode>);

fn file_tree_cache() -> &'static Mutex<HashMap<PathBuf, TreeCacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, TreeCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn invalidate_tree_cache(workdir: &Path) {
    let key = std::fs::canonicalize(workdir).unwrap_or_else(|_| workdir.to_path_buf());
    if let Ok(mut guard) = file_tree_cache().lock() {
        guard.remove(&key);
    }
}

const IGNORED_DIRS: &[&str] = &[
    ".git",
    ".flock",
    "node_modules",
    "target",
    "dist",
    "dist-web",
    "out",
    "build",
    "release",
    ".next",
    ".nuxt",
    ".output",
    ".svelte-kit",
    ".astro",
    ".turbo",
    ".cache",
    ".parcel-cache",
    ".pnpm-store",
    ".gradle",
    ".dart_tool",
    "Pods",
    "DerivedData",
    "vendor",
    "coverage",
    ".venv",
    "__pycache__",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileTreeNode {
    pub name: String,
    pub path: String, // relative POSIX-style path from workdir
    pub is_dir: bool,
    /// Optional git status badge ("M" | "A" | "D") when modified in this Bot's workspace.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_status: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub children: Vec<FileTreeNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileContentResponse {
    pub path: String,
    pub content: String,
    pub size_bytes: usize,
    /// "text" | "image" | "pdf"
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    /// "utf8" | "base64"
    pub encoding: String,
}

/// Safely resolves a relative path inside `workdir`, rejecting any `..` traversal,
/// absolute paths, or symlink escapes outside `workdir`.
pub fn resolve_safe_path(workdir: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let trimmed = rel_path.trim().trim_start_matches('/');
    if trimmed.is_empty() {
        return Err("Empty file path".into());
    }

    let rel = Path::new(trimmed);
    for comp in rel.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("Path traversal outside Bot workspace is forbidden".into());
            }
            _ => {}
        }
    }

    let base_canon = std::fs::canonicalize(workdir)
        .map_err(|e| format!("Invalid workspace directory: {e}"))?;
    let candidate = base_canon.join(rel);

    if candidate.exists() {
        let canon = std::fs::canonicalize(&candidate)
            .map_err(|e| format!("Failed to resolve path: {e}"))?;
        if !canon.starts_with(&base_canon) {
            return Err("Resolved path escapes Bot workspace".into());
        }
        Ok(canon)
    } else {
        let mut ancestor = candidate.parent();
        while let Some(dir) = ancestor {
            if dir.exists() {
                let canon_dir = std::fs::canonicalize(dir)
                    .map_err(|e| format!("Failed to resolve parent directory: {e}"))?;
                if !canon_dir.starts_with(&base_canon) {
                    return Err("Target directory escapes Bot workspace".into());
                }
                break;
            }
            ancestor = dir.parent();
        }
        Ok(candidate)
    }
}

/// Collects a map of relative path -> Git status badge ("M" / "A" / "D") for the Bot's workdir.
fn collect_git_status_map(workdir: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if !workdir.join(".git").exists() {
        return map;
    }
    let Ok(out) = Command::new("git")
        .arg("-C")
        .arg(workdir)
        .args(["status", "--porcelain"])
        .output()
    else {
        return map;
    };

    if !out.status.success() {
        return map;
    }

    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = &line[0..2];
        let raw_path = line[3..].trim().trim_matches('"');
        let rel = raw_path.replace('\\', "/");
        let badge = if code.contains('?') || code.contains('A') {
            "A"
        } else if code.contains('D') {
            "D"
        } else {
            "M"
        };
        map.insert(rel, badge.to_string());
    }
    map
}

/// Builds a clean recursive file tree for a Bot's isolated workdir annotated with Git status badges.
/// Uses a short 3s in-memory cache and enforces `MAX_INDEX_FILES` so large workspaces stay responsive.
pub fn list_file_tree(workdir: &Path) -> Result<Vec<FileTreeNode>, String> {
    if !workdir.exists() {
        return Err(format!("Workspace does not exist: {}", workdir.display()));
    }
    let base_canon = std::fs::canonicalize(workdir)
        .map_err(|e| format!("Failed to inspect workspace: {e}"))?;

    if let Ok(guard) = file_tree_cache().lock() {
        if let Some((cached_at, nodes)) = guard.get(&base_canon) {
            if cached_at.elapsed() < FILE_TREE_CACHE_TTL {
                return Ok(nodes.clone());
            }
        }
    }

    let git_map = collect_git_status_map(&base_canon);
    let mut indexed_count = 0usize;
    let nodes = walk_dir(&base_canon, &base_canon, &git_map, 0, &mut indexed_count)?;

    if let Ok(mut guard) = file_tree_cache().lock() {
        if guard.len() >= 32 {
            guard.retain(|_, (ts, _)| ts.elapsed() < FILE_TREE_CACHE_TTL);
        }
        guard.insert(base_canon, (Instant::now(), nodes.clone()));
    }

    Ok(nodes)
}

fn walk_dir(
    root: &Path,
    dir: &Path,
    git_map: &HashMap<String, String>,
    depth: usize,
    indexed_count: &mut usize,
) -> Result<Vec<FileTreeNode>, String> {
    if depth >= MAX_TREE_DEPTH || *indexed_count >= MAX_INDEX_FILES {
        return Ok(vec![]);
    }

    let read = std::fs::read_dir(dir).map_err(|e| format!("Failed to read dir: {e}"))?;
    let mut nodes = Vec::new();

    for entry in read.flatten().take(MAX_ENTRIES_PER_DIR) {
        if *indexed_count >= MAX_INDEX_FILES {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" || name == ".DS_Store" {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // Skip symlink directories to avoid cycles or traversing outside the workspace
        if file_type.is_symlink() {
            continue;
        }
        let is_dir = file_type.is_dir();

        if is_dir && IGNORED_DIRS.contains(&name.as_str()) {
            continue;
        }

        let path = entry.path();
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");

        *indexed_count += 1;

        let children = if is_dir {
            walk_dir(root, &path, git_map, depth + 1, indexed_count).unwrap_or_default()
        } else {
            vec![]
        };

        let git_status = if is_dir {
            // Bubble up a subtle modified badge on folders that contain changed files
            if children.iter().any(|c| c.git_status.is_some()) {
                Some("M".to_string())
            } else {
                None
            }
        } else {
            git_map.get(&rel).cloned()
        };

        nodes.push(FileTreeNode {
            name,
            path: rel,
            is_dir,
            git_status,
            children,
        });
    }

    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(nodes)
}

fn detect_preview_mime(path: &Path) -> Option<(&'static str, &'static str)> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some(("image", "image/png")),
        "jpg" | "jpeg" => Some(("image", "image/jpeg")),
        "webp" => Some(("image", "image/webp")),
        "gif" => Some(("image", "image/gif")),
        "ico" => Some(("image", "image/x-icon")),
        "bmp" => Some(("image", "image/bmp")),
        "avif" => Some(("image", "image/avif")),
        "pdf" => Some(("pdf", "application/pdf")),
        _ => None,
    }
}

fn read_resolved_file(target: &Path, display_path: String) -> Result<FileContentResponse, String> {
    if !target.exists() {
        return Err(format!(
            "File not found: {display_path} (it may still be generating)"
        ));
    }
    if target.is_dir() {
        return Err(format!(
            "Path is a directory, not a file: {display_path}"
        ));
    }
    if !target.is_file() {
        return Err(format!("Not a readable file: {display_path}"));
    }

    let meta = std::fs::metadata(target).map_err(|e| format!("Metadata error: {e}"))?;

    if let Some((kind, mime)) = detect_preview_mime(target) {
        if meta.len() > MAX_BINARY_PREVIEW_BYTES {
            return Err(format!(
                "File is too large for preview ({} bytes > 10 MB limit)",
                meta.len()
            ));
        }
        let bytes = std::fs::read(target).map_err(|e| format!("Failed to read file: {e}"))?;
        let size_bytes = bytes.len();
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        return Ok(FileContentResponse {
            path: display_path,
            content: encoded,
            size_bytes,
            kind: kind.to_string(),
            mime_type: Some(mime.to_string()),
            encoding: "base64".to_string(),
        });
    }

    if meta.len() > MAX_FILE_BYTES {
        return Err(format!(
            "File is too large for inline editor ({} bytes > 1 MB limit)",
            meta.len()
        ));
    }

    let bytes = std::fs::read(target).map_err(|e| format!("Failed to read file: {e}"))?;
    if bytes.iter().take(512).any(|&b| b == 0) {
        return Err("Binary files cannot be opened in the text editor.".into());
    }

    let content = String::from_utf8(bytes)
        .map_err(|_| "File is not valid UTF-8 text.".to_string())?;
    let size_bytes = content.len();
    let svg_mime = target
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.eq_ignore_ascii_case("svg"))
        .map(|_| "image/svg+xml".to_string());

    Ok(FileContentResponse {
        path: display_path,
        content,
        size_bytes,
        kind: "text".to_string(),
        mime_type: svg_mime,
        encoding: "utf8".to_string(),
    })
}

pub fn read_workspace_file(workdir: &Path, rel_path: &str) -> Result<FileContentResponse, String> {
    let target = resolve_safe_path(workdir, rel_path)?;
    let clean_path = rel_path.trim_start_matches('/').to_string();
    read_resolved_file(&target, clean_path)
}

/// Read-only file preview helper (Rows 16, 26, 45):
/// 1. Expands `~/...` home paths safely (rejecting `..` traversal and symlink escapes outside HOME).
/// 2. Accepts absolute paths that live inside `workdir`, `repo_path`, or `$HOME/.flock`.
/// 3. For relative paths, tries `workdir` first and falls back read-only to `repo_path` (still via `resolve_safe_path`).
///
/// Write/delete operations remain strictly confined to `workdir`.
pub fn read_workspace_file_with_fallback(
    workdir: &Path,
    repo_path: Option<&Path>,
    raw_path: &str,
) -> Result<FileContentResponse, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Empty file path".into());
    }

    // 1. Safe `~/` home-relative read-only path (e.g. `~/.flock/hooks.json`)
    if let Some(rest) = trimmed.strip_prefix("~/") {
        let home_str = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .map_err(|_| "Unable to determine home directory for `~/` path".to_string())?;
        let home_dir = PathBuf::from(home_str);
        let target = resolve_safe_path(&home_dir, rest)?;
        return read_resolved_file(&target, trimmed.to_string());
    }

    // 2. Absolute path: allow only if canonical target is inside workdir, repo_path, or $HOME/.flock
    let as_path = Path::new(trimmed);
    if as_path.is_absolute() {
        for comp in as_path.components() {
            if matches!(comp, Component::ParentDir) {
                return Err("Path traversal (`..`) is forbidden".into());
            }
        }
        if !as_path.exists() {
            return Err(format!(
                "File not found: {trimmed} (it may still be generating)"
            ));
        }
        let canon = std::fs::canonicalize(as_path)
            .map_err(|e| format!("Failed to resolve path: {e}"))?;
        let mut allowed_roots = Vec::new();
        if let Ok(w) = std::fs::canonicalize(workdir) {
            allowed_roots.push(w);
        }
        if let Some(rp) = repo_path {
            if let Ok(r) = std::fs::canonicalize(rp) {
                allowed_roots.push(r);
            }
        }
        if let Ok(home_str) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            let flock_home = PathBuf::from(home_str).join(".flock");
            if let Ok(fh) = std::fs::canonicalize(&flock_home) {
                allowed_roots.push(fh);
            }
        }
        if let Some(root) = allowed_roots.iter().find(|root| canon.starts_with(root)) {
            let display = canon
                .strip_prefix(root)
                .ok()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| trimmed.to_string());
            return read_resolved_file(&canon, display);
        }
        return Err(format!(
            "Path is outside this Bot's workspace: {trimmed}"
        ));
    }

    // 3. Relative path: try workdir first, then read-only fallback to repo_path
    match read_workspace_file(workdir, trimmed) {
        Ok(res) => Ok(res),
        Err(primary_err) => {
            let mut effective_err = primary_err;
            if let Some(rp) = repo_path {
                if rp != workdir {
                    match read_workspace_file(rp, trimmed) {
                        Ok(res) => return Ok(res),
                        Err(repo_err) => {
                            if effective_err.starts_with("File not found:")
                                && !repo_err.starts_with("File not found:")
                            {
                                effective_err = repo_err;
                            }
                        }
                    }
                }
            }

            // 4. Bare filename fallback (e.g. clicking `disp-action-chat-open-questions.md` in chat
            // when the report lives inside `.flock/` or a nested workspace subdirectory).
            let is_bare_filename = !trimmed.contains('/')
                && !trimmed.contains('\\')
                && !trimmed.contains("..")
                && trimmed != ".";
            if is_bare_filename {
                let flock_rel = format!(".flock/{trimmed}");
                if let Ok(res) = read_workspace_file(workdir, &flock_rel) {
                    return Ok(res);
                }
                if let Some(rp) = repo_path {
                    if rp != workdir {
                        if let Ok(res) = read_workspace_file(rp, &flock_rel) {
                            return Ok(res);
                        }
                    }
                }
                if let Some(found_rel) = find_unique_file_by_name(workdir, trimmed) {
                    if let Ok(res) = read_workspace_file(workdir, &found_rel) {
                        return Ok(res);
                    }
                }
                if let Some(rp) = repo_path {
                    if rp != workdir {
                        if let Some(found_rel) = find_unique_file_by_name(rp, trimmed) {
                            if let Ok(res) = read_workspace_file(rp, &found_rel) {
                                return Ok(res);
                            }
                        }
                    }
                }
            }

            Err(effective_err)
        }
    }
}

/// Bounded recursive search for a file matching `target_name` inside `root` (respecting `IGNORED_DIRS`
/// and `MAX_TREE_DEPTH` / `MAX_INDEX_FILES`), returning the relative POSIX path if found.
fn find_unique_file_by_name(root: &Path, target_name: &str) -> Option<String> {
    let base = std::fs::canonicalize(root).ok()?;
    let mut visited = 0usize;
    let mut stack: Vec<(PathBuf, usize)> = vec![(base.clone(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        if depth >= MAX_TREE_DEPTH || visited >= MAX_INDEX_FILES {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten().take(MAX_ENTRIES_PER_DIR) {
            if visited >= MAX_INDEX_FILES {
                break;
            }
            visited += 1;
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            if ft.is_dir() {
                if !IGNORED_DIRS.contains(&name.as_str()) {
                    stack.push((path, depth + 1));
                }
            } else if name == target_name {
                return path
                    .strip_prefix(&base)
                    .ok()
                    .map(|p| p.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    None
}

pub fn write_workspace_file(workdir: &Path, rel_path: &str, content: &str) -> Result<usize, String> {
    let target = resolve_safe_path(workdir, rel_path)?;
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directory: {e}"))?;
    }
    std::fs::write(&target, content).map_err(|e| format!("Failed to save file: {e}"))?;
    invalidate_tree_cache(workdir);
    Ok(content.len())
}

pub fn delete_workspace_file(workdir: &Path, rel_path: &str) -> Result<(), String> {
    let target = resolve_safe_path(workdir, rel_path)?;
    if !target.exists() {
        return Err(format!("File does not exist: {rel_path}"));
    }
    if target.is_dir() {
        std::fs::remove_dir_all(&target).map_err(|e| format!("Failed to remove dir: {e}"))?;
    } else {
        std::fs::remove_file(&target).map_err(|e| format!("Failed to delete file: {e}"))?;
    }
    invalidate_tree_cache(workdir);
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileSearchHit {
    pub path: String,
    pub line: usize,
    pub text: String,
}

pub fn rename_workspace_file(
    workdir: &Path,
    from_path: &str,
    to_path: &str,
) -> Result<(), String> {
    let from = resolve_safe_path(workdir, from_path)?;
    let to = resolve_safe_path(workdir, to_path)?;
    if !from.exists() {
        return Err(format!("Source does not exist: {from_path}"));
    }
    if from == to {
        return Ok(());
    }
    if to.exists() {
        return Err(format!("Destination already exists: {to_path}"));
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create destination parent directory: {e}"))?;
    }
    std::fs::rename(&from, &to).map_err(|e| format!("Failed to rename: {e}"))?;
    invalidate_tree_cache(workdir);
    Ok(())
}

pub fn create_workspace_dir(workdir: &Path, rel_path: &str) -> Result<(), String> {
    let target = resolve_safe_path(workdir, rel_path)?;
    if target.exists() {
        if target.is_dir() {
            return Ok(());
        }
        return Err(format!("A file already exists at: {rel_path}"));
    }
    std::fs::create_dir_all(&target).map_err(|e| format!("Failed to create folder: {e}"))?;
    invalidate_tree_cache(workdir);
    Ok(())
}

const MAX_SEARCH_HITS: usize = 80;
const MAX_SEARCH_FILE_BYTES: u64 = 512 * 1024;
const MAX_SEARCH_LINE_CHARS: usize = 200;

/// Bounded case-insensitive substring search across text files in `workdir`.
pub fn search_workspace_files(
    workdir: &Path,
    query: &str,
    limit: Option<usize>,
) -> Result<Vec<FileSearchHit>, String> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(vec![]);
    }
    let cap = limit.unwrap_or(MAX_SEARCH_HITS).clamp(1, MAX_SEARCH_HITS);
    let base = std::fs::canonicalize(workdir)
        .map_err(|e| format!("Failed to inspect workspace: {e}"))?;

    let mut hits = Vec::new();
    let mut visited = 0usize;
    let mut stack = vec![(base.clone(), 0usize)];

    while let Some((dir, depth)) = stack.pop() {
        if depth >= MAX_TREE_DEPTH || visited >= MAX_INDEX_FILES || hits.len() >= cap {
            break;
        }
        let Ok(read) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in read.flatten().take(MAX_ENTRIES_PER_DIR) {
            if visited >= MAX_INDEX_FILES || hits.len() >= cap {
                break;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            if ft.is_dir() {
                if name != ".git" && !IGNORED_DIRS.contains(&name.as_str()) {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if name == ".DS_Store" {
                continue;
            }
            visited += 1;
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.len() > MAX_SEARCH_FILE_BYTES || detect_preview_mime(&path).is_some() {
                continue;
            }
            let Ok(bytes) = std::fs::read(&path) else {
                continue;
            };
            if bytes.iter().take(512).any(|&b| b == 0) {
                continue;
            }
            let Ok(text) = std::str::from_utf8(&bytes) else {
                continue;
            };
            let rel = path
                .strip_prefix(&base)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");

            for (idx, line) in text.lines().enumerate() {
                if line.to_lowercase().contains(&needle) {
                    let preview = if line.chars().count() > MAX_SEARCH_LINE_CHARS {
                        let s: String = line.chars().take(MAX_SEARCH_LINE_CHARS).collect();
                        format!("{s}…")
                    } else {
                        line.to_string()
                    };
                    hits.push(FileSearchHit {
                        path: rel.clone(),
                        line: idx + 1,
                        text: preview,
                    });
                    if hits.len() >= cap {
                        break;
                    }
                }
            }
        }
    }

    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_reads_writes_deletes_and_blocks_path_traversal() {
        let tmp = std::env::temp_dir().join(format!("flock-files-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(tmp.join("src")).unwrap();
        std::fs::create_dir_all(tmp.join("node_modules/pkg")).unwrap();
        std::fs::write(tmp.join("src/app.ts"), "export const x = 1;\n").unwrap();
        std::fs::write(tmp.join("node_modules/pkg/index.js"), "ignored").unwrap();

        let tree = list_file_tree(&tmp).unwrap();
        assert_eq!(tree.len(), 1);
        assert_eq!(tree[0].name, "src");
        assert_eq!(tree[0].children[0].path, "src/app.ts");

        let read = read_workspace_file(&tmp, "src/app.ts").unwrap();
        assert_eq!(read.content, "export const x = 1;\n");
        assert_eq!(read.kind, "text");
        assert_eq!(read.encoding, "utf8");

        // Binary image & PDF previews return base64 + mime_type
        std::fs::write(tmp.join("logo.png"), [0x89u8, 0x50, 0x4E, 0x47, 0x00, 0x01]).unwrap();
        let img = read_workspace_file(&tmp, "logo.png").unwrap();
        assert_eq!(img.kind, "image");
        assert_eq!(img.encoding, "base64");
        assert_eq!(img.mime_type.as_deref(), Some("image/png"));

        std::fs::write(tmp.join("spec.pdf"), b"%PDF-1.4\n\0test").unwrap();
        let pdf = read_workspace_file(&tmp, "spec.pdf").unwrap();
        assert_eq!(pdf.kind, "pdf");
        assert_eq!(pdf.encoding, "base64");
        assert_eq!(pdf.mime_type.as_deref(), Some("application/pdf"));

        // Unknown binary files are still rejected
        std::fs::write(tmp.join("app.bin"), [0x00u8, 0x01, 0x02]).unwrap();
        assert!(read_workspace_file(&tmp, "app.bin").is_err());

        write_workspace_file(&tmp, "src/new.ts", "export const y = 2;\n").unwrap();
        assert_eq!(
            read_workspace_file(&tmp, "src/new.ts").unwrap().content,
            "export const y = 2;\n"
        );

        delete_workspace_file(&tmp, "src/new.ts").unwrap();
        assert!(!tmp.join("src/new.ts").exists());

        create_workspace_dir(&tmp, "src/nested/sub").unwrap();
        assert!(tmp.join("src/nested/sub").is_dir());

        write_workspace_file(&tmp, "src/nested/hello.txt", "alpha line\nbeta Needle here\ngamma\n").unwrap();
        rename_workspace_file(&tmp, "src/nested/hello.txt", "src/nested/renamed.txt").unwrap();
        assert!(!tmp.join("src/nested/hello.txt").exists());
        assert!(tmp.join("src/nested/renamed.txt").exists());

        let hits = search_workspace_files(&tmp, "needle", Some(10)).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "src/nested/renamed.txt");
        assert_eq!(hits[0].line, 2);
        assert!(hits[0].text.contains("Needle"));

        assert!(resolve_safe_path(&tmp, "../etc/passwd").is_err());
        assert!(resolve_safe_path(&tmp, "src/../../outside.txt").is_err());
        assert!(rename_workspace_file(&tmp, "src/nested/renamed.txt", "../escape.txt").is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn read_fallback_supports_repo_path_and_blocks_escapes() {
        let base = std::env::temp_dir().join(format!("flock-fb-{}", uuid::Uuid::new_v4()));
        let workdir = base.join("worktree");
        let repo = base.join("repo");
        std::fs::create_dir_all(&workdir).unwrap();
        std::fs::create_dir_all(repo.join("specs")).unwrap();
        std::fs::write(repo.join("specs/design.md"), "# Spec\n").unwrap();

        // Missing in worktree, falls back read-only to repo_path (Row 26)
        let res =
            read_workspace_file_with_fallback(&workdir, Some(&repo), "specs/design.md").unwrap();
        assert_eq!(res.content, "# Spec\n");

        // Absolute path inside repo_path works; outside workspace is rejected (Row 16)
        let abs_ok = repo.join("specs/design.md");
        let res_abs = read_workspace_file_with_fallback(
            &workdir,
            Some(&repo),
            abs_ok.to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(res_abs.content, "# Spec\n");
        assert!(
            read_workspace_file_with_fallback(&workdir, Some(&repo), "/etc/hosts").is_err()
        );

        // Traversal via ~/ is rejected (Row 45)
        assert!(
            read_workspace_file_with_fallback(&workdir, Some(&repo), "~/../../etc/passwd")
                .is_err()
        );

        // Bare filename stored inside repo/.flock/ resolves cleanly (e.g. clicking `disp-action-chat-open-questions.md`)
        std::fs::create_dir_all(repo.join(".flock")).unwrap();
        std::fs::write(
            repo.join(".flock/disp-action-chat-open-questions.md"),
            "# Open Questions\n",
        )
        .unwrap();
        let res_flock = read_workspace_file_with_fallback(
            &workdir,
            Some(&repo),
            "disp-action-chat-open-questions.md",
        )
        .unwrap();
        assert_eq!(res_flock.path, ".flock/disp-action-chat-open-questions.md");
        assert_eq!(res_flock.content, "# Open Questions\n");

        // Bare filename stored in a nested subdir resolves cleanly
        let res_nested =
            read_workspace_file_with_fallback(&workdir, Some(&repo), "design.md").unwrap();
        assert_eq!(res_nested.path, "specs/design.md");
        assert_eq!(res_nested.content, "# Spec\n");

        // Missing relative and absolute files report a clear not-found error
        let missing_rel = read_workspace_file_with_fallback(
            &workdir,
            Some(&repo),
            ".flock/does-not-exist.html",
        )
        .unwrap_err();
        assert!(missing_rel.contains("File not found:"));
        assert!(missing_rel.contains("still be generating"));

        let missing_abs = repo.join(".flock/missing-abs.html");
        let missing_abs_err = read_workspace_file_with_fallback(
            &workdir,
            Some(&repo),
            missing_abs.to_str().unwrap(),
        )
        .unwrap_err();
        assert!(missing_abs_err.contains("File not found:"));

        // Directory paths report clearly instead of generic unreadable error
        let dir_err =
            read_workspace_file_with_fallback(&workdir, Some(&repo), "specs").unwrap_err();
        assert!(dir_err.contains("directory"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn lists_directories_and_detects_git_repos() {
        let base = std::env::temp_dir().join(format!("flock-dirs-test-{}", uuid::Uuid::new_v4()));
        let git_proj = base.join("alpha-repo");
        let plain_dir = base.join("beta-docs");
        let hidden_dir = base.join(".hidden");
        std::fs::create_dir_all(git_proj.join(".git")).unwrap();
        std::fs::create_dir_all(&plain_dir).unwrap();
        std::fs::create_dir_all(&hidden_dir).unwrap();
        std::fs::write(base.join("README.md"), "ignore file").unwrap();

        let res = list_directories(base.to_str()).unwrap();
        assert_eq!(res.current_path, std::fs::canonicalize(&base).unwrap().to_string_lossy());
        assert!(res.parent_path.is_some());
        assert_eq!(res.entries.len(), 2);
        assert_eq!(res.entries[0].name, "alpha-repo");
        assert!(res.entries[0].is_git);
        assert_eq!(res.entries[1].name, "beta-docs");
        assert!(!res.entries[1].is_git);

        let _ = std::fs::remove_dir_all(&base);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirectoryEntry {
    pub name: String,
    pub path: String,
    pub is_git: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirectoryListResponse {
    pub current_path: String,
    pub parent_path: Option<String>,
    pub entries: Vec<DirectoryEntry>,
}

/// Lists immediate child directories of `raw_path` (defaulting to home dir / cwd) so the UI can
/// browse folders on either the Hub or a connected remote DeviceNode.
pub fn list_directories(raw_path: Option<&str>) -> Result<DirectoryListResponse, String> {
    let candidate = raw_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            if let Some(rest) = s.strip_prefix("~/") {
                dirs::home_dir()
                    .map(|h| h.join(rest))
                    .unwrap_or_else(|| PathBuf::from(s))
            } else if s == "~" {
                dirs::home_dir().unwrap_or_else(|| PathBuf::from(s))
            } else {
                PathBuf::from(s)
            }
        })
        .or_else(dirs::home_dir)
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("/"));

    let resolved = std::fs::canonicalize(&candidate)
        .map_err(|e| format!("Cannot open directory `{}`: {e}", candidate.display()))?;
    if !resolved.is_dir() {
        return Err(format!("Not a directory: `{}`", resolved.display()));
    }

    let mut entries = Vec::new();
    let rd = std::fs::read_dir(&resolved)
        .map_err(|e| format!("Failed to read directory `{}`: {e}", resolved.display()))?;
    for item in rd.flatten() {
        let path = item.path();
        let Ok(meta) = item.metadata() else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let is_git = path.join(".git").exists();
        entries.push(DirectoryEntry {
            name,
            path: path.to_string_lossy().to_string(),
            is_git,
        });
    }
    entries.sort_by_key(|a| a.name.to_lowercase());
    entries.truncate(MAX_ENTRIES_PER_DIR);

    let parent_path = resolved
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|p| p != &resolved.to_string_lossy());

    Ok(DirectoryListResponse {
        current_path: resolved.to_string_lossy().to_string(),
        parent_path,
        entries,
    })
}


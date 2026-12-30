use crate::protocol::{BotTimelineStep, StepReplyTo};

/// Maximum Unicode scalar characters kept in a quoted message excerpt.
pub const REPLY_EXCERPT_MAX_CHARS: usize = 500;
/// Maximum Unicode scalar characters kept in a quoted message author label.
pub const REPLY_AUTHOR_MAX_CHARS: usize = 80;

/// Truncates `raw` safely at a Unicode scalar boundary, appending `…` when truncated.
pub fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if max_chars == 0 {
        return String::new();
    }
    let count = trimmed.chars().count();
    if count <= max_chars {
        return trimmed.to_string();
    }
    let keep = max_chars.saturating_sub(1);
    let mut out: String = trimmed.chars().take(keep).collect();
    out.push('…');
    out
}

/// Maps a timeline step `kind` to a concise human-readable author label,
/// capped at [`REPLY_AUTHOR_MAX_CHARS`].
pub fn normalize_author_label(kind: &str, bot_name: &str) -> String {
    let label = match kind {
        "user" => "You",
        "bot" => {
            if bot_name.trim().is_empty() {
                "Assistant"
            } else {
                bot_name.trim()
            }
        }
        "annotation" => "Visual / Diff Feedback",
        "handoff" => "Task Handoff",
        "error" => "Error",
        "guard" => "Guard",
        "approval" => "Approval",
        _ => "System",
    };
    truncate_chars(label, REPLY_AUTHOR_MAX_CHARS)
}

/// Strips a leading Flock or Orca reply-quote preamble so quoting a message that
/// itself quoted an earlier message keeps only the message's own words.
fn strip_leading_nested_quote(text: &str) -> &str {
    let normalized = text.trim_start();
    let is_flock_head = normalized.starts_with("[Replying to previous message from ");
    let is_orca_head = normalized.starts_with("> Replying to ");
    if !is_flock_head && !is_orca_head {
        return text;
    }
    let mut offset = 0usize;
    let mut passed_header = false;
    for chunk in normalized.split_inclusive('\n') {
        let line = chunk.trim_end_matches(['\r', '\n']);
        if !passed_header {
            passed_header = true;
            offset += chunk.len();
            continue;
        }
        if line.trim_start().starts_with('>') {
            offset += chunk.len();
            continue;
        }
        if line.trim().is_empty() {
            offset += chunk.len();
            break;
        }
        break;
    }
    if passed_header && offset > 0 && offset <= normalized.len() {
        &normalized[offset..]
    } else {
        text
    }
}

/// Cleans a message body for quotation (Orca `nativeChatReplyOwnWords`-aligned):
/// removes nested reply preambles, code-fence delimiters (preserving code indentation),
/// and leading Markdown headings/blockquotes/list bullets outside code blocks.
pub fn clean_reply_excerpt(raw: &str) -> String {
    let own = strip_leading_nested_quote(raw);
    let mut in_fence = false;
    let mut fence_char = '\0';
    let mut fence_len = 0usize;
    let mut lines: Vec<String> = Vec::new();

    for line in own.replace("\r\n", "\n").lines() {
        let trimmed_start = line.trim_start();
        if let Some(first) = trimmed_start.chars().next() {
            if first == '`' || first == '~' {
                let run_len = trimmed_start.chars().take_while(|&c| c == first).count();
                if run_len >= 3 {
                    if !in_fence {
                        in_fence = true;
                        fence_char = first;
                        fence_len = run_len;
                        continue;
                    } else if first == fence_char
                        && run_len >= fence_len
                        && trimmed_start[run_len..].trim().is_empty()
                    {
                        in_fence = false;
                        continue;
                    }
                }
            }
        }

        if in_fence {
            lines.push(line.to_string());
        } else {
            let cleaned = strip_leading_markdown_marker(line);
            if !lines.is_empty() {
                lines.push(cleaned.to_string());
            } else if !cleaned.trim().is_empty() {
                lines.push(cleaned.trim_start().to_string());
            }
        }
    }

    lines.join("\n").trim_end().to_string()
}

fn strip_leading_markdown_marker(line: &str) -> &str {
    // Allow up to 3 leading spaces per CommonMark
    let leading_spaces = line.bytes().take_while(|&b| b == b' ').count().min(3);
    let rest = &line[leading_spaces..];
    // Heading: #{1,6} followed by space
    let hash_count = rest.bytes().take_while(|&b| b == b'#').count();
    if (1..=6).contains(&hash_count) {
        if let Some(after) = rest.get(hash_count..).and_then(|s| s.strip_prefix(' ')) {
            return after.trim_start();
        }
    }
    // Blockquote: > or > 
    if let Some(after) = rest.strip_prefix('>') {
        return after.strip_prefix(' ').unwrap_or(after);
    }
    // Unordered list bullet: -, *, + followed by space
    if let Some(after) = rest
        .strip_prefix("- ")
        .or_else(|| rest.strip_prefix("* "))
        .or_else(|| rest.strip_prefix("+ "))
    {
        return after;
    }
    line
}

/// Builds a server-authoritative [`StepReplyTo`] snapshot from a target historical step.
pub fn build_reply_to(target: &BotTimelineStep, bot_name: &str) -> StepReplyTo {
    let owned_source: String = if !target.text.trim().is_empty() {
        clean_reply_excerpt(&target.text)
    } else if !target.attachments.is_empty() {
        let names: Vec<&str> = target
            .attachments
            .iter()
            .map(|a| a.filename.trim())
            .filter(|n| !n.is_empty())
            .collect();
        if names.is_empty() {
            "[Attachment]".to_string()
        } else {
            format!("[Attachment: {}]", names.join(", "))
        }
    } else {
        String::new()
    };
    StepReplyTo {
        step_id: target.id.clone(),
        author_label: normalize_author_label(&target.kind, bot_name),
        excerpt: truncate_chars(&owned_source, REPLY_EXCERPT_MAX_CHARS),
        timestamp: Some(target.timestamp),
    }
}

/// Formats a quoted historical message into a compact Markdown blockquote preamble
/// injected into the Agent prompt for that turn.
pub fn format_reply_context_prompt(reply: &StepReplyTo) -> String {
    let quoted_lines = if reply.excerpt.trim().is_empty() {
        "> (empty message)".to_string()
    } else {
        reply
            .excerpt
            .lines()
            .map(|line| {
                if line.trim().is_empty() {
                    ">".to_string()
                } else {
                    format!("> {line}")
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    format!(
        "[Replying to previous message from {} ({})]:\n{}",
        reply.author_label, reply.step_id, quoted_lines
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    #[test]
    fn truncate_chars_respects_unicode_boundary_and_ellipsis() {
        let exact = "你好".repeat(250); // 500 Unicode chars
        assert_eq!(exact.chars().count(), REPLY_EXCERPT_MAX_CHARS);
        let out_exact = truncate_chars(&exact, REPLY_EXCERPT_MAX_CHARS);
        assert_eq!(out_exact, exact);
        assert!(!out_exact.ends_with('…'));

        let over = format!("{exact}超"); // 501 Unicode chars
        let out_over = truncate_chars(&over, REPLY_EXCERPT_MAX_CHARS);
        assert_eq!(out_over.chars().count(), REPLY_EXCERPT_MAX_CHARS);
        assert!(out_over.ends_with('…'));
    }

    #[test]
    fn author_label_is_capped_and_mapped() {
        assert_eq!(normalize_author_label("user", "Alpha"), "You");
        assert_eq!(normalize_author_label("bot", "Alpha"), "Alpha");
        assert_eq!(normalize_author_label("bot", "   "), "Assistant");
        assert_eq!(normalize_author_label("error", "Alpha"), "Error");

        let long_name = "B".repeat(120);
        let capped = normalize_author_label("bot", &long_name);
        assert_eq!(capped.chars().count(), REPLY_AUTHOR_MAX_CHARS);
        assert!(capped.ends_with('…'));
    }

    #[test]
    fn build_reply_to_uses_authoritative_step_and_formats_prompt() {
        let step = BotTimelineStep {
            id: "step-42".into(),
            kind: "bot".into(),
            text: "First line\nSecond line".into(),
            attachments: vec![],
            reply_to: None,
            timestamp: Utc::now(),
        };
        let reply = build_reply_to(&step, "Reviewer");
        assert_eq!(reply.step_id, "step-42");
        assert_eq!(reply.author_label, "Reviewer");
        assert_eq!(reply.excerpt, "First line\nSecond line");
        assert!(reply.timestamp.is_some());

        let prompt = format_reply_context_prompt(&reply);
        assert!(prompt.contains("[Replying to previous message from Reviewer (step-42)]:"));
        assert!(prompt.contains("> First line\n> Second line"));
    }

    #[test]
    fn clean_reply_excerpt_strips_nested_quote_fences_and_markers() {
        let nested = "[Replying to previous message from You (step-1)]:\n> old question\n\n# Summary\n- item one\n```ts\n  const x = 1;\n```\n> quoted note";
        assert_eq!(
            clean_reply_excerpt(nested),
            "Summary\nitem one\n  const x = 1;\nquoted note"
        );

        let orca_nested = "> Replying to the earlier message from Coder:\n> old\n\nLooks good now";
        assert_eq!(clean_reply_excerpt(orca_nested), "Looks good now");
    }

    #[test]
    fn build_reply_to_formats_pure_attachment_filenames() {
        let step = BotTimelineStep {
            id: "step-att".into(),
            kind: "user".into(),
            text: "   ".into(),
            attachments: vec![
                crate::protocol::StepAttachment {
                    id: "a1".into(),
                    filename: "report.pdf".into(),
                    mime_type: "application/pdf".into(),
                    path: "/tmp/report.pdf".into(),
                    data_url: None,
                },
                crate::protocol::StepAttachment {
                    id: "a2".into(),
                    filename: "shot.png".into(),
                    mime_type: "image/png".into(),
                    path: "/tmp/shot.png".into(),
                    data_url: None,
                },
            ],
            reply_to: None,
            timestamp: Utc::now(),
        };
        let reply = build_reply_to(&step, "Coder");
        assert_eq!(reply.excerpt, "[Attachment: report.pdf, shot.png]");
    }
}

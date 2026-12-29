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

/// Builds a server-authoritative [`StepReplyTo`] snapshot from a target historical step.
pub fn build_reply_to(target: &BotTimelineStep, bot_name: &str) -> StepReplyTo {
    let source_text = if !target.text.trim().is_empty() {
        target.text.as_str()
    } else if !target.attachments.is_empty() {
        "[Attachment]"
    } else {
        ""
    };
    StepReplyTo {
        step_id: target.id.clone(),
        author_label: normalize_author_label(&target.kind, bot_name),
        excerpt: truncate_chars(source_text, REPLY_EXCERPT_MAX_CHARS),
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
            .map(|line| format!("> {line}"))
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
}

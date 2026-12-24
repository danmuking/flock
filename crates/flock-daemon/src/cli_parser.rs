use crate::protocol::{AgentRuntime, BotStatus, PendingApproval};

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedCliSignal {
    pub status: BotStatus,
    pub summary: String,
    pub approval: Option<PendingApproval>,
    pub notable_step: bool,
    pub rate_limited: bool,
}

/// Parses raw (ANSI-stripped) PTY output chunks from Claude Code, Codex, Gemini CLI, OpenCode,
/// Aider, or Shell into clean Bot status transitions, summaries, rate-limit alerts, and approvals.
pub fn parse_cli_output(runtime: &AgentRuntime, clean_chunk: &str) -> Option<ParsedCliSignal> {
    let lines: Vec<&str> = clean_chunk
        .lines()
        .map(str::trim)
        .filter(|l| l.len() >= 3 && !is_noise_line(l))
        .collect();

    if lines.is_empty() {
        return None;
    }

    let is_agent_cli = matches!(
        runtime,
        AgentRuntime::Antigravity
            | AgentRuntime::CodeBuddy
            | AgentRuntime::CursorCli
            | AgentRuntime::ClaudeCode
            | AgentRuntime::Codex
            | AgentRuntime::GeminiCli
            | AgentRuntime::OpenCode
            | AgentRuntime::Aider
    );

    // 1. Highest priority: detect interactive permission / confirmation prompts
    for line in lines.iter().rev() {
        let lower = line.to_lowercase();
        let is_approval = lower.contains("do you want to proceed")
            || lower.contains("allow this")
            || lower.contains("approve?")
            || lower.contains("run this command?")
            || lower.contains("[y/n]")
            || lower.contains("(y/n)")
            || (is_agent_cli && (lower.contains("yes / no") || lower.contains("allow once")));

        if is_approval {
            return Some(ParsedCliSignal {
                status: BotStatus::NeedsInput,
                summary: format!("Waiting for approval: {}", truncate(line, 56)),
                approval: Some(PendingApproval {
                    prompt: truncate(line, 140),
                    approve_input: "y".into(),
                    deny_input: "n".into(),
                }),
                notable_step: true,
                rate_limited: false,
            });
        }
    }

    // 2. Detect API rate limit / quota exhaustion warnings
    for line in lines.iter().rev() {
        let lower = line.to_lowercase();
        let is_rate_limited = lower.contains("rate limit")
            || lower.contains("rate_limit")
            || lower.contains("429")
            || lower.contains("too many requests")
            || lower.contains("quota exceeded")
            || lower.contains("overloaded_error");
        if is_rate_limited {
            return Some(ParsedCliSignal {
                status: BotStatus::NeedsInput,
                summary: format!("Rate limited: {}", truncate(line, 62)),
                approval: None,
                notable_step: true,
                rate_limited: true,
            });
        }
    }

    // 3. Classify status from the most recent meaningful line
    let latest = *lines.last()?;
    let lower = latest.to_lowercase();

    let (status, notable) = if lower.contains("error:")
        || lower.contains("panicked at")
        || lower.contains("failed:")
        || lower.contains("permission denied")
    {
        (BotStatus::Error, true)
    } else if lower.contains("localhost:")
        || lower.contains("screenshot")
        || lower.contains("playwright")
        || lower.contains("browser")
        || lower.contains("inspecting ui")
    {
        (BotStatus::InspectingUi, true)
    } else if lower.contains("all tests passed")
        || lower.contains("ready for review")
        || lower.contains("completed successfully")
    {
        (BotStatus::Done, true)
    } else if lower.contains("thinking")
        || lower.contains("analyzing")
        || lower.contains("planning")
        || lower.contains("reading ")
        || lower.contains("searching ")
    {
        (BotStatus::Thinking, false)
    } else {
        (
            BotStatus::Coding,
            lower.contains("editing ")
                || lower.contains("writing ")
                || lower.contains("creating "),
        )
    };

    Some(ParsedCliSignal {
        status,
        summary: truncate(latest, 76),
        approval: None,
        notable_step: notable,
        rate_limited: false,
    })
}

fn is_noise_line(line: &str) -> bool {
    // Filter out pure box-drawing borders, spinner-only frames, or prompt glyphs
    line.chars().all(|c| {
        matches!(
            c,
            '─' | '━' | '═' | '│' | '╭' | '╮' | '╰' | '╯' | '⠋' | '⠙' | '⠹' | '⠸' | '⠼' | '⠴' | '⠦' | '⠧' | '⠇' | '⠏' | '·' | '.' | '-' | '=' | ' ' | '>' | '$' | '%'
        )
    })
}

fn truncate(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_claude_code_approval_prompt() {
        let out = "──────────────\nDo you want to proceed with running `pnpm test`? (y/n)\n";
        let signal = parse_cli_output(&AgentRuntime::ClaudeCode, out).unwrap();
        assert_eq!(signal.status, BotStatus::NeedsInput);
        assert!(signal.approval.is_some());
        assert!(signal.notable_step);
        assert!(!signal.rate_limited);
    }

    #[test]
    fn detects_codex_browser_inspection() {
        let out = "⠋\nOpening http://localhost:5173 to capture screenshot\n";
        let signal = parse_cli_output(&AgentRuntime::Codex, out).unwrap();
        assert_eq!(signal.status, BotStatus::InspectingUi);
        assert!(signal.approval.is_none());
    }

    #[test]
    fn detects_rate_limit_signal() {
        let out = "HTTP 429 Too Many Requests: API rate limit exceeded, retrying in 30s\n";
        let signal = parse_cli_output(&AgentRuntime::GeminiCli, out).unwrap();
        assert_eq!(signal.status, BotStatus::NeedsInput);
        assert!(signal.rate_limited);
        assert!(signal.notable_step);
    }

    #[test]
    fn ignores_pure_spinner_and_border_noise() {
        assert!(parse_cli_output(&AgentRuntime::ClaudeCode, "⠋\n─────────\n> ").is_none());
    }
}

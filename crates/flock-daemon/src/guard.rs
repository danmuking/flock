/// Command Guard prevents autonomous bots from executing catastrophic shell commands.
/// This runs before forwarding raw user/agent shell commands to PTYs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GuardDecision {
    Allow,
    Block { reason: String },
}

const BLOCKED_PATTERNS: &[(&str, &str)] = &[
    ("rm -rf /", "Refusing destructive root deletion (`rm -rf /`)."),
    ("rm -rf ~", "Refusing destructive home directory deletion (`rm -rf ~`)."),
    ("git push --force", "Refusing force push without explicit human confirmation."),
    ("git push -f", "Refusing force push without explicit human confirmation."),
    ("git reset --hard origin", "Refusing hard reset against remote branch."),
    ("mkfs.", "Refusing filesystem formatting command."),
    ("dd if=", "Refusing raw disk write (`dd`)."),
    (":(){ :|:& };:", "Refusing fork bomb."),
];

pub fn evaluate_command(input: &str) -> GuardDecision {
    let normalized = input.trim().to_lowercase();
    for (pattern, reason) in BLOCKED_PATTERNS {
        if normalized.contains(pattern) {
            return GuardDecision::Block {
                reason: (*reason).to_string(),
            };
        }
    }
    GuardDecision::Allow
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_normal_dev_commands() {
        assert_eq!(evaluate_command("pnpm test"), GuardDecision::Allow);
        assert_eq!(evaluate_command("cargo check --workspace"), GuardDecision::Allow);
    }

    #[test]
    fn blocks_destructive_commands() {
        assert!(matches!(
            evaluate_command("sudo rm -rf / --no-preserve-root"),
            GuardDecision::Block { .. }
        ));
        assert!(matches!(
            evaluate_command("git push --force origin main"),
            GuardDecision::Block { .. }
        ));
    }
}

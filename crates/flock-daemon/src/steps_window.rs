use crate::protocol::{BotState, BotTimelineStep, StepAttachment};

/// Maximum number of timeline steps sent inline on WS `Snapshot` / `BotUpdated` frames.
pub const DEFAULT_STEPS_WINDOW_LIMIT: usize = 80;

/// Maximum serialized byte size of an inline attachment `data_url` before it is stripped
/// from the bounded wire window (keeping `kind`, `text`, and attachment metadata intact so
/// historical user QA is never replaced by a placeholder — solves Row 42 by design).
const MAX_INLINE_ATTACHMENT_DATA_URL_BYTES: usize = 64 * 1024;

/// Response payload for `GET /api/bots/{id}/steps?before=<step_id>&limit=<n>`.
#[derive(Debug, Clone, serde::Serialize)]
pub struct StepsPageResponse {
    pub steps: Vec<BotTimelineStep>,
    pub total: usize,
    pub has_more: bool,
}

/// Strips oversized base64 `data_url` payloads from a step's attachments for wire transport
/// while strictly preserving `step.kind`, `step.text`, and attachment metadata (`id`, `filename`,
/// `mime_type`, `path`). Full attachment data can be fetched on demand via
/// `GET /api/bots/{id}/steps/{step_id}`.
pub fn hydrate_step_for_wire(step: &BotTimelineStep) -> BotTimelineStep {
    if step.attachments.is_empty() {
        return step.clone();
    }
    let attachments: Vec<StepAttachment> = step
        .attachments
        .iter()
        .map(|att| {
            let mut copy = att.clone();
            if copy
                .data_url
                .as_ref()
                .is_some_and(|u| u.len() > MAX_INLINE_ATTACHMENT_DATA_URL_BYTES)
            {
                copy.data_url = None;
            }
            copy
        })
        .collect();
    BotTimelineStep {
        id: step.id.clone(),
        kind: step.kind.clone(),
        text: step.text.clone(),
        attachments,
        reply_to: step.reply_to.clone(),
        timestamp: step.timestamp,
    }
}

/// Returns a wire-safe bounded copy of `BotState` containing the latest `limit` steps,
/// with `steps_total` and `steps_has_more` populated and oversized inline attachment
/// `data_url`s stripped (without ever cloning steps outside the window).
/// When `limit == 0`, returns a metadata-only copy with `steps: []` while preserving
/// `steps_total` and `steps_has_more`.
pub fn window_bot_state(bot: &BotState, limit: usize) -> BotState {
    let total = bot.steps.len().max(bot.steps_total);
    let (windowed_steps, steps_has_more) = if limit == 0 {
        (Vec::new(), total > 0 || bot.steps_has_more)
    } else {
        let start = bot.steps.len().saturating_sub(limit);
        let steps: Vec<BotTimelineStep> = bot.steps[start..]
            .iter()
            .map(hydrate_step_for_wire)
            .collect();
        let has_more = start > 0 || bot.steps_has_more || total > steps.len();
        (steps, has_more)
    };
    BotState {
        id: bot.id.clone(),
        node_id: bot.node_id.clone(),
        name: bot.name.clone(),
        goal: bot.goal.clone(),
        runtime: bot.runtime.clone(),
        model: bot.model.clone(),
        sandbox_mode: bot.sandbox_mode,
        coordinator_mode: bot.coordinator_mode,
        status: bot.status,
        summary: bot.summary.clone(),
        parent_bot_id: bot.parent_bot_id.clone(),
        depends_on: bot.depends_on.clone(),
        repo_path: bot.repo_path.clone(),
        workdir: bot.workdir.clone(),
        branch: bot.branch.clone(),
        is_worktree: bot.is_worktree,
        preview_url: bot.preview_url.clone(),
        cdp_connected: bot.cdp_connected,
        cdp_port: bot.cdp_port,
        pending_approval: bot.pending_approval.clone(),
        rate_limited: bot.rate_limited,
        diff_files: bot.diff_files,
        diff_additions: bot.diff_additions,
        diff_deletions: bot.diff_deletions,
        queued_prompts: bot.queued_prompts.clone(),
        streaming_thought: bot.streaming_thought.clone(),
        streaming_reply: bot.streaming_reply.clone(),
        context_tokens: bot.context_tokens,
        context_window: bot.context_window,
        context_window_override: bot.context_window_override,
        reasoning_effort: bot.reasoning_effort,
        model_config_values: bot.model_config_values.clone(),
        steps: windowed_steps,
        steps_total: total,
        steps_has_more,
        hibernated: bot.hibernated,
        resuming: bot.resuming,
        checkpoints: bot.checkpoints.clone(),
        annotations: bot.annotations.clone(),
        bot_highlights: bot.bot_highlights.clone(),
        created_at: bot.created_at,
        updated_at: bot.updated_at,
    }
}

/// Returns an older page of steps strictly preceding `before_step_id` (or the latest `limit`
/// steps if `before_step_id` is `None`), preserving chronological order.
pub fn paginate_steps(
    all_steps: &[BotTimelineStep],
    before_step_id: Option<&str>,
    limit: usize,
) -> StepsPageResponse {
    let total = all_steps.len();
    let page_size = limit.clamp(1, 200);
    let end_idx = match before_step_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(before_id) => all_steps
            .iter()
            .position(|s| s.id == before_id)
            .unwrap_or(0),
        None => total,
    };
    let start_idx = end_idx.saturating_sub(page_size);
    let steps = all_steps[start_idx..end_idx]
        .iter()
        .map(hydrate_step_for_wire)
        .collect();
    StepsPageResponse {
        steps,
        total,
        has_more: start_idx > 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn sample_step(id: &str, kind: &str, text: &str, att_size: usize) -> BotTimelineStep {
        let attachments = if att_size > 0 {
            vec![StepAttachment {
                id: format!("att-{id}"),
                filename: "screenshot.png".into(),
                mime_type: "image/png".into(),
                path: "/tmp/screenshot.png".into(),
                data_url: Some("A".repeat(att_size)),
            }]
        } else {
            vec![]
        };
        BotTimelineStep {
            id: id.into(),
            kind: kind.into(),
            text: text.into(),
            attachments,
            reply_to: None,
            timestamp: Utc::now(),
        }
    }

    #[test]
    fn oversized_attachment_preserves_user_qa_kind_and_text_without_placeholder() {
        // 900 KiB PNG data_url must NOT turn the user QA into a system placeholder (Row 42)
        let step = sample_step("s-big", "user", "产品反馈, task 内容按照时间倒序", 900 * 1024);
        let wire = hydrate_step_for_wire(&step);
        assert_eq!(wire.kind, "user");
        assert_eq!(wire.text, "产品反馈, task 内容按照时间倒序");
        assert_eq!(wire.attachments.len(), 1);
        assert_eq!(wire.attachments[0].filename, "screenshot.png");
        assert!(wire.attachments[0].data_url.is_none());
    }

    #[test]
    fn paginate_steps_returns_chronological_slices_and_exact_has_more() {
        let steps: Vec<BotTimelineStep> = (0..10)
            .map(|i| sample_step(&format!("s-{i}"), "bot", &format!("msg {i}"), 0))
            .collect();

        let p1 = paginate_steps(&steps, None, 4);
        assert_eq!(p1.total, 10);
        assert!(p1.has_more);
        assert_eq!(
            p1.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s-6", "s-7", "s-8", "s-9"]
        );

        let p2 = paginate_steps(&steps, Some("s-6"), 4);
        assert!(p2.has_more);
        assert_eq!(
            p2.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s-2", "s-3", "s-4", "s-5"]
        );

        let p3 = paginate_steps(&steps, Some("s-2"), 4);
        assert!(!p3.has_more);
        assert_eq!(
            p3.steps.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["s-0", "s-1"]
        );
    }

    #[test]
    fn t6_2_steps_window_boundary_empty_clamped_exact_and_unknown_cursor() {
        // 0-step empty history
        let empty = paginate_steps(&[], None, 40);
        assert!(empty.steps.is_empty());
        assert_eq!(empty.total, 0);
        assert!(!empty.has_more);

        // Exact boundary: total == limit => has_more == false
        let exact: Vec<BotTimelineStep> = (0..5)
            .map(|i| sample_step(&format!("e-{i}"), "bot", &format!("msg {i}"), 0))
            .collect();
        let exact_page = paginate_steps(&exact, None, 5);
        assert_eq!(exact_page.steps.len(), 5);
        assert_eq!(exact_page.total, 5);
        assert!(!exact_page.has_more);

        // Limit clamping: 0 -> 1, 9999 -> 200
        let many: Vec<BotTimelineStep> = (0..250)
            .map(|i| sample_step(&format!("m-{i}"), "bot", &format!("msg {i}"), 0))
            .collect();
        let min_clamped = paginate_steps(&many, None, 0);
        assert_eq!(min_clamped.steps.len(), 1);
        assert!(min_clamped.has_more);

        let max_clamped = paginate_steps(&many, None, 9999);
        assert_eq!(max_clamped.steps.len(), 200);
        assert!(max_clamped.has_more);

        // Earliest step cursor & unknown cursor return empty slice with has_more == false
        let at_start = paginate_steps(&exact, Some("e-0"), 10);
        assert!(at_start.steps.is_empty());
        assert!(!at_start.has_more);

        let unknown = paginate_steps(&exact, Some("does-not-exist"), 10);
        assert!(unknown.steps.is_empty());
        assert!(!unknown.has_more);
    }
}

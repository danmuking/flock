use crate::protocol::{NormalizedRect, VisualAnnotation};

/// Formats a normalized on-screen visual annotation (Skydive overlay box + user note +
/// CDP-resolved DOM selector + screenshot path + console errors) into a high-signal prompt
/// injected directly into the target Bot.
pub fn format_annotation_prompt(annotation: &VisualAnnotation) -> String {
    let x_pct = (annotation.rect.x.clamp(0.0, 1.0) * 100.0).round();
    let y_pct = (annotation.rect.y.clamp(0.0, 1.0) * 100.0).round();
    let w_pct = (annotation.rect.width.clamp(0.0, 1.0) * 100.0).round();
    let h_pct = (annotation.rect.height.clamp(0.0, 1.0) * 100.0).round();

    let region_hint = describe_region(&annotation.rect);
    let url_line = annotation
        .url
        .as_deref()
        .map(|u| format!("- Page URL: {u}\n"))
        .unwrap_or_default();
    let selector_line = annotation
        .selector
        .as_deref()
        .map(|s| format!("- DOM Selector: `{s}`\n"))
        .unwrap_or_default();
    let text_line = annotation
        .element_text
        .as_deref()
        .map(|t| format!("- Element Text: \"{t}\"\n"))
        .unwrap_or_default();
    let shot_line = annotation
        .screenshot_path
        .as_deref()
        .map(|p| format!("- Screenshot Saved At: `{p}`\n"))
        .unwrap_or_default();
    let errors_line = if annotation.console_errors.is_empty() {
        String::new()
    } else {
        let joined = annotation
            .console_errors
            .iter()
            .take(5)
            .cloned()
            .collect::<Vec<_>>()
            .join(" | ");
        format!("- Console Errors: {joined}\n")
    };

    format!(
        "[VISUAL FEEDBACK ON LIVE PREVIEW]\n\
         {url_line}\
         {selector_line}\
         {text_line}\
         {shot_line}\
         {errors_line}\
         - Highlighted Region: {region_hint} (x={x_pct}%, y={y_pct}%, w={w_pct}%, h={h_pct}%)\n\
         - User Instruction: {}\n\
         Please inspect the highlighted UI region, apply the fix, and verify visually.",
        annotation.note.trim()
    )
}

fn describe_region(rect: &NormalizedRect) -> &'static str {
    let cx = rect.x + rect.width / 2.0;
    let cy = rect.y + rect.height / 2.0;

    let vertical = if cy < 0.33 {
        "top"
    } else if cy > 0.66 {
        "bottom"
    } else {
        "middle"
    };

    let horizontal = if cx < 0.33 {
        "left"
    } else if cx > 0.66 {
        "right"
    } else {
        "center"
    };

    match (vertical, horizontal) {
        ("top", "left") => "top-left",
        ("top", "center") => "top-center",
        ("top", "right") => "top-right",
        ("middle", "left") => "middle-left",
        ("middle", "center") => "center",
        ("middle", "right") => "middle-right",
        ("bottom", "left") => "bottom-left",
        ("bottom", "center") => "bottom-center",
        _ => "bottom-right",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    #[test]
    fn formats_visual_annotation_with_selector_screenshot_and_console_errors() {
        let ann = VisualAnnotation {
            id: "ann-1".into(),
            rect: NormalizedRect {
                x: 0.75,
                y: 0.05,
                width: 0.2,
                height: 0.1,
            },
            note: "Align CTA button with the right edge".into(),
            url: Some("http://localhost:5173/dashboard".into()),
            selector: Some("header button.cta".into()),
            element_text: Some("Get Started".into()),
            screenshot_path: Some("/tmp/shot.jpg".into()),
            console_errors: vec!["Uncaught TypeError: Cannot read properties of null".into()],
            created_at: Utc::now(),
        };

        let prompt = format_annotation_prompt(&ann);
        assert!(prompt.contains("top-right"));
        assert!(prompt.contains("header button.cta"));
        assert!(prompt.contains("Get Started"));
        assert!(prompt.contains("/tmp/shot.jpg"));
        assert!(prompt.contains("Uncaught TypeError"));
        assert!(prompt.contains("Align CTA button with the right edge"));
    }
}

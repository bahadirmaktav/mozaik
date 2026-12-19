//! What a task label may be.
use super::*;

pub(super) fn check_label(label: &str) -> Result<String, String> {
    let label = label.trim();
    if label.is_empty() {
        return Err("A label needs a name".into());
    }
    if label.chars().count() > MAX_LABEL {
        return Err(format!("Labels can have at most {MAX_LABEL} characters"));
    }
    if label.chars().any(char::is_control) {
        return Err("Labels cannot contain control characters".into());
    }
    Ok(label.into())
}
/// The user's labels: each valid, the first of equal names kept.
pub(super) fn check_labels(labels: &[String]) -> Result<Vec<String>, String> {
    let mut checked: Vec<String> = Vec::new();
    for label in labels {
        let label = check_label(label)?;
        if !checked.contains(&label) {
            checked.push(label);
        }
    }
    if checked.len() > MAX_LABELS {
        return Err(format!("A task can have at most {MAX_LABELS} labels"));
    }
    Ok(checked)
}

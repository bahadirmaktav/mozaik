//! What Start work keeps in `tasks.json` beside the tasks: the settings last used with a label
//! (decision 042) and the prompts the user saved (decision 055).
use super::*;

/// Where and how a label's tasks start: the agent, then a local repository or a GitLab
/// project. `branch` holds `{task}` where the task's own part of the name goes.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentDefaults {
    pub mode: String,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_branch: Option<String>,
}
pub(super) const MAX_AGENT_DEFAULTS: usize = 200;
const MAX_SETTING: usize = 4096;
impl AgentDefaults {
    pub(super) fn validate(&self) -> Result<(), String> {
        if !matches!(self.mode.as_str(), "local" | "remote" | "folder")
            || !matches!(self.provider.as_str(), "codex" | "claude" | "opencode")
        {
            return Err("Unknown agent settings".into());
        }
        let texts = [
            &self.model,
            &self.effort,
            &self.profile,
            &self.repository,
            &self.base_ref,
            &self.branch,
            &self.target_branch,
        ];
        if texts
            .iter()
            .any(|text| text.as_ref().is_some_and(|t| t.len() > MAX_SETTING))
        {
            return Err("An agent setting is too long".into());
        }
        Ok(())
    }
}

/// A text the user adds to many tasks, by its name.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedPrompt {
    pub name: String,
    pub text: String,
}
const MAX_PROMPTS: usize = 100;
const MAX_PROMPT_NAME: usize = 80;
const MAX_PROMPT_TEXT: usize = 32 * 1024;

impl Document {
    /// Adds a prompt; one of the same name is only written over with `replace`.
    pub fn save_prompt(&mut self, name: &str, text: &str, replace: bool) -> Result<(), String> {
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        let text = text.trim();
        if name.is_empty() || name.chars().count() > MAX_PROMPT_NAME {
            return Err(format!(
                "A saved prompt needs a name of at most {MAX_PROMPT_NAME} characters"
            ));
        }
        if text.is_empty() || text.len() > MAX_PROMPT_TEXT {
            return Err("A saved prompt needs a text of at most 32 KiB".into());
        }
        let prompts = &mut self.preferences.prompts;
        let key = name.to_lowercase();
        let full = prompts.len() >= MAX_PROMPTS;
        match prompts.iter_mut().find(|p| p.name.to_lowercase() == key) {
            Some(_) if !replace => Err(format!("A prompt named {name} is saved already")),
            Some(prompt) => {
                text.clone_into(&mut prompt.text);
                Ok(())
            }
            None if full => Err(format!("At most {MAX_PROMPTS} prompts can be saved")),
            None => {
                prompts.push(SavedPrompt {
                    name,
                    text: text.into(),
                });
                prompts.sort_by_key(|prompt| prompt.name.to_lowercase());
                Ok(())
            }
        }
    }

    pub fn delete_prompt(&mut self, name: &str) {
        self.preferences.prompts.retain(|p| p.name != name);
        // A later prompt of the same name is not picked by the tasks that had this one.
        for task in &mut self.tasks {
            task.agent_prompts.retain(|picked| picked != name);
        }
    }
}

#[tauri::command]
pub async fn tasks_save_prompt(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    name: String,
    text: String,
    replace: bool,
) -> Result<Document, String> {
    change(app, &tasks, move |d| d.save_prompt(&name, &text, replace)).await
}
#[tauri::command]
pub async fn tasks_delete_prompt(
    app: tauri::AppHandle,
    tasks: State<'_, Tasks>,
    name: String,
) -> Result<Document, String> {
    change(app, &tasks, move |d| {
        d.delete_prompt(&name);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_task_picks_only_saved_prompts_and_loses_deleted_ones() {
        let mut document =
            serde_json::from_str::<Document>(r#"{"schemaVersion":3,"tasks":[],"preferences":{}}"#)
                .unwrap();
        document.save_prompt("Tests", "Run them.", false).unwrap();
        document.save_prompt("Brief", "Be brief.", false).unwrap();
        let id = document.create_task(&[], Status::Todo, "Task").unwrap();
        let patch: TaskPatch =
            serde_json::from_str(r#"{"agentPrompts":["Tests","Unknown","Brief","Tests"]}"#)
                .unwrap();
        document.update_task(&id, patch).unwrap();
        assert_eq!(document.tasks[0].agent_prompts, ["Brief", "Tests"]);
        document.delete_prompt("Brief");
        assert_eq!(document.tasks[0].agent_prompts, ["Tests"]);
    }

    #[test]
    fn a_saved_prompt_is_replaced_only_when_asked() {
        let mut document =
            serde_json::from_str::<Document>(r#"{"schemaVersion":3,"tasks":[],"preferences":{}}"#)
                .unwrap();
        document
            .save_prompt(" Run  tests ", "Run all tests.\n", false)
            .unwrap();
        assert!(document.save_prompt("run tests", "Other", false).is_err());
        assert_eq!(document.preferences.prompts[0].text, "Run all tests.");
        document.save_prompt("run tests", "Other", true).unwrap();
        document
            .save_prompt("Be brief", "Short answers.", false)
            .unwrap();
        let names: Vec<_> = document
            .preferences
            .prompts
            .iter()
            .map(|p| p.name.as_str())
            .collect();
        assert_eq!(names, ["Be brief", "Run tests"]);
        assert_eq!(document.preferences.prompts[1].text, "Other");
        assert!(document.save_prompt("Empty", "  ", false).is_err());
        document.delete_prompt("Be brief");
        assert_eq!(document.preferences.prompts.len(), 1);
        // A file from before saved prompts still loads, and an empty list adds no field.
        let preferences: Preferences = serde_json::from_str("{}").unwrap();
        assert!(preferences.prompts.is_empty());
        assert!(
            !serde_json::to_string(&preferences)
                .unwrap()
                .contains("prompts")
        );
    }
}

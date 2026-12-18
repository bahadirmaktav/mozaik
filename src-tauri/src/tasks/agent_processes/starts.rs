//! Start work: in a worktree of a local repository, a clone of a GitLab project, or an empty
//! folder without a repository.
use super::*;

/// Saved as given when the start is scheduled (`task_schedules.rs`), so it is also written.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartLocalRequest {
    pub(crate) task_id: String,
    pub(crate) provider: Provider,
    pub(crate) repository: String,
    pub(crate) base_ref: String,
    pub(crate) branch: String,
    pub(crate) existing_branch: bool,
    pub(crate) prompt: String,
    /// What the user added to the prompt, kept with the session for its details.
    #[serde(default)]
    extra_prompt: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    /// Claude's profile folder in the home folder, such as `.claude2`.
    #[serde(default)]
    profile: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRemoteRequest {
    pub(crate) task_id: String,
    pub(crate) provider: Provider,
    project_id: u64,
    pub(crate) target_branch: String,
    pub(crate) source_branch: String,
    pub(crate) prompt: String,
    /// What the user added to the prompt, kept with the session for its details.
    #[serde(default)]
    extra_prompt: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    /// Claude's profile folder in the home folder, such as `.claude2`.
    #[serde(default)]
    profile: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartFolderRequest {
    pub(crate) task_id: String,
    pub(crate) provider: Provider,
    pub(crate) prompt: String,
    /// What the user added to the prompt, kept with the session for its details.
    #[serde(default)]
    extra_prompt: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    /// Claude's profile folder in the home folder, such as `.claude2`.
    #[serde(default)]
    profile: Option<String>,
}

#[tauri::command]
pub async fn task_agent_start_local(
    app: tauri::AppHandle,
    mut request: StartLocalRequest,
) -> Result<Session, String> {
    blocking(move || {
        if request.prompt.trim().is_empty() {
            return Err("The agent prompt cannot be empty".into());
        }
        if app.state::<Sessions>().load(&request.task_id)?.is_some() {
            return Err("That task already has an agent session".into());
        }
        crate::tasks::agents::refuse_task_folder(
            &crate::tasks::agents::task_folders(&app),
            std::path::Path::new(&request.repository),
        )?;
        if !request.existing_branch {
            crate::preferences::check_task_branch(&app, request.branch.trim())?;
        }
        let choices = StartChoices {
            model: request.model.clone(),
            effort: request.effort.clone(),
            extra_prompt: request.extra_prompt.take(),
            profile: picked_profile(request.provider, request.profile.take())?,
        };
        agent_options(
            request.provider,
            request.model.take(),
            request.effort.take(),
        )?;
        let workspace = app.state::<Sessions>().prepare_local_workspace(
            &request.task_id,
            &request.repository,
            &request.base_ref,
            &request.branch,
            request.existing_branch,
        )?;
        let session = Session::new(
            request.task_id,
            request.provider,
            Workspace::Local(workspace.clone()),
            request.prompt,
        );
        begin(&app, session, choices).inspect_err(|_| {
            let _ = app.state::<Sessions>().cleanup_local_workspace(&workspace);
        })
    })
    .await
}

#[tauri::command]
pub async fn task_agent_start_remote(
    app: tauri::AppHandle,
    mut request: StartRemoteRequest,
) -> Result<Session, String> {
    if request.prompt.trim().is_empty() {
        return Err("The agent prompt cannot be empty".into());
    }
    crate::tasks::agents::check_distinct_branches(
        &request.target_branch,
        &request.source_branch,
        crate::tasks::agents::SAME_REMOTE_BRANCH,
    )?;
    crate::preferences::check_task_branch(&app, request.source_branch.trim())?;
    if app.state::<Sessions>().load(&request.task_id)?.is_some() {
        return Err("That task already has an agent session".into());
    }
    let choices = StartChoices {
        model: request.model.clone(),
        effort: request.effort.clone(),
        extra_prompt: request.extra_prompt.take(),
        profile: picked_profile(request.provider, request.profile.take())?,
    };
    agent_options(
        request.provider,
        request.model.take(),
        request.effort.take(),
    )?;
    let workspace = app
        .state::<GitLab>()
        .prepare_remote(
            &request.task_id,
            request.project_id,
            &request.target_branch,
            &request.source_branch,
        )
        .await?;
    let task_id = request.task_id.clone();
    let session = Session::new(
        request.task_id,
        request.provider,
        Workspace::Remote(workspace),
        request.prompt,
    );
    // Starting a provider can wait for its server: off the async runtime's threads.
    let started = {
        let app = app.clone();
        blocking(move || begin(&app, session, choices)).await
    };
    started.inspect_err(|_| app.state::<GitLab>().discard_clone(&task_id))
}

/// Work that belongs to no repository: the agent starts in an empty folder of the task's own.
#[tauri::command]
pub async fn task_agent_start_folder(
    app: tauri::AppHandle,
    mut request: StartFolderRequest,
) -> Result<Session, String> {
    blocking(move || {
        if request.prompt.trim().is_empty() {
            return Err("The agent prompt cannot be empty".into());
        }
        if app.state::<Sessions>().load(&request.task_id)?.is_some() {
            return Err("That task already has an agent session".into());
        }
        let choices = StartChoices {
            model: request.model.clone(),
            effort: request.effort.clone(),
            extra_prompt: request.extra_prompt.take(),
            profile: picked_profile(request.provider, request.profile.take())?,
        };
        agent_options(
            request.provider,
            request.model.take(),
            request.effort.take(),
        )?;
        let workspace = app.state::<Sessions>().prepare_folder(&request.task_id)?;
        let session = Session::new(
            request.task_id,
            request.provider,
            Workspace::Folder(workspace.clone()),
            request.prompt,
        );
        begin(&app, session, choices).inspect_err(|_| {
            let _ = app.state::<Sessions>().cleanup_folder(&workspace);
        })
    })
    .await
}

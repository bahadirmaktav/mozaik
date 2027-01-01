mod agent;
mod background;
mod directory;
mod drawings;
mod drives;
mod file_clipboard;
mod files;
mod ide;
mod layouts;
mod links;
mod notes;
mod operations;
mod panels;
mod pins;
mod plantuml;
mod preferences;
mod recovery;
mod remote;
mod rename;
mod requests;
mod secrets;
mod shortcuts;
mod tasks;
mod terminal;
mod text_recents;
mod watching;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::Manager;

pub use tasks::{agents, mcp};

/// What a new window opens at start, by window label: an IDE on a project folder (File
/// Manager's Open in IDE, `mozaik -i <path>`, Reload Window) or a text file
/// (`mozaik -t <file>` outside a Mozaik terminal), or a module by its ID (Add to Workspace
/// with Ctrl+Shift+Enter). Each window takes its own once.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(tag = "kind", content = "path", rename_all = "lowercase")]
enum Start {
    Ide(String),
    Text(String),
    Module(String),
}
/// The modules a window can be opened for; an IDE opens on a folder instead.
const MODULES: [&str; 9] = [
    "text-editor",
    "terminal",
    "file-manager",
    "tasks",
    "excalidraw",
    "mermaid",
    "notes",
    "calculator",
    "agent",
];
/// A new window's size, and what a module's own size is kept within.
const WINDOW_SIZE: (f64, f64) = (1100.0, 760.0);
const WINDOW_MINIMUM: (f64, f64) = (420.0, 320.0);
fn window_size(size: Option<(f64, f64)>) -> (f64, f64) {
    let (width, height) = size.unwrap_or(WINDOW_SIZE);
    (
        width.clamp(WINDOW_MINIMUM.0, WINDOW_SIZE.0),
        height.clamp(WINDOW_MINIMUM.1, WINDOW_SIZE.1),
    )
}
#[derive(Default)]
struct WindowStarts(Mutex<HashMap<String, Start>>);
/// The command-line names of `mozaik -i <path>` and `mozaik -t <file>`.
const IDE_FLAGS: [&str; 3] = ["-i", "-ide", "--ide"];
const TEXT_FLAGS: [&str; 2] = ["-t", "--text"];

// Async: on Windows, building a WebView2 window from a synchronous command deadlocks and
// leaves the new window blank.
#[tauri::command]
async fn new_workspace(
    app: tauri::AppHandle,
    starts: tauri::State<'_, WindowStarts>,
    owner: tauri::State<'_, panels::PanelOwner>,
    ide: Option<String>,
    module: Option<String>,
    size: Option<(f64, f64)>,
) -> Result<(), String> {
    let label = format!("workspace-{}", uuid::Uuid::new_v4());
    let start = match (ide, module) {
        (Some(path), _) => Some(Start::Ide(ide::project::display(&ide::project::root(
            &path,
        )?))),
        (None, Some(module)) => {
            if !MODULES.contains(&module.as_str()) {
                return Err(format!("Unknown module: {module}"));
            }
            // Tasks and Notes have one panel: the window that shows it comes forward.
            if owner.show(&app, &module)? {
                return Ok(());
            }
            Some(Start::Module(module))
        }
        (None, None) => None,
    };
    if let Some(start) = start {
        starts
            .0
            .lock()
            .map_err(|_| "Window state is unavailable")?
            .insert(label.clone(), start);
    }
    let (width, height) = window_size(size);
    let built =
        tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App("index.html".into()))
            .title("Mozaik")
            .inner_size(width, height)
            .min_inner_size(WINDOW_MINIMUM.0, WINDOW_MINIMUM.1)
            .decorations(false)
            .transparent(true)
            .visible(false)
            .on_navigation(local_navigation)
            .build();
    match built {
        Ok(window) => {
            show_later(window);
            Ok(())
        }
        Err(e) => {
            forget_start(&starts, &label);
            Err(e.to_string())
        }
    }
}
/// What this window was opened for, if anything; only the first call returns it,
/// so a reload starts empty like any window.
#[tauri::command]
fn take_window_start(window: tauri::Window, starts: tauri::State<WindowStarts>) -> Option<Start> {
    starts.0.lock().ok()?.remove(window.label())
}
/// Developer: Reload Window: ends what the window started (terminals, servers, jobs,
/// watches) as closing it would, so the reloaded page starts like a new window; with `ide`
/// the page opens an IDE on that folder again, as VS Code reopens its folder.
#[tauri::command]
fn reload_window(
    window: tauri::Window,
    starts: tauri::State<WindowStarts>,
    ide: Option<String>,
) -> Result<(), String> {
    forget_start(&starts, window.label());
    if let Some(path) = ide {
        let root = ide::project::root(&path)?;
        starts
            .0
            .lock()
            .map_err(|_| "Window state is unavailable")?
            .insert(
                window.label().to_string(),
                Start::Ide(ide::project::display(&root)),
            );
    }
    release_window(window.app_handle(), window.label());
    Ok(())
}
/// What the command line asks the first window to open: `-i <folder>` (also `-ide`,
/// `--ide`) before `-t <file>` (also `--text`), each relative to `cwd`.
fn start_argument(args: &[String], cwd: &std::path::Path) -> Option<Result<Start, String>> {
    if let Some(folder) = requests::argument(args, &IDE_FLAGS, cwd) {
        return Some(
            ide::project::root(&folder.to_string_lossy())
                .map(|root| Start::Ide(ide::project::display(&root)))
                .map_err(|e| format!("-i {}: {e}", folder.display())),
        );
    }
    let file = requests::argument(args, &TEXT_FLAGS, cwd)?;
    Some(Ok(Start::Text(file.to_string_lossy().into_owned())))
}
/// Ends everything a window owns; its renderer is gone or about to start over.
fn release_window(app: &tauri::AppHandle, label: &str) {
    app.state::<watching::Watches>().remove_window(label);
    remote::watching::remove_window(label);
    app.state::<terminal::TerminalSessions>()
        .close_window(label);
    app.state::<ide::lsp::LanguageServers>().close_window(label);
    app.state::<ide::cmake::jobs::Jobs>().close_window(label);
    app.state::<ide::analysis::Analyses>().close_window(label);
    app.state::<ide::debug::DebugAdapters>().close_window(label);
    app.state::<agent::AgentChats>().close_window(label);
    app.state::<panels::PanelOwner>().release_window(label);
}
/// Windows start hidden and the page shows its window once its theme is applied, so the
/// WebView's blank white surface never appears. Should the page never get that far (a
/// script error), the window still shows after a few seconds instead of staying invisible.
fn show_later(window: tauri::WebviewWindow) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(4));
        if !window.is_visible().unwrap_or(true) {
            let _ = window.show();
        }
    });
}
fn forget_start(starts: &WindowStarts, label: &str) {
    if let Ok(mut starts) = starts.0.lock() {
        starts.remove(label);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// The askpass mode of the program, for `ssh` (`remote/askpass.rs`).
pub fn askpass() -> i32 {
    remote::askpass::client()
}

pub fn run() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // `mozaik -t <file>` in a Mozaik terminal: that window opens the file; nothing starts here.
    if requests::argument(&args, &IDE_FLAGS, std::path::Path::new("")).is_none()
        && let Some(file) = std::env::current_dir()
            .ok()
            .and_then(|cwd| requests::argument(&args, &TEXT_FLAGS, &cwd))
        && requests::send(&file)
    {
        return;
    }
    tauri::Builder::default()
        .setup(move |app| {
            for dir in [app.path().app_config_dir()?, app.path().app_data_dir()?] {
                rename::adopt_previous(&dir)?;
            }
            secrets::init(&app.path().app_config_dir()?);
            let storage = recovery::Storage::new(app.path().app_data_dir()?.join("recovery"))
                .map_err(std::io::Error::other)?;
            app.manage(storage);
            files::set_lock_directory(app.path().app_local_data_dir()?.join("locks"));
            app.manage(
                watching::Watches::new(app.handle().clone()).map_err(std::io::Error::other)?,
            );
            app.manage(terminal::TerminalSessions::default());
            app.manage(ide::lsp::LanguageServers::default());
            app.manage(ide::cmake::jobs::Jobs::default());
            app.manage(ide::analysis::Analyses::default());
            app.manage(ide::debug::DebugAdapters::default());
            app.manage(agent::AgentChats::default());
            app.manage(operations::Operations::default());
            app.manage(ide::search::Searches::default());
            app.manage(file_clipboard::FileClipboard::default());
            app.manage(pins::storage(app.handle()).map_err(std::io::Error::other)?);
            app.manage(tasks::storage(app.handle()).map_err(std::io::Error::other)?);
            app.manage(tasks::agents::storage(app.handle()).map_err(std::io::Error::other)?);
            app.manage(tasks::agent_processes::AgentProcesses::default());
            app.manage(tasks::agent_terminals::AgentTerminals::default());
            app.manage(tasks::gitlab::storage(app.handle()).map_err(std::io::Error::other)?);
            app.manage(tasks::jira::storage(app.handle()).map_err(std::io::Error::other)?);
            app.manage(tasks::schedules::storage(app.handle()).map_err(std::io::Error::other)?);
            // Before anything can start an agent.
            tasks::agent_processes::recover_sessions(app.handle());
            let handle = app.handle().clone();
            std::thread::spawn(move || tasks::agent_processes::discard_orphans(&handle));
            let handle = app.handle().clone();
            std::thread::spawn(move || tasks::schedules::run(handle));
            app.manage(panels::PanelOwner::default());
            app.manage(WindowStarts::default());
            app.manage(drawings::storage(app.handle()).map_err(std::io::Error::other)?);
            app.manage(requests::start(app.handle()));
            app.manage(tasks::mcp::start(app.handle()));
            let config = &app.config().app.windows[0];
            // `mozaik -i <path>` opens the first window with an IDE on that folder, and
            // `mozaik -t <file>` (outside a Mozaik terminal) with the file in a Text Editor.
            match std::env::current_dir()
                .ok()
                .and_then(|cwd| start_argument(&args, &cwd))
            {
                Some(Ok(start)) => {
                    if let Ok(mut starts) = app.state::<WindowStarts>().0.lock() {
                        starts.insert(config.label.clone(), start);
                    }
                }
                Some(Err(e)) => eprintln!("mozaik: {e}"),
                None => {}
            }
            let window = tauri::WebviewWindowBuilder::from_config(app, config)?
                .on_navigation(local_navigation)
                .build()?;
            show_later(window);
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                forget_start(&window.state::<WindowStarts>(), window.label());
                release_window(window.app_handle(), window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            new_workspace,
            take_window_start,
            reload_window,
            files::open_file,
            files::choose_folder,
            files::read_file,
            files::save_file,
            files::check_file,
            remote::remote_containers,
            remote::remote_attach,
            remote::remote_install,
            remote::remote_targets,
            remote::remote_disconnect,
            remote::connect::remote_askpass_answer,
            remote::connect::remote_ssh_hosts,
            remote::connect::remote_ssh_attach,
            remote::connect::remote_ssh_cancel,
            remote::up::devcontainer_plan,
            remote::up::devcontainer_up,
            remote::up::devcontainer_command,
            remote::terminal::remote_create_terminal,
            remote::terminal::remote_write_terminal,
            remote::terminal::remote_resize_terminal,
            remote::terminal::remote_ack_terminal,
            remote::terminal::remote_close_terminal,
            recovery::write_snapshot,
            recovery::remove_snapshot,
            recovery::clear_snapshots,
            recovery::list_recovery,
            recovery::discard_recovery,
            recovery::get_modifier,
            recovery::set_modifier,
            preferences::get_preferences,
            preferences::set_preferences,
            preferences::choose_start_folder,
            preferences::choose_prompt_file,
            layouts::layouts_list,
            layouts::layouts_save,
            layouts::layouts_delete,
            watching::watch_document,
            watching::watch_directory,
            directory::read_directory,
            directory::create_entry,
            directory::rename_entry,
            directory::open_entry,
            links::open_web_address,
            plantuml::plantuml_render,
            plantuml::choose_plantuml_jar,
            directory::launch_entry,
            directory::file_manager_settings,
            directory::set_show_hidden,
            drives::list_drives,
            ide::search::search_directory,
            ide::search::cancel_search,
            shortcuts::shortcut_target,
            file_clipboard::file_clipboard_get,
            file_clipboard::file_clipboard_set,
            operations::plan_transfer,
            operations::transfer_entries,
            operations::cancel_operation,
            operations::trash_entries,
            operations::without_trash,
            operations::restore_from_trash,
            operations::delete_permanently,
            pins::pins_list,
            pins::pins_add,
            pins::pins_remove,
            pins::pins_reorder,
            pins::pins_rename,
            tasks::tasks_snapshot,
            tasks::tasks_create_task,
            tasks::tasks_update_task,
            tasks::tasks_move_task,
            tasks::tasks_delete_task,
            tasks::tasks_clear_done,
            tasks::tasks_select,
            tasks::tasks_remember_agent,
            tasks::tasks_claim_panel,
            tasks::tasks_release_panel,
            tasks::agents::task_agent_session,
            tasks::agents::task_agent_sessions,
            tasks::agent_processes::starts::task_agent_start_local,
            tasks::agent_processes::starts::task_agent_start_remote,
            tasks::agent_processes::starts::task_agent_start_folder,
            tasks::saved::tasks_save_prompt,
            tasks::saved::tasks_delete_prompt,
            tasks::agent_processes::task_agents_active,
            tasks::agent_processes::task_agent_open_merge_request,
            tasks::agent_processes::task_agents_stop_all,
            tasks::agent_processes::task_agent_follow_up,
            tasks::agent_processes::task_agent_stop,
            tasks::agent_terminals::task_agent_attach,
            tasks::agent_terminals::task_agent_open_terminal,
            tasks::agent_terminals::task_agent_to_review,
            tasks::agent_processes::task_agent_complete,
            tasks::agent_processes::task_agent_retry_publish,
            tasks::agent_processes::task_agent_refresh_merge_request,
            tasks::agent_processes::task_agent_resolve_approval,
            tasks::gitlab::task_gitlab_settings,
            tasks::gitlab::task_gitlab_connect,
            tasks::gitlab::task_gitlab_projects,
            tasks::gitlab::task_gitlab_branches,
            tasks::gitlab::task_gitlab_set_group,
            tasks::agents::task_local_branches,
            tasks::agents::task_recent_repositories,
            tasks::agent_processes::task_agent_discard,
            tasks::agent_processes::task_agent_cancel,
            tasks::agent_processes::task_agent_models,
            tasks::agent_processes::task_agent_claude_profiles,
            tasks::schedules::task_schedules,
            tasks::schedules::task_schedule_local,
            tasks::schedules::task_schedule_remote,
            tasks::schedules::task_schedule_folder,
            tasks::schedules::task_schedule_cancel,
            tasks::jira::task_jira_settings,
            tasks::jira::task_jira_connect,
            tasks::jira::task_jira_set_workflow,
            tasks::jira::task_jira_statuses,
            tasks::jira::task_jira_refresh,
            tasks::jira::task_jira_search,
            tasks::jira::task_jira_add,
            tasks::mcp_clients::mcp_clients,
            tasks::mcp_clients::mcp_install,
            tasks::mcp_clients::mcp_remove,
            notes::notes_snapshot,
            notes::notes_read,
            notes::notes_write,
            notes::notes_create,
            notes::notes_create_group,
            notes::notes_rename,
            notes::notes_move,
            notes::notes_trash,
            notes::notes_claim_panel,
            notes::notes_release_panel,
            drawings::drawings_open,
            drawings::drawings_set_open,
            drawings::drawings_take_pending,
            drawings::drawings_close_window,
            drawings::drawings_save,
            drawings::drawings_export,
            drawings::drawings_read_image,
            terminal::terminal_shells,
            terminal::set_default_shell,
            terminal::create_terminal,
            terminal::write_terminal,
            terminal::resize_terminal,
            terminal::ack_terminal,
            terminal::close_terminal,
            ide::project::project_open,
            ide::project::project_files,
            ide::project::project_search,
            ide::project::project_replace_text,
            ide::project::project_replace,
            ide::project::project_set_settings,
            ide::project::project_recent,
            text_recents::text_recents,
            text_recents::text_recents_add,
            ide::project::project_recents,
            ide::project::project_create_cmake,
            ide::git::git_status,
            ide::git::git_log,
            ide::git::git_head_text,
            ide::git::git_index_text,
            ide::git::git_stage,
            ide::git::git_unstage,
            ide::git::git_discard,
            ide::git::git_has_commit,
            ide::git::git_revision_text,
            ide::git::git_changed_since,
            ide::git::git_commit_files,
            ide::git::git_commit_text,
            ide::lsp::lsp_servers,
            ide::lsp::lsp_choose_server,
            ide::lsp::lsp_reset_server,
            ide::lsp::lsp_start,
            ide::lsp::lsp_send,
            ide::lsp::lsp_stop,
            ide::cargo::rust_settings,
            ide::cargo::rust_set_settings,
            ide::cargo::rust_choose_cargo,
            ide::cargo::cargo_project,
            ide::cargo::cargo_targets,
            ide::cargo::cargo_run,
            ide::cargo::cargo_cancel,
            ide::cmake::cmake_settings,
            ide::cmake::cmake_set_settings,
            ide::cmake::cmake_choose_program,
            ide::cmake::cmake_kits,
            ide::cmake::cmake_project,
            ide::cmake::steps::cmake_run,
            ide::cmake::steps::cmake_cancel,
            ide::cmake::ctest::cmake_tests,
            ide::cmake::ctest::cmake_test,
            ide::debug::debug_debuggers,
            ide::debug::debug_set_choice,
            ide::debug::debug_choose_debugger,
            ide::debug::debug_reset_debugger,
            ide::debug::debug_state,
            ide::debug::debug_set_state,
            ide::debug::debug_config,
            ide::debug::debug_set_config,
            ide::debug::debug_start,
            ide::debug::debug_launch,
            ide::debug::debug_send,
            ide::debug::debug_stop,
            ide::coverage::coverage_choose,
            ide::coverage::coverage_report,
            ide::coverage::coverage_forget,
            ide::coverage::coverage_modified,
            ide::analysis::analysis_info,
            ide::analysis::analysis_set_settings,
            ide::analysis::analysis_choose_program,
            ide::analysis::analysis_run,
            ide::analysis::analysis_cancel,
            ide::analysis::analysis_check,
            ide::sonar::sonar_info,
            ide::sonar::sonar_connect,
            ide::sonar::sonar_disconnect,
            ide::sonar::sonar_fetch,
            agent::agent_info,
            agent::agent_codex_models,
            agent::agent_opencode_models,
            agent::recents::agent_defaults,
            agent::agent_request_session,
            agent::agent_take_request,
            agent::recents::agent_recents,
            agent::recents::agent_remember,
            agent::recents::agent_forget,
            agent::recents::agent_folders,
            agent::branch::agent_branches,
            agent::recents::agent_remember_folder,
            agent::recents::agent_claim_panel,
            agent::recents::agent_release_panel,
            agent::agent_start,
            agent::agent_send,
            agent::agent_command,
            agent::agent_permission,
            agent::agent_interrupt,
            agent::agent_set_mode,
            agent::agent_control,
            agent::auth::agent_claude_accounts,
            agent::auth::agent_claude_auth,
            agent::agent_stop,
            agent::history::agent_conversations,
            agent::history::agent_transcript,
            agent::history::agent_rename_conversation,
            agent::history::agent_delete_conversation
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Mozaik")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<terminal::TerminalSessions>().close_all();
                app.state::<ide::lsp::LanguageServers>().close_all();
                app.state::<ide::cmake::jobs::Jobs>().close_all();
                app.state::<ide::analysis::Analyses>().close_all();
                app.state::<ide::debug::DebugAdapters>().close_all();
                app.state::<agent::AgentChats>().close_all();
                app.state::<tasks::agent_processes::AgentProcesses>()
                    .stop_all();
                file_clipboard::clear_own(app);
                requests::stop();
                tasks::mcp::stop();
            }
        });
}
/// The dev server's port when it is not the usual one (`scripts/tasks-sandbox.mjs`); release
/// builds never use it.
const DEV_PORT: Option<&str> = option_env!("MOZAIK_DEV_PORT");
fn local_navigation(url: &tauri::Url) -> bool {
    (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"))
        || (cfg!(debug_assertions)
            && url.scheme() == "http"
            && url.host_str() == Some("localhost")
            && url.port() == Some(DEV_PORT.unwrap_or("1420").parse().unwrap_or(1420)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_module_window_keeps_its_size_within_the_limits() {
        assert_eq!(window_size(None), WINDOW_SIZE);
        assert_eq!(window_size(Some((640.0, 620.0))), (640.0, 620.0));
        assert_eq!(window_size(Some((1.0, 9000.0))), (420.0, 760.0));
        assert_eq!(
            serde_json::to_value(Start::Module("notes".into())).unwrap(),
            serde_json::json!({ "kind": "module", "path": "notes" })
        );
    }

    #[test]
    fn the_command_line_opens_an_ide_before_a_text_file() {
        let args = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().canonicalize().unwrap();
        let ide = Start::Ide(ide::project::display(&cwd));
        for flag in IDE_FLAGS {
            assert_eq!(
                start_argument(&args(&[flag, "."]), &cwd),
                Some(Ok(ide.clone()))
            );
        }
        assert_eq!(
            start_argument(&args(&["-t", "a.txt", "-i", "."]), &cwd),
            Some(Ok(ide))
        );
        assert!(matches!(
            start_argument(&args(&["-i", "missing"]), &cwd),
            Some(Err(_))
        ));
        let text = Start::Text(cwd.join("a.txt").to_string_lossy().into_owned());
        assert_eq!(
            start_argument(&args(&["--text", "a.txt"]), &cwd),
            Some(Ok(text))
        );
        assert_eq!(start_argument(&args(&["-i"]), &cwd), None);
        assert_eq!(start_argument(&args(&["file.txt"]), &cwd), None);
    }
}

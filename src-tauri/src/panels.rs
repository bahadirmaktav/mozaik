//! Plugins with one panel per application (Tasks, Notes): which window shows each panel.
use std::{collections::HashMap, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Default)]
pub struct PanelOwner(Mutex<HashMap<&'static str, String>>);
impl PanelOwner {
    /// Claims `plugin`'s panel for this window. When another window already shows it, that
    /// window is raised and asked to focus its panel, and `false` is returned.
    pub fn claim(&self, window: &WebviewWindow, plugin: &'static str) -> Result<bool, String> {
        let mut owners = self.0.lock().map_err(|e| e.to_string())?;
        if let Some(label) = owners.get(plugin)
            && label != window.label()
            && raise(window.app_handle(), label, plugin)
        {
            return Ok(false);
        }
        owners.insert(plugin, window.label().into());
        Ok(true)
    }
    /// Raises the window that shows `plugin`'s panel; `false` when none does.
    pub fn show(&self, app: &AppHandle, plugin: &str) -> Result<bool, String> {
        let owners = self.0.lock().map_err(|e| e.to_string())?;
        Ok(owners
            .get(plugin)
            .is_some_and(|label| raise(app, label, plugin)))
    }
    pub fn release(&self, label: &str, plugin: &str) {
        if let Ok(mut owners) = self.0.lock()
            && owners.get(plugin).is_some_and(|l| l == label)
        {
            owners.remove(plugin);
        }
    }
    pub fn release_window(&self, label: &str) {
        if let Ok(mut owners) = self.0.lock() {
            owners.retain(|_, l| l != label);
        }
    }
}
/// Brings the window forward and asks it to focus `plugin`'s panel; `false` if it is gone.
fn raise(app: &AppHandle, label: &str, plugin: &str) -> bool {
    let Some(window) = app.get_webview_window(label) else {
        return false;
    };
    let _ = window.unminimize();
    let _ = window.set_focus();
    let _ = window.emit_to(label, "focus-plugin", plugin);
    true
}

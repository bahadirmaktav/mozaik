//! Work without a repository: an empty folder of Mozaik's for one task. Nothing is committed;
//! the files the agent leaves there are the result, so only an empty folder is ever removed.
use super::*;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderWorkspace {
    pub folder: String,
}

impl Sessions {
    /// The folder holding the folders of tasks without a repository.
    pub fn folders(&self) -> PathBuf {
        self.directory.join("folders")
    }

    pub fn prepare_folder(&self, task_id: &str) -> Result<FolderWorkspace, String> {
        uuid::Uuid::parse_str(task_id).map_err(|_| "Invalid task ID")?;
        let folder = self.folders().join(task_id);
        if folder.exists() {
            return Err(format!(
                "That task already has a folder: {}",
                folder.display()
            ));
        }
        fs::create_dir_all(&folder)
            .map_err(|error| format!("The task's folder could not be created: {error}"))?;
        Ok(FolderWorkspace {
            folder: folder.to_string_lossy().into_owned(),
        })
    }

    fn task_folder(&self, workspace: &FolderWorkspace) -> Result<PathBuf, String> {
        let folder = PathBuf::from(&workspace.folder);
        let name = folder.file_name().ok_or("Invalid task folder")?;
        if folder != self.folders().join(name) {
            return Err("Refusing to use a folder outside Mozaik's task directory".into());
        }
        Ok(folder)
    }

    /// Removes the folder when it is empty; `false` means it holds files and stays.
    pub fn cleanup_folder(&self, workspace: &FolderWorkspace) -> Result<bool, String> {
        let folder = self.task_folder(workspace)?;
        if !folder.exists() {
            return Ok(true);
        }
        // `remove_dir` itself refuses a folder with anything in it.
        Ok(fs::remove_dir(&folder).is_ok())
    }

    /// Cancel: the task's folder name is free again and its files stay. Returns where.
    pub fn release_folder(&self, workspace: &FolderWorkspace) -> Result<Option<String>, String> {
        if self.cleanup_folder(workspace)? {
            return Ok(None);
        }
        let kept = set_aside(&self.task_folder(workspace)?)?;
        Ok(Some(files_note(&kept.to_string_lossy())))
    }
}

pub fn files_note(folder: &str) -> String {
    format!("The task's files are in {folder}.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_task_folder_goes_only_when_it_is_empty() {
        let data = tempfile::tempdir().unwrap();
        let sessions = Sessions::new(data.path().join("agents"));
        let id = uuid::Uuid::new_v4().to_string();
        assert!(sessions.prepare_folder("../x").is_err());
        let workspace = sessions.prepare_folder(&id).unwrap();
        assert!(sessions.prepare_folder(&id).is_err());
        assert_eq!(sessions.release_folder(&workspace).unwrap(), None);
        assert!(!Path::new(&workspace.folder).exists());

        let workspace = sessions.prepare_folder(&id).unwrap();
        fs::write(Path::new(&workspace.folder).join("report.md"), "result").unwrap();
        assert!(!sessions.cleanup_folder(&workspace).unwrap());
        // Cancel keeps the files and frees the name for another start.
        let note = sessions.release_folder(&workspace).unwrap().unwrap();
        let kept = format!("{}-kept-1", workspace.folder);
        assert!(note.contains(&kept));
        assert_eq!(
            fs::read_to_string(Path::new(&kept).join("report.md")).unwrap(),
            "result"
        );
        sessions.prepare_folder(&id).unwrap();

        let outside = FolderWorkspace {
            folder: data.path().to_string_lossy().into_owned(),
        };
        assert!(sessions.cleanup_folder(&outside).is_err());
        assert!(data.path().exists());
    }
}

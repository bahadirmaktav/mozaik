//! Programs Mozaik starts for its own work: on Windows they get a console without a window,
//! so no console window opens beside Mozaik. Their own children share that hidden console.

use std::process::Command;

pub(crate) trait NoWindow {
    /// Starts the program without a console window (Windows); elsewhere nothing changes.
    fn no_window(&mut self) -> &mut Self;
}

impl NoWindow for Command {
    fn no_window(&mut self) -> &mut Self {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            self.creation_flags(CREATE_NO_WINDOW);
        }
        self
    }
}

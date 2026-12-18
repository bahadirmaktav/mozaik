//! What every agent is told beside its task: to decide itself, and what Mozaik does with its work.

macro_rules! decide_rules {
    () => {
        "where something is unclear, make the most reasonable choice and continue. Finish the \
         task in this turn, then list the assumptions you made, briefly, so the user can \
         correct them when reviewing. "
    };
}
/// The agent writes the turn's commit message, which Mozaik commits with (`commit_message`).
macro_rules! work_rules {
    () => {
        concat!(
            decide_rules!(),
            "Do not run git add, git commit, git push or change branches: when the turn \
             ends, Mozaik commits your changes to the task branch with the message you write. End your \
             final answer with that commit message in a fenced code block whose info string is \
             `commit`. Write it in English, following Conventional Commits 1.0.0: a first line \
             `<type>(<optional scope>): <summary>` with type feat, fix, docs, style, refactor, perf, \
             test, build, ci, chore or revert, the summary in the imperative mood, lowercase, without \
             a final period, the whole line at most 72 characters; then, if useful, a blank line and a \
             short body saying what changed and why. Mozaik adds the issue key footer itself."
        )
    };
}
macro_rules! terminal_rules {
    () => {
        "You run in a terminal inside Mozaik's task board. The user may be watching and can write to \
         you at any time, but is often away: do not stop to ask questions or wait for a confirmation; "
    };
}
/// For the background turn that writes the JIRA report.
pub const AUTONOMY: &str = concat!(
    "You run inside Mozaik's task board, in the background, without a terminal. Do not ask the \
     user questions and do not wait for an answer or a confirmation: ",
    work_rules!()
);
/// For the agent in its terminal: the user may watch and write, but is often not there.
pub const TERMINAL_AUTONOMY: &str = concat!(terminal_rules!(), work_rules!());
/// The same for work without a repository: no Git, the files are the result.
pub const FOLDER_AUTONOMY: &str = concat!(
    terminal_rules!(),
    decide_rules!(),
    "The working folder is this task's own folder, not a Git repository. Put every file the task \
     produces in it and name those files in your final answer."
);

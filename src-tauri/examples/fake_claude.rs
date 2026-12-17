//! A stand-in for Claude Code's CLI, to try Tasks without an agent or its cost. Development
//! only: `scripts/tasks-sandbox.mjs` puts it on PATH as `claude`. It writes the conversation
//! file Mozaik follows (`<config>/projects/*/<id>.jsonl`), changes one file a turn and ends
//! its answer with a commit message. A word in the prompt chooses another end:
//!
//! - `nocommit`: no commit message, so Mozaik asks for it
//! - `fail`: the turn fails
//! - `interrupt`: the user stopped the turn
//! - `slow`: the turn takes a minute
//! - `exit` (typed alone): the agent is left
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{BufRead, Write},
    path::{Path, PathBuf},
    time::Duration,
};

fn add(file: &Path, line: &Value) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(file)
        .unwrap();
    writeln!(file, "{line}").unwrap();
}

fn turn(file: &Path, prompt: &str) {
    let has = |word: &str| {
        prompt
            .split(|c: char| !c.is_alphanumeric())
            .any(|found| found == word)
    };
    let said = |text: &str| {
        println!("\r\n{text}\r");
        add(
            file,
            &json!({"type":"assistant","message":{"content":[{"type":"text","text":text}]}}),
        );
    };
    add(file, &json!({"type":"user","message":{"content":prompt}}));
    if prompt.contains("Your answer has no commit message") {
        std::thread::sleep(Duration::from_secs(2));
        said("```commit\nfeat(sandbox): add the asked for message\n```");
    } else {
        said("I look at the task and change notes.md.");
        std::thread::sleep(Duration::from_secs(if has("slow") { 60 } else { 5 }));
        if has("fail") {
            add(
                file,
                &json!({"type":"assistant","isApiErrorMessage":true,"message":{"content":[]}}),
            );
            println!("\r\nAPI error\r");
            return;
        }
        let mut notes = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open("notes.md")
            .unwrap();
        let first = prompt.lines().next().unwrap_or_default();
        writeln!(notes, "- {first}").unwrap();
        if has("interrupt") {
            add(
                file,
                &json!({"type":"user","message":{"content":"[Request interrupted by user]"}}),
            );
            println!("\r\nInterrupted\r");
            return;
        }
        if has("nocommit") {
            said("Done. notes.md has a new line.");
        } else {
            said(
                "Done. notes.md has a new line.\n\n```commit\nfeat(sandbox): add a line to the notes\n```",
            );
        }
    }
    add(file, &json!({"type":"system","subtype":"turn_duration"}));
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let after = |name: &str| {
        args.iter()
            .position(|arg| arg == name)
            .and_then(|at| args.get(at + 1))
            .cloned()
    };
    // The JIRA report: one structured turn without a terminal.
    if args.iter().any(|arg| arg == "stream-json") {
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).unwrap();
        std::thread::sleep(Duration::from_secs(4));
        let report = "Sandbox işi tamamlandı, notlara bir satır eklendi.\n\nh3. Değişiklikler\n* {{notes.md}} dosyasına satır eklendi.";
        println!(
            "{}",
            json!({"type":"result","subtype":"success","result":report})
        );
        return;
    }
    let Some(conversation) = after("--session-id").or_else(|| after("--resume")) else {
        eprintln!("The sandbox's claude only runs a Mozaik task");
        std::process::exit(2);
    };
    let home = PathBuf::from(env::var_os("CLAUDE_CONFIG_DIR").expect("CLAUDE_CONFIG_DIR"));
    let file = home
        .join("projects/sandbox")
        .join(format!("{conversation}.jsonl"));
    println!("Sandbox agent. Words: nocommit, fail, interrupt, slow, exit\r");
    if let Some(prompt) = after("--") {
        turn(&file, &prompt);
    }
    print!("\r\n> ");
    std::io::stdout().flush().unwrap();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        // The marks of a bracketed paste.
        let line = line.replace("\x1b[200~", "").replace("\x1b[201~", "");
        match line.trim() {
            "" => {}
            "exit" => break,
            prompt => turn(&file, prompt),
        }
        print!("\r\n> ");
        std::io::stdout().flush().unwrap();
    }
}

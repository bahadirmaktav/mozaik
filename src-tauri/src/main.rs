// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `ssh` asking a question of a Remote - SSH connection (decision 058).
    if std::env::var_os("MOZAIK_ASKPASS").is_some() {
        std::process::exit(mozaik_lib::askpass());
    }
    if std::env::args().any(|argument| argument == "--mcp") {
        if let Err(error) = mozaik_lib::mcp::serve() {
            eprintln!("mozaik-mcp: {error}");
            std::process::exit(1);
        }
    } else {
        mozaik_lib::run()
    }
}

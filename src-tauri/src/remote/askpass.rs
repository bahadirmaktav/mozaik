//! `ssh`'s questions (host key, password, passphrase, one-time code) asked in Mozaik, as VS
//! Code's Remote - SSH asks them (decision 058). `SSH_ASKPASS` names Mozaik's own program; in
//! that mode (`MOZAIK_ASKPASS` set) it hands the prompt to the running Mozaik over a loopback
//! connection that exists only while one `ssh` runs, guarded by a random token, and prints
//! the answer. Nothing is stored.
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    path::PathBuf,
    process::Command,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

/// Answers a prompt, `secret` when it asks for a password or code; `None` cancels.
pub type Ask = Arc<dyn Fn(&str, bool) -> Option<String> + Send + Sync>;

/// A prompt that asks for something to keep hidden while typed.
pub fn secret(prompt: &str) -> bool {
    let prompt = prompt.to_lowercase();
    !prompt.contains("(yes/no")
        && ["password", "passphrase", "pin", "code", "token", "otp"]
            .iter()
            .any(|word| prompt.contains(word))
}

/// The listener of one `ssh` run; it stops when dropped.
pub struct Askpass {
    program: PathBuf,
    port: u16,
    token: String,
    stop: Arc<AtomicBool>,
}

impl Askpass {
    /// Listens on a free loopback port; `program` is what `SSH_ASKPASS` runs.
    pub fn start(program: PathBuf, ask: Ask) -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let token = uuid::Uuid::new_v4().simple().to_string();
        let stop = Arc::new(AtomicBool::new(false));
        let (expected, stopped) = (token.clone(), stop.clone());
        std::thread::spawn(move || {
            while !stopped.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let _ = answer(stream, &expected, &ask);
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => return,
                }
            }
        });
        Ok(Self {
            program,
            port,
            token,
            stop,
        })
    }

    /// Lets `command` (an `ssh`) ask through this listener, and only through it.
    pub fn apply(&self, command: &mut Command) {
        command
            .env("SSH_ASKPASS", &self.program)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env("DISPLAY", ":0")
            .env("MOZAIK_ASKPASS", format!("{}:{}", self.port, self.token));
    }
}

impl Drop for Askpass {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

fn answer(stream: TcpStream, token: &str, ask: &Ask) -> std::io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut first = String::new();
    reader.read_line(&mut first)?;
    if first.trim_end() != token {
        return stream.shutdown(Shutdown::Both);
    }
    let mut prompt = String::new();
    reader.take(4096).read_to_string(&mut prompt)?;
    let prompt = prompt.trim().to_owned();
    let mut stream = stream;
    match ask(&prompt, secret(&prompt)) {
        Some(answer) => stream.write_all(format!("+{answer}\n").as_bytes()),
        None => stream.write_all(b"-\n"),
    }
}

/// The program's askpass mode: `MOZAIK_ASKPASS` is `<port>:<token>` and the prompt is the
/// first argument. The answer goes to standard output; a cancel exits with 1.
pub fn client() -> i32 {
    let run = || -> Option<String> {
        let spec = std::env::var("MOZAIK_ASKPASS").ok()?;
        let (port, token) = spec.split_once(':')?;
        let prompt = std::env::args().nth(1).unwrap_or_default();
        let mut stream = TcpStream::connect(("127.0.0.1", port.parse::<u16>().ok()?)).ok()?;
        stream
            .write_all(format!("{token}\n{prompt}").as_bytes())
            .ok()?;
        stream.shutdown(Shutdown::Write).ok()?;
        let mut reply = String::new();
        BufReader::new(stream).read_line(&mut reply).ok()?;
        reply
            .strip_prefix('+')
            .map(|a| a.trim_end_matches(['\r', '\n']).to_owned())
    };
    match run() {
        Some(answer) => {
            println!("{answer}");
            0
        }
        None => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompts_reach_the_answerer_only_with_the_token() {
        let ask: Ask = Arc::new(|prompt, secret| Some(format!("{prompt}|{secret}")));
        let pass = Askpass::start(PathBuf::new(), ask).unwrap();
        let talk = |token: &str, prompt: &str| {
            let mut stream = TcpStream::connect(("127.0.0.1", pass.port)).unwrap();
            stream
                .write_all(format!("{token}\n{prompt}").as_bytes())
                .unwrap();
            stream.shutdown(Shutdown::Write).unwrap();
            let mut reply = String::new();
            let _ = BufReader::new(stream).read_line(&mut reply);
            reply
        };
        assert_eq!(
            talk(&pass.token, "me@box's password: "),
            "+me@box's password:|true\n"
        );
        assert_eq!(
            talk(
                &pass.token,
                "Are you sure you want to continue connecting (yes/no/[fingerprint])?"
            ),
            "+Are you sure you want to continue connecting (yes/no/[fingerprint])?|false\n"
        );
        assert_eq!(talk("wrong", "password"), "");
    }
}

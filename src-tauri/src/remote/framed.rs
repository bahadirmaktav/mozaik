//! A program on a target that speaks `Content-Length` framed JSON on stdio (GDB's DAP,
//! clangd's LSP), with the same events as a local one (`ide/lsp.rs`). Each message is
//! rewritten on its way: the callers give the translation of the target's paths.
use super::Target;
use crate::ide::lsp::{LspEvent, frame, read_message};
use mozaik_remote::{client::Event, message::Program};
use serde_json::Value;
use std::{
    io::{self, BufReader, Read},
    sync::{Arc, mpsc},
};

/// The stream of a process's output chunks, read as one stream by `read_message`.
struct Chunks {
    received: mpsc::Receiver<Vec<u8>>,
    rest: Vec<u8>,
}
impl Read for Chunks {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if self.rest.is_empty() {
            match self.received.recv() {
                Ok(chunk) => self.rest = chunk,
                Err(_) => return Ok(0),
            }
        }
        let n = buffer.len().min(self.rest.len());
        buffer[..n].copy_from_slice(&self.rest[..n]);
        self.rest.drain(..n);
        Ok(n)
    }
}

/// Rewrites a message's JSON with `change`; text that is not JSON passes as it is.
pub fn rewrite(message: &str, change: impl Fn(&mut Value)) -> String {
    match serde_json::from_str::<Value>(message) {
        Ok(mut value) => {
            change(&mut value);
            value.to_string()
        }
        Err(_) => message.to_owned(),
    }
}

pub struct Framed {
    pub target: Arc<Target>,
    pub process: u64,
}

impl Framed {
    /// Starts `program` in `cwd`; its messages, rewritten by `incoming`, and its exit go to
    /// `sink`, after `ended` ran.
    pub fn start(
        target: Arc<Target>,
        program: Program,
        cwd: &str,
        incoming: impl Fn(&str) -> String + Send + 'static,
        ended: impl FnOnce() + Send + 'static,
        sink: impl Fn(LspEvent) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        // Events go through this thread: acks may not wait on the reader thread.
        let (events, received) = mpsc::channel::<Event>();
        let (process, _) = target
            .connection
            .spawn(program, cwd, None, move |event| drop(events.send(event)))?;
        let (chunks, stream) = mpsc::channel();
        let sink = Arc::new(sink);
        let messages = sink.clone();
        let reader = std::thread::spawn(move || {
            let mut reader = BufReader::new(Chunks {
                received: stream,
                rest: Vec::new(),
            });
            while let Ok(Some(data)) = read_message(&mut reader) {
                messages(LspEvent::Message {
                    data: incoming(&data),
                });
            }
        });
        let connection = target.clone();
        std::thread::spawn(move || {
            let mut log = String::new();
            let code = loop {
                match received.recv() {
                    Ok(Event::Output(bytes)) => {
                        let size = bytes.len() as u64;
                        let _ = chunks.send(bytes);
                        let _ = connection.connection.ack(process, size);
                    }
                    Ok(Event::Stderr(bytes)) => {
                        // The program's last messages, for a failed start.
                        log.push_str(&String::from_utf8_lossy(&bytes));
                        if log.len() > 8192 {
                            log = log.split_off(log.len() - 8192);
                        }
                        let _ = connection.connection.ack(process, bytes.len() as u64);
                    }
                    Ok(Event::Exited { code, .. }) => break code,
                    Err(_) => break None,
                }
            };
            drop(chunks);
            let _ = reader.join();
            ended();
            sink(LspEvent::Exit { code, log });
        });
        Ok(Self { target, process })
    }

    pub fn send(&self, message: &str) -> Result<(), String> {
        self.target.connection.input(self.process, &frame(message))
    }

    pub fn kill(&self) {
        let _ = self.target.connection.kill(self.process);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_read_as_one_stream_of_messages() {
        let (send, received) = mpsc::channel();
        let message = frame(r#"{"seq":1}"#);
        let (a, b) = message.split_at(7);
        send.send(a.to_vec()).unwrap();
        send.send(b.to_vec()).unwrap();
        drop(send);
        let mut reader = BufReader::new(Chunks {
            received,
            rest: Vec::new(),
        });
        assert_eq!(read_message(&mut reader).unwrap().unwrap(), r#"{"seq":1}"#);
        assert_eq!(read_message(&mut reader).unwrap(), None);
    }
}

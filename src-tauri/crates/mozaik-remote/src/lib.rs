//! Mozaik's remote agent (decision 058): the protocol, the agent that runs on a Linux
//! container or SSH host, and the client Mozaik connects with. The transport is only the
//! command that starts the agent (`docker exec -i`, `ssh`); this crate never chooses one.
pub mod agent;
pub mod client;
pub mod frame;
pub mod message;
pub mod process;
pub mod watch;

import { Channel, isTauri } from "@tauri-apps/api/core";
import { native } from "./native";

/** A running container, as `docker ps` lists it. */
export interface Container {
  id: string;
  name: string;
  image: string;
  status: string;
}
export type Attached =
  | { status: "needsAgent" }
  | { status: "connected"; target: string; label: string; folder: string };

/** What Open Folder in Container would do (`devcontainer.json`), to show and confirm. */
export interface DevPlan {
  name: string;
  config: string;
  /** The config's digest: a confirmed plan runs only while the file is unchanged. */
  digest: string;
  risky: string[];
  ignored: string[];
  postCreate: string | null;
  postStart: string | null;
  existing: { running: boolean; current: boolean } | null;
}
export interface DevUp {
  container: string;
  created: boolean;
  started: boolean;
  workspace: string;
}
const lines = (onText: (text: string) => void) => {
  if (!isTauri()) return null;
  const events = new Channel<{ kind: "output"; text: string }>();
  events.onmessage = (event) => onText(event.text);
  return events;
};

/**
 * Typed adapter for the remote target commands (`docs/decisions/058-remote-targets.md`).
 * Mutable so browser tests can substitute a fake target.
 */
export const remoteBackend = {
  containers: () => native<Container[]>("remote_containers"),
  /** Connects to the container's agent; `needsAgent` when it must be copied first. */
  attach: (container: string) =>
    native<Attached>("remote_attach", { container }),
  /** Copies Mozaik's agent into the container; only after the user confirmed it. */
  install: (container: string) => native<void>("remote_install", { container }),
  targets: () => native<{ target: string; label: string }[]>("remote_targets"),
  disconnect: (target: string) => native<void>("remote_disconnect", { target }),
  devPlan: (root: string) => native<DevPlan>("devcontainer_plan", { root }),
  /** The hosts of `~/.ssh/config`. */
  sshHosts: () => native<string[]>("remote_ssh_hosts"),
  /** Connects over SSH; `needsAgent` unless `install` (the user confirmed the copy). */
  sshAttach: (host: string, install: boolean) =>
    native<Attached>("remote_ssh_attach", { host, install }),
  /** The agent was not to be copied: the connection waiting for that answer ends. */
  sshCancel: (host: string) => native<void>("remote_ssh_cancel", { host }),
  /** The answer to an `ssh` question; null cancels it. */
  askpassAnswer: (id: string, answer: string | null) =>
    native<void>("remote_askpass_answer", { id, answer }),
  /** Builds and starts the project's container (or starts the one made before). */
  devUp: (
    root: string,
    digest: string,
    rebuild: boolean,
    onText: (text: string) => void,
  ) =>
    native<DevUp>("devcontainer_up", {
      root,
      digest,
      rebuild,
      events: lines(onText),
    }),
  /** Runs the confirmed `postCreateCommand` or `postStartCommand`; its exit code. */
  devCommand: (
    root: string,
    digest: string,
    container: string,
    which: "postCreate" | "postStart",
    onText: (text: string) => void,
  ) =>
    native<number | null>("devcontainer_command", {
      root,
      digest,
      container,
      which,
      events: lines(onText),
    }),
};

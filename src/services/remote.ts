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
};

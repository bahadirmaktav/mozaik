/**
 * Dev Containers (`docs/decisions/058-remote-targets.md`): a folder in a running Linux
 * container opens as an IDE project through Mozaik's agent. Its root and files are
 * `mozaik-remote://` paths; the file commands send them to the agent. Nothing connects on its
 * own, and a connection no open project uses is closed.
 */
import { remoteBackend, type Container } from "../../services/remote";
import { fileSystem } from "../../services/filesystem";
import { isRemote, REMOTE, remoteTarget } from "../../lib/paths";
import { allProjects, subscribe } from "./project/projects";
import { host, message } from "./editor/editors";
import { busy } from "./features";

/** Labels of the connected targets (`Container: app-dev`), by target id. */
const labels = new Map<string, string>();
/** Targets connected for a project that is not open yet (folder choice, IDE opening). */
const attaching = new Set<string>();

const usedTargets = () =>
  new Set(
    allProjects()
      .map((p) => p.root)
      .filter(isRemote)
      .map((root) => remoteTarget(root!)),
  );

/** The target's label for a remote project, or null for a local one. */
export function remoteLabel(root: string | null) {
  if (!isRemote(root)) return null;
  const target = remoteTarget(root!);
  return labels.get(target) ?? target;
}

busy.set("devContainers", () =>
  usedTargets().size
    ? "Close the projects open in a container to turn it off."
    : null,
);

/** Disconnects the targets no project uses and none is opening; their agents exit. */
function release() {
  const used = usedTargets();
  for (const target of used) attaching.delete(target);
  for (const target of [...labels.keys()])
    if (!used.has(target) && !attaching.has(target)) {
      labels.delete(target);
      void remoteBackend.disconnect(target).catch(() => {});
    }
}
subscribe(release);

/** The IDE for a chosen folder did not open: its connection need not wait for it. */
export function abandon(folder: string) {
  attaching.delete(remoteTarget(folder));
  release();
}

/** Walks the target's folders in the palette, from `start`; the chosen folder or null. */
async function chooseFolder(target: string, start: string) {
  const OPEN = "\0open"; // never a path: those start with the scheme
  const UP = "\0up";
  let folder = `${REMOTE}${target}${start}`;
  for (;;) {
    const listing = await fileSystem.list(folder, true);
    folder = listing.directory;
    const shown = folder.slice(REMOTE.length + target.length) || "/";
    const folders = listing.entries.filter(
      (e) => e.kind === "directory" || e.targetKind === "directory",
    );
    const picked = await host().pick(`${labels.get(target)}: ${shown}`, [
      { id: OPEN, label: "Open This Folder", detail: shown },
      ...(listing.parent
        ? [{ id: UP, label: "..", detail: "the folder above" }]
        : []),
      ...folders.map((e) => ({ id: e.path, label: e.name })),
    ]);
    if (picked === null) return null;
    if (picked === OPEN) return folder;
    folder = picked === UP ? listing.parent! : picked;
  }
}

async function connect(container: Container) {
  let attached = await remoteBackend.attach(container.id);
  if (attached.status === "needsAgent") {
    const answer = await host().ask(
      "Dev Containers",
      `Mozaik's remote agent is not in ${container.name} yet. Copy it to /tmp/.mozaik-server in the container? It runs only while a project of that container is open.`,
      ["Copy Agent", "Cancel"],
    );
    if (answer !== "Copy Agent") return null;
    await remoteBackend.install(container.id);
    attached = await remoteBackend.attach(container.id);
  }
  if (attached.status !== "connected")
    throw new Error("The remote agent did not start after it was copied");
  labels.set(attached.target, attached.label);
  return attached;
}

/**
 * Dev Containers: Attach to Running Container…: a container, its agent and a folder in it.
 * Answers the folder to open as a new IDE, or null when cancelled or when the container's
 * projects were only reconnected.
 */
export async function attachContainer() {
  try {
    const containers = await remoteBackend.containers();
    if (!containers.length) {
      host().report("No container is running. Start one with Docker first.");
      return null;
    }
    const id = await host().pick(
      "Attach to Running Container",
      containers.map((c) => ({
        id: c.id,
        label: c.name,
        detail: `${c.image} · ${c.status}`,
      })),
    );
    const container = containers.find((c) => c.id === id);
    if (!container) return null;
    const attached = await connect(container);
    if (!attached) return null;
    // A container whose projects are still open: they work again, nothing new opens.
    if (usedTargets().has(attached.target)) {
      host().report(`Reconnected to ${attached.label}`);
      return null;
    }
    attaching.add(attached.target);
    const folder = await chooseFolder(attached.target, attached.folder);
    // Kept until the new IDE uses it (or `abandon`); a cancelled choice closes it.
    if (!folder) attaching.delete(attached.target);
    return folder;
  } catch (error) {
    host().report(`Dev Containers: ${message(error)}`);
    for (const target of labels.keys())
      if (!usedTargets().has(target)) attaching.delete(target);
    return null;
  } finally {
    release();
  }
}

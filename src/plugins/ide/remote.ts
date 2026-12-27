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
import { appendOutput } from "./channels";
import { activeProject } from "./build/cmake";
import { busy } from "./features";
import { askText } from "../../components/askText";
import { askChoice } from "../../components/askChoice";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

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

// A feature with open projects is turned off only after they are closed.
const held = (prefix: string, what: string) => () =>
  [...usedTargets()].some((t) => t.startsWith(prefix))
    ? `Close the projects open ${what} to turn it off.`
    : null;
busy.set("devContainers", held("container-", "in a container"));
busy.set("remoteSsh", held("ssh-", "over SSH"));

// `ssh`'s questions (host key, password, code) are asked in the palette's place.
if (isTauri())
  void listen<{ id: string; prompt: string; secret: boolean }>(
    "remote-askpass",
    ({ payload }) =>
      void answerSsh(payload.prompt, payload.secret).then((answer) =>
        remoteBackend.askpassAnswer(payload.id, answer),
      ),
  );

/**
 * One of `ssh`'s questions. A yes/no one (a host seen for the first time, with its key's
 * fingerprint) is shown whole in a dialog; a password or code is typed, hidden.
 */
export async function answerSsh(prompt: string, secret: boolean) {
  const question = prompt.trim();
  // A yes/no question (a host seen for the first time, with its key's fingerprint): whole,
  // with its answers as buttons.
  if (/\(yes\/no/i.test(question)) {
    const choice = await askChoice(
      "Remote - SSH: new host",
      `${question.replace(/\s*\(yes\/no[^)]*\)\??\s*$/i, "?")}`
        .replace(/\.\s+/g, ".\n")
        .trim(),
      [
        {
          id: "yes",
          label: "Yes, connect",
          detail: "only if this is the host you expect; ssh remembers its key",
        },
        { id: "no", label: "No" },
      ],
    );
    return choice === "yes" ? "yes" : "no";
  }
  // A password, passphrase or code: the question above the field, the answer typed.
  return askText({
    title: "Remote - SSH: type the answer and press Enter",
    message: question,
    placeholder: secret
      ? "Remote - SSH: password (typed hidden)"
      : "Remote - SSH",
    action: "Send",
    secret,
  });
}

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

/**
 * Dev Containers: (Rebuild and) Open Folder in Container: the active local project's
 * `devcontainer.json` becomes a container (risky options and lifecycle commands confirmed),
 * then its workspace folder is answered to open as a new IDE beside the local one.
 */
export async function openInContainer(rebuild: boolean) {
  const root = activeProject()?.root ?? null;
  if (!root || isRemote(root)) {
    host().report("Open a local project with a devcontainer.json first.");
    return null;
  }
  const say = (text: string) => appendOutput("Dev Containers", text);
  try {
    const plan = await remoteBackend.devPlan(root);
    if (plan.existing && !plan.existing.current && !rebuild)
      host().report(
        "The container was made from an earlier devcontainer.json; Rebuild uses the current one.",
      );
    if (
      plan.risky.length &&
      (await host().ask(
        "Dev Containers",
        `${plan.config} gives the container power over this computer:\n\n${plan.risky.join("\n")}\n\nStart it with these options?`,
        ["Start Container", "Cancel"],
      )) !== "Start Container"
    )
      return null;
    if (
      rebuild &&
      plan.existing &&
      (await host().ask(
        "Rebuild Container",
        `Remove the container of ${plan.name} and create it again? The project folder is kept; changes made elsewhere in the container are lost.`,
        ["Rebuild", "Cancel"],
      )) !== "Rebuild"
    )
      return null;
    host().showPanel(root, "output", "Dev Containers");
    const up = await remoteBackend.devUp(root, plan.digest, rebuild, say);
    const lifecycle = [
      ...(up.created ? (["postCreate"] as const) : []),
      ...(up.started ? (["postStart"] as const) : []),
    ];
    for (const which of lifecycle) {
      const text = which === "postCreate" ? plan.postCreate : plan.postStart;
      if (!text) continue;
      const answer = await host().ask(
        `Run ${which}Command`,
        `devcontainer.json asks to run this in the container:\n\n${text}`,
        ["Run", "Skip"],
      );
      if (answer === "Run")
        await remoteBackend.devCommand(
          root,
          plan.digest,
          up.container,
          which,
          say,
        );
    }
    const attached = await connect({
      id: up.container,
      name: plan.name,
      image: "",
      status: "",
    });
    if (!attached) return null;
    if (usedTargets().has(attached.target)) {
      host().report(`Reconnected to ${attached.label}`);
      return null;
    }
    // Kept until the new IDE uses it (or `abandon`).
    attaching.add(attached.target);
    return `${REMOTE}${attached.target}${up.workspace}`;
  } catch (error) {
    host().report(`Dev Containers: ${message(error)}`);
    return null;
  } finally {
    release();
  }
}

/**
 * Remote-SSH: Connect to Host…: a host of `~/.ssh/config` or one typed, Mozaik's agent there
 * (copied after confirmation) and a folder on it, answered to open as a new IDE.
 */
export async function connectSsh() {
  try {
    // One field, as VS Code's: type a host, or click one of ~/.ssh/config's below it.
    const hosts = await remoteBackend.sshHosts();
    const spec = (
      await askText({
        title: "Connect to Host",
        placeholder: "user@host[:port] or an ssh_config host",
        action: "Connect",
        existing: hosts,
        existingCaption: "~/.ssh/config",
      })
    )?.trim();
    if (!spec) return null;
    host().report(`Connecting to ${spec}…`);
    let attached = await remoteBackend.sshAttach(spec, false);
    if (attached.status === "needsAgent") {
      const answer = await askChoice(
        "Remote - SSH",
        `Mozaik's remote agent is not on ${spec} yet. Copy it to ~/.mozaik-server there?\nIt runs only while a project of that host is open.`,
        [
          { id: "copy", label: "Copy Agent", detail: "about 2.5 MB" },
          { id: "cancel", label: "Cancel" },
        ],
      );
      if (answer !== "copy") {
        void remoteBackend.sshCancel(spec).catch(() => {});
        return null;
      }
      attached = await remoteBackend.sshAttach(spec, true);
    }
    if (attached.status !== "connected")
      throw new Error("The remote agent did not start after it was copied");
    labels.set(attached.target, attached.label);
    if (usedTargets().has(attached.target)) {
      host().report(`Reconnected to ${attached.label}`);
      return null;
    }
    attaching.add(attached.target);
    const folder = await chooseFolder(attached.target, attached.folder);
    if (!folder) attaching.delete(attached.target);
    return folder;
  } catch (error) {
    host().report(`Remote - SSH: ${message(error)}`);
    for (const target of labels.keys())
      if (!usedTargets().has(target)) attaching.delete(target);
    return null;
  } finally {
    release();
  }
}

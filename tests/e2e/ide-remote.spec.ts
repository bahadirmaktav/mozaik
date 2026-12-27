import { test, expect, type Page } from "@playwright/test";
import { start, fake, tree, code, openFile, openProject } from "./ide-support";

// Dev Containers (decision 058) with a fake container: the palette flow, the agent's copy
// after confirmation, the folder walk and a remote file opened through the same document
// commands. Docker, the agent and its protocol are covered by the Rust tests.
const ROOT = "mozaik-remote://container-0123456789ab";

async function fakeContainer(page: Page) {
  await page.evaluate(async (root) => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const remote = (await import(loaded("/src/services/remote.ts")))
      .remoteBackend;
    const ide = (await import(loaded("/src/services/ide.ts"))).ideBackend;
    const state = (window as any).__ide;
    state.folders.add(`${root}/`);
    state.folders.add(`${root}/work`);
    state.folders.add(`${root}/work/src`);
    state.write(`${root}/work/src/main.c`, "int main(void) { return 0; }\n");
    const calls: string[] = [];
    let installed = false;
    Object.assign(state, { remoteCalls: calls });
    remote.containers = async () => [
      {
        id: "0123456789abcdef",
        name: "app-dev",
        image: "gcc:15",
        status: "Up 2 minutes",
      },
    ];
    remote.attach = async (id: string) => {
      calls.push(`attach ${id}`);
      return installed
        ? {
            status: "connected",
            target: "container-0123456789ab",
            label: "Container: app-dev",
            folder: "/work",
          }
        : { status: "needsAgent" };
    };
    remote.install = async (id: string) => {
      calls.push(`install ${id}`);
      installed = true;
    };
    remote.disconnect = async (target: string) =>
      void calls.push(`disconnect ${target}`);
    const open = ide.open;
    ide.open = async (path: string | null) =>
      path?.startsWith("mozaik-remote://")
        ? {
            root: path,
            name: path.slice(path.lastIndexOf("/") + 1),
            settings: {
              formatOnSave: false,
              tabSize: 4,
              insertSpaces: true,
              exclude: [],
            },
          }
        : open(path);
  }, ROOT);
}

async function palette(page: Page, label: string) {
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type(label);
  await page
    .getByRole("dialog", { name: "Command palette" })
    .getByRole("option", { name: label, exact: true })
    .click();
}

test("a running container's folder opens as an IDE after the agent is copied", async ({
  page,
}) => {
  await start(page);
  await fakeContainer(page);
  await palette(page, "Dev Containers: Attach to Running Container…");
  await page.getByRole("option", { name: /^app-dev/ }).click();
  // Nothing is copied into the container without the user's yes.
  await page.getByRole("button", { name: "Copy Agent" }).click();
  await page.getByRole("option", { name: /^Open This Folder/ }).click();

  await expect(
    tree(page).getByRole("treeitem", { name: /^src/ }),
  ).toBeVisible();
  await openFile(page, "src", "main.c");
  // Read through the remote path (saving needs the desktop app's save_file; the Rust
  // container test covers it).
  await expect(code(page, "main.c")).toContainText("int main(void)");
  expect(await fake(page).then((f) => f.remoteCalls)).toEqual([
    "attach 0123456789abcdef",
    "install 0123456789abcdef",
    "attach 0123456789abcdef",
  ]);
});

test("a cancelled folder choice closes the container's connection", async ({
  page,
}) => {
  await start(page);
  await fakeContainer(page);
  await page.evaluate(() => ((window as any).__ide.remoteCalls.length = 0));
  await palette(page, "Dev Containers: Attach to Running Container…");
  await page.getByRole("option", { name: /^app-dev/ }).click();
  await page.getByRole("button", { name: "Copy Agent" }).click();
  await expect(
    page.getByRole("option", { name: /^Open This Folder/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect
    .poll(() => fake(page).then((f) => f.remoteCalls))
    .toContain("disconnect container-0123456789ab");
  await expect(tree(page)).toHaveCount(0);
});

test("Open Folder in Container confirms risky options and postCreateCommand", async ({
  page,
}) => {
  await start(page);
  await openProject(page);
  await fakeContainer(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const remote = (await import(loaded("/src/services/remote.ts")))
      .remoteBackend;
    const calls = (window as any).__ide.remoteCalls as string[];
    remote.devPlan = async () => ({
      name: "App",
      config: "/proj/.devcontainer/devcontainer.json",
      digest: "d1",
      risky: ["--privileged"],
      ignored: [],
      postCreate: "make setup",
      postStart: null,
      existing: null,
    });
    remote.devUp = async (_root: string, digest: string) => {
      calls.push(`up ${digest}`);
      return {
        container: "0123456789abcdef",
        created: true,
        started: true,
        workspace: "/work",
      };
    };
    remote.devCommand = async (
      _root: string,
      _digest: string,
      _container: string,
      which: string,
    ) => {
      calls.push(`run ${which}`);
      return 0;
    };
  });
  await palette(page, "Dev Containers: Open Folder in Container");
  await expect(page.getByText("--privileged")).toBeVisible();
  await page.getByRole("button", { name: "Start Container" }).click();
  await expect(page.getByText("make setup")).toBeVisible();
  await page
    .getByRole("dialog")
    .filter({ hasText: "make setup" })
    .getByRole("button", { name: "Run", exact: true })
    .click();
  await page.getByRole("button", { name: "Copy Agent" }).click();
  await expect(
    page
      .getByRole("tree", { name: "Project files" })
      .getByRole("treeitem", { name: /^src/ }),
  ).toHaveCount(2);
  expect(await fake(page).then((f) => f.remoteCalls)).toEqual([
    "up d1",
    "run postCreate",
    "attach 0123456789abcdef",
    "install 0123456789abcdef",
    "attach 0123456789abcdef",
  ]);
});

test("Remote-SSH connects to a typed host after the agent is copied", async ({
  page,
}) => {
  await start(page);
  await fakeContainer(page);
  await page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const remote = (await import(loaded("/src/services/remote.ts")))
      .remoteBackend;
    const calls = (window as any).__ide.remoteCalls as string[];
    remote.sshHosts = async () => ["build-box"];
    remote.sshAttach = async (host: string, install: boolean) => {
      calls.push(`ssh ${host} ${install}`);
      return install
        ? {
            status: "connected",
            target: "container-0123456789ab",
            label: `SSH: ${host}`,
            folder: "/work",
          }
        : { status: "needsAgent" };
    };
  });
  await palette(page, "Remote-SSH: Connect to Host…");
  // ~/.ssh/config's hosts are listed under the field; a typed host is taken as it is.
  await expect(page.getByText("build-box")).toBeVisible();
  await page
    .getByRole("textbox", { name: "user@host[:port] or an ssh_config host" })
    .fill("dev@box:2222");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/not on dev@box:2222 yet/)).toBeVisible();
  await page.getByRole("option", { name: /^Copy Agent/ }).click();
  await page.getByRole("option", { name: /^Open This Folder/ }).click();
  await expect(
    tree(page).getByRole("treeitem", { name: /^src/ }),
  ).toBeVisible();
  expect(await fake(page).then((f) => f.remoteCalls)).toEqual([
    "ssh dev@box:2222 false",
    "ssh dev@box:2222 true",
  ]);
  // ssh's questions: the new host's whole text with Yes/No, the password above its field.
  const ask = (prompt: string, secret: boolean) =>
    page.evaluate(
      async ([prompt, secret]) => {
        const loaded = (path: string) =>
          performance
            .getEntriesByType("resource")
            .map((e) => e.name)
            .find((url) => new URL(url).pathname === path) ?? path;
        const { answerSsh } = await import(
          loaded("/src/plugins/ide/remote.ts")
        );
        (window as any).__answer = answerSsh(prompt, secret);
      },
      [prompt, secret] as const,
    );
  const answer = () => page.evaluate(() => (window as any).__answer);
  await ask(
    "The authenticity of host '[127.0.0.1]:2222 ([127.0.0.1]:2222)' can't be established.\nED25519 key fingerprint is SHA256:abcdef.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ",
    false,
  );
  await expect(page.getByText("SHA256:abcdef", { exact: false })).toBeVisible();
  await expect(page.getByText(/can't be established/)).toBeVisible();
  await page.getByRole("option", { name: /^Yes, connect/ }).click();
  expect(await answer()).toBe("yes");
  await ask("dev@127.0.0.1's password: ", true);
  await expect(page.getByText("dev@127.0.0.1's password:")).toBeVisible();
  const field = page.getByRole("textbox", {
    name: "Remote - SSH: password (typed hidden)",
  });
  await expect(field).toHaveAttribute("type", "password");
  await field.fill("secret");
  await page.keyboard.press("Enter");
  expect(await answer()).toBe("secret");
});

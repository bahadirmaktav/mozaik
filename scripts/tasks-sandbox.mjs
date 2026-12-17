// Runs Mozaik with everything Tasks needs to be tried without a real agent, JIRA or your own
// data: a fake `claude` (src-tauri/examples/fake_claude.rs, which names the words that change
// how its turn ends), the JIRA mock, a demo Git repository and an app identifier of its own.
// Development only.
//
//   npm run tasks:sandbox [-- --reset]
//
// In Start work choose Claude and the repository this prints. Remote (GitLab) work is not
// covered. --reset deletes the sandbox's data first. Its windows, port and build folder are
// its own, so it runs beside `tauri dev` and an installed Mozaik.

import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import process from "node:process";

const windows = process.platform === "win32";
const identifier = "dev.mozaik.sandbox";
const [vitePort, jiraPort] = [1431, 8099];
const origin = `http://127.0.0.1:${jiraPort}`;
const root = join(tmpdir(), "mozaik-tasks-sandbox");
const appData = windows
  ? [
      join(process.env.APPDATA, identifier),
      join(process.env.LOCALAPPDATA, identifier),
    ]
  : [
      join(
        process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
        identifier,
      ),
      join(
        process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"),
        identifier,
      ),
    ];
const config = appData[0];
const target = resolve("src-tauri/target/sandbox");
const env = {
  ...process.env,
  CARGO_TARGET_DIR: target,
  // The app only shows pages of the port it was built for.
  MOZAIK_DEV_PORT: String(vitePort),
};

if (process.argv.includes("--reset"))
  for (const folder of [root, ...appData])
    rmSync(folder, { recursive: true, force: true });

// The fake agent, alone in a folder at the front of PATH.
execFileSync(
  "cargo",
  [
    "build",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--example",
    "fake_claude",
  ],
  { stdio: "inherit", env },
);
const exe = windows ? ".exe" : "";
const bin = join(root, "bin");
mkdirSync(bin, { recursive: true });
copyFileSync(
  join(target, "debug/examples", `fake_claude${exe}`),
  join(bin, `claude${exe}`),
);

const repository = join(root, "demo");
if (!existsSync(join(repository, ".git"))) {
  mkdirSync(repository, { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: repository });
  writeFileSync(join(repository, "notes.md"), "# Notes\n");
  git("init", "-b", "main");
  git("config", "user.name", "Sandbox");
  git("config", "user.email", "sandbox@example.invalid");
  git("add", ".");
  git("commit", "-m", "chore: start the sandbox");
}

// JIRA connected to the mock, with the comment and both moves on.
if (!existsSync(join(config, "tasks-jira.json"))) {
  mkdirSync(config, { recursive: true });
  const write = (name, value) =>
    writeFileSync(join(config, name), JSON.stringify(value, null, 2));
  write("tasks-jira.json", {
    origin,
    inProgressStatus: "In Progress",
    doneComment: true,
    doneStatus: "Done",
  });
  write("credentials.json", { "mozaik.tasks.jira": { [origin]: "sandbox" } });
}

const { devCsp } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"))
  .app.security;
const override = join(root, "tauri.json");
writeFileSync(
  override,
  JSON.stringify({
    identifier,
    build: {
      beforeDevCommand: `npm run dev -- --port ${vitePort}`,
      devUrl: `http://localhost:${vitePort}`,
    },
    app: { security: { devCsp: devCsp.replaceAll("1420", String(vitePort)) } },
  }),
);

console.log(`\nDemo repository: ${repository}\nJIRA mock: ${origin}\n`);
const jira = spawn(
  process.execPath,
  ["scripts/jira-mock.mjs", "--port", String(jiraPort), "--sample"],
  { stdio: ["ignore", "inherit", "inherit"] },
);
const app = spawn(
  process.execPath,
  [
    "node_modules/@tauri-apps/cli/tauri.js",
    "dev",
    "--no-watch",
    "--config",
    override,
  ],
  {
    stdio: "inherit",
    env: {
      ...env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      CLAUDE_CONFIG_DIR: join(root, "claude"),
    },
  },
);
app.on("exit", (code) => {
  jira.kill();
  process.exit(code ?? 0);
});

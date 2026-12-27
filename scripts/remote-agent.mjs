// Builds the remote agent (decision 058) for Linux in a Rust Alpine container, so a Windows or
// Linux machine needs only Docker: Alpine's Rust links against musl, a static binary that runs
// on any Linux target. Output: src-tauri/target/remote-agent/<arch>/mozaik-remote
//
//   node scripts/remote-agent.mjs [x86_64|aarch64]
//   node scripts/remote-agent.mjs --check   (both are there, before packaging)
//
// Docker pulls the image on the first run; aarch64 runs under Docker's emulation. Packages ship
// both agents as resources (src-tauri/tauri.remote.conf.json); the release workflow builds them
// once on Linux and hands them to the Windows and Linux packages.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "src-tauri");
const platforms = { x86_64: "linux/amd64", aarch64: "linux/arm64" };
const output = (arch) =>
  join(root, "target", "remote-agent", arch, "mozaik-remote");

if (process.argv[2] === "--check") {
  const missing = Object.keys(platforms).filter((a) => !existsSync(output(a)));
  if (missing.length) {
    console.error(
      `The remote agent is missing for ${missing.join(" and ")}; a package would ship without Dev Containers and Remote - SSH.\n` +
        missing.map((a) => `  node scripts/remote-agent.mjs ${a}`).join("\n"),
    );
    process.exit(1);
  }
  process.exit(0);
}

const arch = process.argv[2] ?? "x86_64";
if (!platforms[arch]) {
  console.error(`Unknown architecture ${arch}; use x86_64 or aarch64`);
  process.exit(2);
}

// Docker Desktop may be installed per user without being on PATH yet.
const candidates = [
  "docker",
  process.env.LOCALAPPDATA &&
    join(
      process.env.LOCALAPPDATA,
      "Programs",
      "DockerDesktop",
      "resources",
      "bin",
      "docker.exe",
    ),
  "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
].filter(Boolean);
const docker = candidates.find(
  (candidate) =>
    spawnSync(candidate, ["version"], { stdio: "ignore" }).status === 0,
);
if (!docker) {
  console.error(
    "Docker was not found; start Docker Desktop or add docker to PATH",
  );
  process.exit(1);
}

// Its credential helper sits beside it and must be found too.
const env =
  docker === "docker"
    ? process.env
    : {
        ...process.env,
        PATH: `${dirname(docker)}${delimiter}${process.env.PATH}`,
      };

const target = `/src/target/remote-agent/build-${arch}`;
const build = `cargo build --locked --release -p mozaik-remote --target-dir ${target}`;
// The container runs as root. On a Linux host (the release workflow's runner) what it creates
// in the mounted folder would stay root's, and the copy below, run as the user, could not make
// its folder: hand the build's folders back to the user, whether the build passed or not.
const owner = process.getuid ? `${process.getuid()}:${process.getgid()}` : null;
const script = owner
  ? `${build}; status=$?; chown ${owner} /src/target && chown -R ${owner} /src/target/remote-agent; exit $status`
  : build;
const run = spawnSync(
  docker,
  [
    "run",
    "--rm",
    "--platform",
    platforms[arch],
    "-v",
    `${root}:/src`,
    // The registry cache survives between runs; the image itself stays unchanged.
    "-v",
    "mozaik-remote-cargo:/usr/local/cargo/registry",
    "-w",
    "/src",
    "rust:1-alpine",
    "sh",
    "-c",
    script,
  ],
  { stdio: "inherit", env },
);
if (run.status !== 0) process.exit(run.status ?? 1);

const built = join(
  root,
  "target",
  "remote-agent",
  `build-${arch}`,
  "release",
  "mozaik-remote",
);
if (!existsSync(built)) {
  console.error(`The build finished without ${built}`);
  process.exit(1);
}
mkdirSync(dirname(output(arch)), { recursive: true });
copyFileSync(built, output(arch));
console.log(output(arch));

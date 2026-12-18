// The quick checks of a change, silent unless one fails: one line when all pass, else the
// failed checks' output.
//   npm run check             format, lint, file sizes, types, unit tests
//   npm run check -- --rust   also cargo fmt, Clippy and the Rust tests
import { spawn } from "node:child_process";

const LINES = 60;
const manifest = "--manifest-path src-tauri/Cargo.toml";
const checks = [
  ["format", "npm run --silent format:check"],
  ["lint", "npm run --silent lint"],
  ["sizes", "node scripts/file-sizes.mjs"],
  ["types", "npx tsc --noEmit"],
  ["unit tests", "npx vitest run --reporter=dot"],
];
// One after another: they share Cargo's lock on the target folder.
const rust = [
  ["cargo fmt", `cargo fmt ${manifest} -- --check`],
  ["clippy", `cargo clippy ${manifest} --all-targets --quiet -- -D warnings`],
  ["cargo test", `cargo test ${manifest} --quiet`],
];

const run = ([name, command]) =>
  new Promise((resolve) => {
    // The commands are the fixed ones above; the shell finds npm.cmd on Windows.
    const child = spawn(command, {
      shell: true,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined },
    });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    child.on("close", (code) => resolve({ name, code, output }));
  });

const results = await Promise.all(checks.map(run));
if (process.argv.includes("--rust"))
  for (const check of rust) results.push(await run(check));
const failed = results.filter((result) => result.code !== 0);
for (const { name, output } of failed) {
  const lines = output.trim().split("\n");
  console.error(`\n== ${name} failed`);
  if (lines.length > LINES)
    console.error(`(the last ${LINES} of ${lines.length} lines)`);
  console.error(lines.slice(-LINES).join("\n"));
}
if (failed.length) process.exit(1);
console.log(`ok: ${results.map((result) => result.name).join(", ")}`);

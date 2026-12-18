// Keeps source files small enough to read whole: a file has at most LIMIT lines. The files that
// were larger when the limit came are listed in file-sizes.json and may only shrink.
//   node scripts/file-sizes.mjs            checks
//   node scripts/file-sizes.mjs --update   lowers the list to the files' present sizes
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const LIMIT = 800;
const LIST = new URL("./file-sizes.json", import.meta.url);
const known = JSON.parse(readFileSync(LIST, "utf8"));
const files = execFileSync(
  "git",
  [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "src",
    "src-tauri/src",
    "tests",
  ],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((file) => /\.(tsx?|css|rs)$/.test(file) && existsSync(file));
const large = {};
const problems = [];
for (const file of files.sort()) {
  const lines = readFileSync(file, "utf8").split("\n").length - 1;
  if (lines <= LIMIT) continue;
  const most = known[file];
  if (!most)
    problems.push(`${file}: ${lines} lines, the limit is ${LIMIT}. Split it.`);
  else if (lines > most)
    problems.push(
      `${file}: ${lines} lines, it had ${most} and may only shrink.`,
    );
  else large[file] = lines;
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
if (process.argv.includes("--update"))
  writeFileSync(LIST, `${JSON.stringify(large, null, 2)}\n`);

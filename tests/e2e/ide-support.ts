import { test, expect, type Page } from "@playwright/test";

// Browser runs have no native backend. This replaces the typed IDE, CMake and filesystem
// adapters with an in-memory C++ project, a fake Git status, a scripted CMake and a small
// fake language server that speaks LSP JSON-RPC, so it covers the IDE panels and the client
// wiring, not native processes, CMake, clangd itself or disk writes.
export async function start(
  page: Page,
  options: { server?: boolean; recent?: boolean } = {},
) {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await page.evaluate(async ({ server, recent }) => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const ide = (await import(loaded("/src/services/ide.ts"))).ideBackend;
    const cmake = (await import(loaded("/src/services/cmake.ts"))).cmakeBackend;
    const fs = (await import(loaded("/src/services/filesystem.ts"))).fileSystem;
    const dbg = (await import(loaded("/src/services/debug.ts"))).debugBackend;
    // clang-tidy: one finding with a fix in main.cpp, as Rust reports it.
    const analysis = (await import(loaded("/src/services/analysis.ts")))
      .analysisBackend;
    const analyses: { file: string | null }[] = [];
    analysis.info = async () => ({
      settings: {
        clangTidyEnabled: true,
        maxParallelJobs: 2,
        autoAnalysis: "off",
      },
      program: "/usr/bin/clang-tidy",
      configured: false,
      version: "LLVM version 21.1.4",
    });
    analysis.changed = async () => [];
    analysis.run = async (
      _root: string,
      file: string | null,
      onEvent: (event: unknown) => void,
    ) => {
      analyses.push({ file });
      const main = "/proj/src/main.cpp";
      onEvent({ kind: "started", total: 1, build: "/proj/build/gcc-15-Debug" });
      onEvent({
        kind: "output",
        text: `[clang-tidy] clang-tidy -p /proj/build/gcc-15-Debug ${main}
1 warning generated.
`,
      });
      onEvent({
        kind: "file",
        result: {
          path: main,
          code: 0,
          hashes: { [main]: "h" },
          findings: [
            {
              path: main,
              position: { line: 3, character: 6 },
              severity: 2,
              level: "Warning",
              rule: "misc-const-correctness",
              message: "variable 'total' can be declared 'const'",
              related: [],
              fix: [
                {
                  path: main,
                  start: { line: 3, character: 2 },
                  end: { line: 3, character: 2 },
                  newText: "const ",
                },
              ],
            },
          ],
        },
      });
      return { files: 1, cancelled: false };
    };
    (window as any).__analyses = analyses;
    // SonarQube: a server whose merge request analysis read main.cpp and util.cpp as they
    // are on disk; the second refresh, after CI ran again, has one issue fixed and one new.
    const sonar = (await import(loaded("/src/services/sonar.ts"))).sonarBackend;
    const sonarState = {
      connected: null as null | { url: string; projectKey: string },
      connects: [] as unknown[],
      fetches: [] as { branch: string | null; mainOnly: boolean }[],
      round: 0,
    };
    (window as any).__sonar = sonarState;
    const properties = {
      file: "/proj/sonar-project.properties",
      hostUrl: "https://sonar.example.com",
      projectKey: "demo",
      baseDir: null,
      hasToken: false,
    };
    const sonarInfo = () => ({
      binding: sonarState.connected,
      hasToken: !!sonarState.connected,
      insecure: false,
      properties,
    });
    const sonarIssue = (
      key: string,
      file: string,
      line: number,
      message: string,
      severity = 2,
    ) => ({
      key,
      rule: "cpp:S" + key.charCodeAt(0),
      severity,
      level: severity === 1 ? "HIGH (reliability)" : "MEDIUM (maintainability)",
      kind: "CODE_SMELL",
      message,
      path: `/proj/src/${file}`,
      relative: `src/${file}`,
      range: { startLine: line, endLine: line, startOffset: 2, endOffset: 11 },
      effort: "5min",
      created: null,
    });
    sonar.info = async () => sonarInfo();
    sonar.connect = async (
      _root: string,
      url: string,
      projectKey: string,
      token: string | null,
    ) => {
      sonarState.connects.push({ url, projectKey, token });
      sonarState.connected = { url, projectKey };
      return sonarInfo();
    };
    sonar.disconnect = async () => {
      sonarState.connected = null;
      return sonarInfo();
    };
    sonar.fetch = async (
      _root: string,
      branch: string | null,
      mainOnly: boolean,
    ) => {
      sonarState.fetches.push({ branch, mainOnly });
      const second = sonarState.round++ > 0;
      return {
        target: {
          kind: "pullRequest",
          key: "42",
          title: "Count totals",
          branch: branch ?? "main",
          url: "https://git.example.com/demo/-/merge_requests/42",
        },
        revision: "60f6d77f3097c80c87891616cc32d7b447335961",
        analysisDate: new Date().toISOString(),
        qualityGate: {
          status: "ERROR",
          failing: [
            {
              metric: "new_code_smells",
              comparator: "GT",
              threshold: "0",
              actual: "2",
            },
          ],
        },
        issues: [
          ...(second
            ? []
            : [sonarIssue("A", "main.cpp", 4, "Make 'total' const")]),
          sonarIssue("B", "main.cpp", 5, "Return the call directly", 1),
          sonarIssue("C", "util.cpp", 3, "Mark 'twice' static"),
          ...(second
            ? [sonarIssue("D", "util.cpp", 1, "Include what you use")]
            : []),
        ],
        total: second ? 3 : 3,
        truncated: false,
        skipped: 0,
        log: [
          "GET /api/project_pull_requests/list?project=demo",
          "GET /api/issues/search?componentKeys=demo",
        ],
      };
    };
    sonar.hasCommit = async () => true;
    sonar.changedSince = async () => [];
    let revision = 0;
    const disk = new Map<string, { text: string; revision: string }>();
    const folders = new Set(["/proj", "/proj/src", "/proj/inc", "/proj/build"]);
    const write = (path: string, text: string) =>
      disk.set(path, { text, revision: `r${revision++}` });
    write(
      "/proj/src/main.cpp",
      '#include "foo.h"\n\nint main() {\n  int total = foo(1);\n  return total;\n}\n',
    );
    write(
      "/proj/src/util.cpp",
      '#include "foo.h"\n\nint twice() { return foo(2); }\n',
    );
    write("/proj/inc/foo.h", "int foo(int value);\n");
    write("/proj/README.md", "# Demo\n");
    const fake = {
      disk,
      saves: [] as string[],
      sent: [] as string[],
      head: new Map([["/proj/src/main.cpp", "int main() {\n  return 0;\n}\n"]]),
    };
    (window as any).__ide = fake;
    // A test may add a project of its own.
    Object.assign(fake, { folders, write });
    const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
    const name = (p: string) => p.slice(p.lastIndexOf("/") + 1);
    const data = (path: string) => {
      const file = disk.get(path);
      if (!file) throw new Error("File is missing or inaccessible");
      return {
        path,
        name: name(path),
        text: file.text,
        revision: file.revision,
        bom: false,
        ending: "lf",
      };
    };
    fs.list = async (directory: string) => ({
      directory,
      parent: parent(directory),
      crumbs: [],
      separator: "/",
      unreadable: 0,
      fallbackFrom: null,
      entries: [...folders, ...disk.keys()]
        .filter((p) => p !== directory && parent(p) === directory)
        .map((p) => ({
          path: p,
          name: name(p),
          kind: folders.has(p) ? "directory" : "file",
          targetKind: null,
          hidden: false,
          size: 1,
          modified: 1,
          broken: false,
          unsupported: false,
        })),
    });
    fs.watch = async () => {};
    fs.create = async (dir: string, file: string, directory: boolean) => {
      const path = `${dir}/${file}`;
      if (directory) folders.add(path);
      else write(path, "");
      return { path, name: file, kind: directory ? "directory" : "file" };
    };
    fs.rename = async (path: string, newName: string) => {
      const target = `${parent(path)}/${newName}`;
      disk.set(target, disk.get(path)!);
      disk.delete(path);
      return { path: target, name: newName, kind: "file" };
    };
    // The Trash keeps what it got, so Undo can restore it.
    const trash = new Map<string, any>();
    fs.trash = async (paths: string[]) => {
      paths.forEach((p) => {
        trash.set(p, disk.get(p));
        disk.delete(p);
      });
      return [];
    };
    fs.restore = async (paths: string[]) => {
      paths.forEach((p) => {
        disk.set(p, trash.get(p));
        trash.delete(p);
      });
      return [];
    };
    fs.plan = async (sources: string[], destination: string) => ({
      conflicts: sources
        .filter((s) => disk.has(`${destination}/${name(s)}`))
        .map((s) => ({ source: s, name: name(s) })),
    });
    fs.transfer = async (request: any) => {
      for (const source of request.sources) {
        disk.set(`${request.destination}/${name(source)}`, disk.get(source)!);
        if (request.mode === "move") disk.delete(source);
      }
      // As in Rust, the completed items are named at their destination.
      return {
        completed: request.sources.map(
          (s: string) => `${request.destination}/${name(s)}`,
        ),
        sources: request.sources,
        skipped: 0,
        failed: [],
        cancelled: false,
      };
    };
    ide.open = async (path: string | null) => ({
      root: "/proj",
      name: "proj",
      ...(path === "/work/other" && { root: path, name: "other" }),
      settings: {
        formatOnSave: false,
        tabSize: 4,
        insertSpaces: true,
        exclude: [],
      },
    });
    ide.read = async (path: string) => data(path);
    ide.save = async (request: any) => {
      const current = disk.get(request.path);
      if (current?.revision !== request.revision)
        throw new Error("The file changed on disk.");
      fake.saves.push(request.path);
      write(request.path, request.text);
      return data(request.path);
    };
    ide.files = async () => ({
      files: [...disk.keys()].map((p) => p.slice(6)).sort(),
      truncated: false,
    });
    const find = (text: string, query: any) => {
      const matches = [];
      const lines = text.split("\n");
      // The TODOs view searches with a regular expression.
      if (query.regex) {
        const pattern = new RegExp(query.text, query.matchCase ? "g" : "gi");
        lines.forEach((line, i) => {
          for (const m of line.matchAll(pattern))
            matches.push({
              line: i + 1,
              column: m.index!,
              length: m[0].length,
              preview: line,
              offset: m.index!,
            });
        });
        return matches;
      }
      for (let i = 0; i < lines.length; i++) {
        let from = 0;
        for (;;) {
          const hay = query.matchCase ? lines[i] : lines[i].toLowerCase();
          const needle = query.matchCase
            ? query.text
            : query.text.toLowerCase();
          const at = hay.indexOf(needle, from);
          if (at < 0) break;
          matches.push({
            line: i + 1,
            column: at,
            length: needle.length,
            preview: lines[i],
            offset: at,
          });
          from = at + needle.length;
        }
      }
      return matches;
    };
    ide.search = async (_root: string, query: any) => ({
      files: [...disk]
        .map(([path, file]) => ({
          path,
          relative: path.slice(6),
          revision: file.revision,
          matches: find(file.text, query),
        }))
        .filter((f) => f.matches.length),
      truncated: false,
      skipped: 0,
    });
    const replaceText = (text: string, query: any, replacement: string) =>
      text.split(query.text).join(replacement);
    ide.replaceText = async (text: string, query: any, replacement: string) =>
      replaceText(text, query, replacement);
    ide.replace = async (
      _root: string,
      query: any,
      replacement: string,
      targets: any[],
    ) =>
      targets.map((t) => {
        const file = disk.get(t.path)!;
        if (file.revision !== t.revision)
          return { path: t.path, error: "changed", file: null };
        write(t.path, replaceText(file.text, query, replacement));
        fake.saves.push(t.path);
        return { path: t.path, error: null, file: data(t.path) };
      });
    ide.setSettings = async (_root: string, settings: any) => settings;
    // Git: each changed file's index and working tree side; stage, unstage and discard
    // move changes between them.
    const git = new Map<
      string,
      { staged: string | null; unstaged: string | null }
    >([
      ["/proj/src/main.cpp", { staged: null, unstaged: "M" }],
      ["/proj/README.md", { staged: null, unstaged: "U" }],
    ]);
    (fake as any).git = git;
    // A merge in history, for the Source Control graph.
    ide.gitLog = async () => [
      {
        hash: "m1",
        parents: ["a1", "b1"],
        author: "Ada",
        date: 1700000000,
        refs: ["HEAD -> main", "tag: v1"],
        subject: "Merge feature",
      },
      {
        hash: "a1",
        parents: ["r1"],
        author: "Ada",
        date: 1699990000,
        refs: [],
        subject: "Fix the build",
      },
      {
        hash: "b1",
        parents: ["r1"],
        author: "Bob",
        date: 1699980000,
        refs: ["origin/feature"],
        subject: "Add feature",
      },
      {
        hash: "r1",
        parents: [],
        author: "Ada",
        date: 1699970000,
        refs: [],
        subject: "First commit",
      },
    ];
    ide.gitStatus = async () => ({
      root: "/proj",
      branch: "main",
      changes: [...git]
        .filter(([, c]) => c.staged || c.unstaged)
        .map(([path, c]) => ({
          path,
          status: (c.unstaged ?? c.staged)!,
          staged: c.staged,
          unstaged: c.unstaged,
        })),
      ignored: ["/proj/build"],
    });
    ide.stage = async (_root: string, paths: string[]) => {
      for (const path of paths) {
        const c = git.get(path)!;
        git.set(path, {
          staged: c.unstaged === "U" ? "A" : c.unstaged,
          unstaged: null,
        });
      }
    };
    ide.unstage = async (_root: string, paths: string[]) => {
      for (const path of paths) {
        const c = git.get(path)!;
        git.set(path, {
          staged: null,
          unstaged: c.staged === "A" ? "U" : c.staged,
        });
      }
    };
    ide.discard = async (_root: string, paths: string[]) => {
      for (const path of paths)
        git.set(path, { ...git.get(path)!, unstaged: null });
    };
    ide.indexText = async (path: string) => fake.head.get(path) ?? null;
    ide.recent = async () => (recent ? "/proj" : null);
    ide.recents = async () => (recent ? ["/proj", "/work/other"] : []);
    // CMake: a project with CMakeLists.txt, two kits, targets after the first configure;
    // building "all" reports a compiler error, building "app" succeeds.
    const builds = { configured: false, steps: [] as string[] };
    (fake as any).cmake = builds;
    const cmakeSettings = {
      settings: {
        generator: "",
        buildDirectory: "${sourceDir}/build/${kit}-${variant}",
        buildBeforeRun: true,
        parallelJobs: 0,
      },
      program: "/usr/bin/cmake",
      configured: false,
      generators: ["Ninja", "Unix Makefiles"],
    };
    const info = () => ({
      cmake: true,
      source: "/proj",
      presets: false,
      configurePresets: [],
      buildPresets: [],
      buildDir: "/proj/build/gcc-15-Debug",
      generator: "Ninja",
      targets: builds.configured
        ? [
            { name: "app", kind: "EXECUTABLE", artifact: "/proj/build/app" },
            { name: "core", kind: "STATIC_LIBRARY", artifact: null },
          ]
        : null,
      compileCommands: builds.configured,
      error: null,
    });
    (fake as any).cmakeSettings = cmakeSettings;
    cmake.settings = async () => cmakeSettings;
    cmake.setSettings = async (settings: any) => {
      cmakeSettings.settings = settings;
      return cmakeSettings;
    };
    cmake.kits = async () => [
      {
        id: "gcc",
        name: "GCC 15.2.0 x86_64-linux-gnu",
        slug: "gcc-15",
        kind: "gcc",
        cxx: "/usr/bin/g++",
        version: "15.2.0",
        target: "x86_64-linux-gnu",
      },
      {
        id: "clang",
        name: "Clang 21.1.4 x86_64-linux-gnu",
        slug: "clang-21",
        kind: "clang",
        cxx: "/usr/bin/clang++",
        version: "21.1.4",
        target: "x86_64-linux-gnu",
      },
    ];
    cmake.project = async () => info();
    cmake.run = async (
      _root: string,
      step: string,
      target: string | null,
      onOutput: (text: string) => void,
    ) => {
      builds.steps.push(`${step}:${target ?? "all"}`);
      let code = 0;
      if (step === "configure") {
        builds.configured = true;
        onOutput(
          "[configure] cmake -S /proj -B /proj/build/gcc-15-Debug\n-- Configuring done\nCMake Warning at CMakeLists.txt:5 (message):\n  Old policy\n\n",
        );
      } else if (step === "build" && target !== "app") {
        code = 1;
        onOutput(
          "[1/2] Building CXX object\n/proj/src/main.cpp:4:3: error: boom\n",
        );
      } else onOutput("[2/2] Linking CXX executable app\n");
      return { finished: { code, cancelled: false }, info: info() };
    };
    cmake.cancel = async () => {};
    // CTest: two GoogleTest suites of `app`, a disabled test and a script; Math.Fails fails.
    const tests = [
      ["Math.Adds", "app"],
      ["Math.Fails", "app"],
      ["Math.Skipped", "app"],
      ["Fixture.Works", "app"],
      ["lint", null],
    ].map(([name, target]) => ({
      name,
      target,
      args: target
        ? [`--gtest_filter=${name}`, "--gtest_also_run_disabled_tests"]
        : [],
      disabled: name === "Math.Skipped",
    }));
    (fake as any).tests = [] as (string[] | null)[];
    cmake.tests = async () => {
      if (!builds.configured) throw new Error("Configure the project first");
      return tests;
    };
    cmake.test = async (
      _root: string,
      names: string[] | null,
      onOutput: (text: string) => void,
    ) => {
      (fake as any).tests.push(names);
      const chosen = tests.filter((t) => !names || names.includes(t.name));
      onOutput("Test project /proj/build/gcc-15-Debug\n");
      chosen.forEach((t, i) => {
        const status = t.disabled
          ? "***Not Run (Disabled)"
          : t.name === "Math.Fails"
            ? "***Failed"
            : "  Passed";
        onOutput(
          `    Start ${i + 1}: ${t.name}\n${i + 1}/${chosen.length} Test #${i + 1}: ${t.name} .....${status}    0.01 sec\n`,
        );
        if (t.name === "Math.Fails")
          onOutput("math_test.cpp:9: Failure\nExpected equality of 2 and 3\n");
      });
      onOutput("\n80% tests passed, 1 tests failed out of 5\n");
      return { code: 8, cancelled: false };
    };
    // Debugging: GDB is "found"; a scripted adapter speaks DAP like GDB's interpreter. The
    // program pauses at the first breakpoint of main.cpp, steps one line, and on continue
    // prints its output and exits.
    const debug = {
      debuggers: {
        choice: "auto",
        compiler: "GNU 15.2.0",
        adapters: [
          {
            adapter: "gdb",
            label: "GDB",
            path: "/usr/bin/gdb",
            chosen: false,
            problem: null,
          },
          {
            adapter: "lldb",
            label: "LLDB",
            path: null,
            chosen: false,
            problem:
              "lldb-dap was not found. Install it or choose its program.",
          },
        ],
        selected: "gdb" as string | null,
        error: null as string | null,
      },
      saved: null as any,
      requests: [] as any[],
      config: null as any,
      launches: [] as any[],
      started: [] as string[],
    };
    (fake as any).debug = debug;
    let emitDap: ((event: any) => void) | null = null;
    let launchSeq = 0;
    let line = 0;
    let total = "3";
    const dapSend = (body: any) =>
      setTimeout(() =>
        emitDap?.({ kind: "message", data: JSON.stringify(body) }),
      );
    const respond = (request: any, body: any = undefined, success = true) =>
      dapSend({
        type: "response",
        request_seq: request.seq,
        command: request.command,
        success,
        ...(success ? { body } : { message: body }),
      });
    const event = (name: string, body: any = {}) =>
      dapSend({ type: "event", event: name, body });
    dbg.debuggers = async () => debug.debuggers;
    dbg.state = async () =>
      debug.saved ?? { breakpoints: [], breakpointsActive: true, watches: [] };
    dbg.setState = async (_root: string, state: any) => {
      debug.saved = state;
    };
    dbg.config = async () => ({
      path: "/proj/.mozaik/debug.json",
      exists: !!debug.config,
      file: debug.config,
      error: null,
    });
    dbg.setConfig = async (_root: string, target: string, config: any) => {
      debug.config = {
        version: 1,
        targets: { ...debug.config?.targets, [target]: config },
      };
      return dbg.config("/proj");
    };
    dbg.start = async (
      _id: string,
      _root: string,
      target: string,
      onEvent: any,
    ) => {
      debug.started.push(target);
      emitDap = onEvent;
      return { adapter: "gdb", label: "GDB", program: "/usr/bin/gdb" };
    };
    dbg.launch = async (
      _id: string,
      seq: number,
      _root: string,
      target: string,
      args: string[] | null,
    ) => {
      launchSeq = seq;
      debug.launches.push({ target, args });
      return { program: "/proj/build/app", args: [], cwd: "/proj/build" };
    };
    dbg.stop = async () => {
      emitDap = null;
    };
    dbg.send = async (_id: string, text: string) => {
      const request = JSON.parse(text);
      debug.requests.push(request);
      const args = request.arguments ?? {};
      switch (request.command) {
        case "initialize":
          respond(request, {
            supportsConfigurationDoneRequest: true,
            supportsConditionalBreakpoints: true,
            supportsHitConditionalBreakpoints: true,
            supportsLogPoints: true,
            supportsSetVariable: true,
            supportsEvaluateForHovers: true,
          });
          event("initialized");
          break;
        case "setBreakpoints":
          if (args.source.path.endsWith("main.cpp") && args.breakpoints.length)
            line = args.breakpoints[0].line;
          respond(request, {
            breakpoints: args.breakpoints.map((b: any, i: number) => ({
              id: i + 1,
              verified: true,
              line: b.line,
            })),
          });
          break;
        case "configurationDone":
          respond(request);
          dapSend({
            type: "response",
            request_seq: launchSeq,
            command: "launch",
            success: true,
          });
          event("thread", { reason: "started", threadId: 1 });
          if (line)
            event("stopped", {
              reason: "breakpoint",
              threadId: 1,
              allThreadsStopped: true,
            });
          break;
        case "threads":
          respond(request, { threads: [{ id: 1, name: "main" }] });
          break;
        case "stackTrace":
          respond(request, {
            stackFrames: [
              {
                id: 7,
                name: "main",
                line,
                column: 1,
                source: { name: "main.cpp", path: "/proj/src/main.cpp" },
              },
              { id: 8, name: "__libc_start_main", line: 0, column: 0 },
            ],
          });
          break;
        case "scopes":
          respond(request, {
            scopes: [
              {
                name: "Locals",
                variablesReference: 10,
                expensive: false,
                namedVariables: 3,
              },
            ],
          });
          break;
        case "variables": {
          if (args.variablesReference !== 10) {
            respond(request, {
              variables: [0, 1, 2].map((i) => ({
                name: `[${i}]`,
                evaluateName: `values[${i}]`,
                value: String(i + 1),
                variablesReference: 0,
              })),
            });
            break;
          }
          // As GDB does, a local its pretty-printer cannot read (not constructed yet) fails
          // the answer for all of them; asked one at a time, the others answer.
          const locals = [
            {
              name: "total",
              evaluateName: "total",
              value: total,
              type: "int",
              variablesReference: 0,
            },
            {
              name: "values",
              value: "std::vector of length 3",
              variablesReference: 11,
              indexedVariables: 3,
            },
            null,
          ];
          const asked =
            args.count === undefined
              ? locals
              : locals.slice(args.start, args.start + args.count);
          if (asked.includes(null))
            respond(request, "list index out of range", false);
          else respond(request, { variables: asked });
          break;
        }
        case "setVariable":
          total = args.value;
          respond(request, { value: args.value, type: "int" });
          break;
        case "evaluate":
          if (args.expression === "total")
            respond(request, {
              result: total,
              type: "int",
              variablesReference: 0,
            });
          else
            respond(
              request,
              `No symbol "${args.expression}" in current context.`,
              false,
            );
          break;
        case "next":
          respond(request);
          line += 1;
          event("stopped", {
            reason: "step",
            threadId: 1,
            allThreadsStopped: true,
          });
          break;
        case "continue":
          respond(request, { allThreadsContinued: true });
          event("output", { category: "stdout", output: `total ${total}\n` });
          event("exited", { exitCode: 0 });
          event("terminated");
          break;
        case "disconnect":
          respond(request);
          break;
        default:
          respond(request);
      }
    };
    ide.headText = async (path: string) => fake.head.get(path) ?? null;
    ide.servers = async () => [
      {
        id: "clangd",
        languages: "C/C++",
        path: server ? "/usr/bin/clangd" : null,
        configured: false,
      },
    ];

    // A tiny language server over the same JSON-RPC messages clangd would exchange.
    const texts = new Map<string, string>();
    let emit: (event: any) => void = () => {};
    const send = (message: any) =>
      setTimeout(
        () =>
          emit({
            kind: "message",
            data: JSON.stringify({ jsonrpc: "2.0", ...message }),
          }),
        5,
      );
    const uri = (path: string) => `file://${path}`;
    const range = (line: number, start: number, end: number) => ({
      start: { line, character: start },
      end: { line, character: end },
    });
    const at = (text: string, word: string) => {
      const lines = text.split("\n");
      const line = lines.findIndex((l) => l.includes(word));
      return range(
        line,
        lines[line].indexOf(word),
        lines[line].indexOf(word) + word.length,
      );
    };
    // The symbol foo where it is called or declared (not in the include line).
    const symbol = (text: string) => {
      const found = at(text, "foo(");
      return {
        ...found,
        end: { ...found.end, character: found.end.character - 1 },
      };
    };
    const diagnose = (doc: string) => {
      const text = texts.get(doc)!;
      // As clangd 17: the lines inside an #ifdef of a macro the build does not define.
      const lines = text.split("\n");
      const open = lines.indexOf("#ifdef NOPE");
      const close = lines.indexOf("#endif", open);
      send({
        method: "textDocument/inactiveRegions",
        params: {
          textDocument: { uri: doc },
          regions:
            open >= 0 && close > open + 1
              ? [
                  {
                    start: { line: open + 1, character: 0 },
                    end: {
                      line: close - 1,
                      character: lines[close - 1].length,
                    },
                  },
                ]
              : [],
        },
      });
      send({
        method: "textDocument/publishDiagnostics",
        params: {
          uri: doc,
          diagnostics: text.includes("bogus")
            ? [
                {
                  range: at(text, "bogus"),
                  severity: 1,
                  message: "use of undeclared identifier 'bogus'",
                  source: "clang",
                },
              ]
            : text.includes("many warnings")
              ? Array.from({ length: 500 }, (_, i) => ({
                  range: at(text, "many warnings"),
                  severity: 2,
                  message: `warning number ${i}`,
                  source: "clang",
                }))
              : [],
        },
      });
    };
    const textOf = (doc: string) =>
      texts.get(doc) ?? disk.get(doc.slice(7))?.text ?? "";
    ide.lspStart = async (
      _id: string,
      _server: string,
      _root: string,
      onEvent: any,
    ) => {
      emit = onEvent;
      return "/usr/bin/clangd";
    };
    ide.lspStop = async () => {};
    ide.lspSend = async (_id: string, raw: string) => {
      const message = JSON.parse(raw);
      fake.sent.push(message.method ?? "response");
      const { id, method, params } = message;
      const reply = (result: unknown) => send({ id, result });
      if (method === "initialize")
        reply({
          capabilities: {
            textDocumentSync: 1,
            // clangd's trigger characters.
            completionProvider: {
              triggerCharacters: [".", "<", ">", ":", '"', "/", "*"],
            },
            hoverProvider: true,
            definitionProvider: true,
            implementationProvider: true,
            referencesProvider: true,
            renameProvider: { prepareProvider: true },
            codeActionProvider: true,
            documentFormattingProvider: true,
            documentSymbolProvider: true,
          },
        });
      else if (method === "textDocument/didOpen") {
        texts.set(params.textDocument.uri, params.textDocument.text);
        diagnose(params.textDocument.uri);
      } else if (method === "textDocument/didChange") {
        texts.set(params.textDocument.uri, params.contentChanges.at(-1).text);
        diagnose(params.textDocument.uri);
      } else if (method === "textDocument/completion") {
        const line =
          textOf(params.textDocument.uri).split("\n")[params.position.line] ??
          "";
        const before = line.slice(0, params.position.character);
        // As clangd answers in an #include: the folders and headers under the typed path,
        // each replacing the name typed after the last "/".
        const include = /^\s*#\s*include\s*[<"]((?:[\w.]+\/)*)([\w.]*)$/.exec(
          before,
        );
        if (include) {
          const tree: Record<string, string[]> = {
            "": ["boost/", "bool.h>", "vector>", "GL/"],
            "boost/": ["asio/", "asio.hpp>", "optional.hpp>"],
          };
          const start = params.position.character - include[2].length;
          reply({
            isIncomplete: false,
            items: (tree[include[1]] ?? [])
              .filter((name) => name.startsWith(include[2]))
              .map((name) => ({
                label: ` ${name}`,
                kind: 17,
                filterText: name,
                insertText: name,
                textEdit: {
                  newText: name,
                  range: {
                    start: { line: params.position.line, character: start },
                    end: params.position,
                  },
                },
              })),
          });
        } else
          reply({
            isIncomplete: false,
            items: [{ label: "fooBarBaz", kind: 3, insertText: "fooBarBaz" }],
          });
      } else if (method === "textDocument/hover")
        reply({
          contents: {
            kind: "markdown",
            value: "### function `foo`\n\n```cpp\nint foo(int value)\n```",
          },
        });
      else if (method === "textDocument/switchSourceHeader")
        reply(
          params.uri === uri("/proj/src/main.cpp")
            ? uri("/proj/inc/foo.h")
            : null,
        );
      else if (method === "textDocument/definition")
        reply([
          {
            uri: uri("/proj/inc/foo.h"),
            range: symbol(textOf(uri("/proj/inc/foo.h"))),
          },
        ]);
      else if (method === "textDocument/references")
        reply(
          ["/proj/src/main.cpp", "/proj/src/util.cpp", "/proj/inc/foo.h"].map(
            (p) => ({
              uri: uri(p),
              range: symbol(textOf(uri(p))),
            }),
          ),
        );
      else if (method === "textDocument/implementation") reply([]);
      else if (method === "textDocument/documentSymbol")
        reply([
          {
            name: "main",
            detail: "int ()",
            kind: 12,
            range: range(2, 0, 5),
            selectionRange: range(2, 4, 8),
            children: [],
          },
          {
            name: "Widget",
            kind: 23,
            range: range(6, 0, 6),
            selectionRange: range(6, 0, 6),
            children: [
              {
                name: "draw",
                kind: 6,
                range: range(6, 0, 6),
                selectionRange: range(6, 0, 6),
              },
            ],
          },
        ]);
      else if (method === "textDocument/prepareRename") {
        const text = textOf(params.textDocument.uri);
        reply({ range: symbol(text), placeholder: "foo" });
      } else if (method === "textDocument/rename")
        reply({
          changes: Object.fromEntries(
            ["/proj/src/main.cpp", "/proj/src/util.cpp", "/proj/inc/foo.h"].map(
              (p) => [
                uri(p),
                [{ range: symbol(textOf(uri(p))), newText: params.newName }],
              ],
            ),
          ),
        });
      else if (method === "textDocument/codeAction") {
        const doc = params.textDocument.uri;
        reply(
          params.context.diagnostics.length
            ? [
                {
                  title: "Replace 'bogus' with 'total'",
                  kind: "quickfix",
                  isPreferred: true,
                  edit: {
                    changes: {
                      [doc]: [
                        { range: at(textOf(doc), "bogus"), newText: "total" },
                      ],
                    },
                  },
                },
              ]
            : [],
        );
      } else if (method === "textDocument/formatting") {
        const text = textOf(params.textDocument.uri);
        reply(
          text.includes("int  ")
            ? [{ range: at(text, "int  "), newText: "int " }]
            : [],
        );
      } else if (method === "shutdown") reply(null);
      else if (id !== undefined && method) reply(null);
    };
  }, options);
}
export const fake = (page: Page) => page.evaluate(() => (window as any).__ide);
export const onDisk = (page: Page, path: string) =>
  page.evaluate((p) => (window as any).__ide.disk.has(p), path);
export const diskText = (page: Page, path: string) =>
  page.evaluate((p) => (window as any).__ide.disk.get(p)?.text, path);
export async function openProject(page: Page) {
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("ide");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Open Folder…" }).click();
  await browseTo(page, "/proj");
  await expect(tree(page).getByRole("treeitem", { name: /src/ })).toBeVisible();
}
/** Types a folder in the palette folder browser and opens it, as Open Folder… asks. */
export async function browseTo(
  page: Page,
  path: string,
  title = "Open Folder",
) {
  const browser = page.getByRole("dialog", { name: title });
  await browser.getByRole("combobox").fill(`${path}/`);
  const name = path.slice(path.lastIndexOf("/") + 1);
  await expect(
    browser.getByRole("option", { name: new RegExp(`^Open ${name}`) }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
}
export const tree = (page: Page) =>
  page.getByRole("tree", { name: "Project files" });
export const code = (page: Page, name: string) =>
  page.getByRole("textbox", { name: `Code ${name}` });
export async function openFile(page: Page, folder: string, file: string) {
  const row = tree(page).getByRole("treeitem", {
    name: new RegExp(`^${folder}`),
  });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await tree(page)
    .getByRole("treeitem", { name: new RegExp(`^${file}`) })
    .click();
  await expect(code(page, file)).toBeVisible();
}
/** A Code Editor action, through the command palette (its menu is the context menu). */
export async function codeMenu(page: Page, item: string) {
  await page.keyboard.press("Control+Shift+p");
  await page.keyboard.type(`Code Editor: ${item}`);
  await page
    .getByRole("dialog", { name: "Command palette" })
    .getByRole("option", { name: `Code Editor: ${item}`, exact: true })
    .click();
}
/** Clicks the breakpoint gutter beside a line number of the open code editor. */
export async function gutterClick(
  page: Page,
  line: number,
  button: "left" | "right" = "left",
) {
  const number = page
    .locator(".code-editor .cm-lineNumbers .cm-gutterElement")
    .filter({ hasText: new RegExp(`^${line}$`) });
  const row = (await number.boundingBox())!;
  const gutter = (await page
    .locator(".code-editor .cm-breakpoint-gutter")
    .boundingBox())!;
  await page.mouse.click(gutter.x + gutter.width / 2, row.y + row.height / 2, {
    button,
  });
}
export async function configureWithGcc(page: Page) {
  const status = page.locator(".ide-status-cmake");
  await status.getByRole("button", { name: "Configure" }).click();
  await page
    .getByRole("dialog", { name: "Select a kit" })
    .getByRole("combobox")
    .fill("gcc");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("log", { name: "CMake output" })).toContainText(
    "Configuring done",
  );
  return status;
}

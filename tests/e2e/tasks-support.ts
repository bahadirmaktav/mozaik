import { expect, type Page } from "@playwright/test";

// Browser runs have no native backend. This replaces the typed tasks adapter with an
// in-memory document that follows the Rust rules, so it covers the panel, not JSON storage.
export async function installFakeBackend(
  page: Page,
  seed: boolean | "jira" = false,
) {
  await page.evaluate(async (seed) => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const module = await import(loaded("/src/services/tasks.ts"));
    type Task = Record<string, any>;
    const doc: Record<string, any> = {
      schemaVersion: 3,
      revision: 0,
      tasks: [] as Task[],
      preferences: {
        selection: { kind: "all" } as Record<string, string>,
      },
    };
    const fake = {
      doc,
      fail: null as string | null,
      calls: [] as string[],
      jira: [] as unknown[][],
    };
    (window as any).__tasks = fake;
    const task = (
      id: string,
      labels: string[],
      status: string,
      orderKey: number,
    ) => ({
      id,
      labels,
      title: id,
      descriptionMarkdown: "",
      status,
      priority: "medium",
      orderKey,
      createdAt: "",
      updatedAt: "",
    });
    if (seed) {
      doc.tasks.push(
        task("Alpha", [], "todo", 0),
        task("Beta", ["Work"], "todo", 1),
        task("Gamma", [], "todo", 2),
        task("Delta", ["Work"], "in_progress", 0),
      );
    }
    // A JIRA issue the user added, as Rust's add leaves it, and the user's open issues.
    const jiraIssue = (key: string, title: string, labels: string[]) => ({
      ...task(
        key === "MOZ-7" ? "Issue" : crypto.randomUUID(),
        labels,
        "todo",
        0,
      ),
      title,
      jira: {
        origin: "https://jira.example.com",
        key,
        url: `https://jira.example.com/browse/${key}`,
        descriptionMarkdown: "## Why\n\nBecause **JIRA** says so",
        statusName: "To Do",
        priorityName: "Medium",
        updated: "1",
        missing: false,
      },
    });
    if (seed === "jira") {
      doc.tasks.push(jiraIssue("MOZ-7", "Imported issue", ["backend"]));
      const assigned = [
        ["MOZ-7", "Imported issue"],
        ["MOZ-9", "Fix the login"],
        ["OPS-2", "Rotate keys"],
      ];
      const jira = (await import(loaded("/src/services/taskJira.ts")))
        .taskJiraBackend;
      const send = async (
        name: string,
        args: unknown[],
        change: () => void,
      ) => {
        fake.jira.push([name, ...args]);
        if (fake.fail) throw new Error(fake.fail);
        change();
        doc.revision++;
        return structuredClone(doc);
      };
      jira.settings = async () => ({
        origin: "https://jira.example.com",
        hasToken: true,
      });
      jira.refresh = () => send("refresh", [], () => {});
      jira.search = async (query: string) => {
        fake.jira.push(["search", query]);
        return assigned
          .filter(([, summary]) =>
            summary.toLowerCase().includes(query.trim().toLowerCase()),
          )
          .map(([key, summary]) => ({
            key,
            summary,
            statusName: "To Do",
            priorityName: "Medium",
            labels: [],
          }));
      };
      jira.add = (key: string, status: string) =>
        send("add", [key, status], () => {
          if (doc.tasks.some((t) => t.jira?.key === key))
            throw new Error(`${key} is already on the board`);
          const summary = assigned.find(([k]) => k === key)![1];
          doc.tasks.push({
            ...jiraIssue(key, summary, []),
            status,
            orderKey: next(status),
          });
        });
    }
    const ordered = (status: string) =>
      doc.tasks
        .filter((t) => t.status === status)
        .sort((a, b) => a.orderKey - b.orderKey);
    const next = (status: string) =>
      Math.max(-1, ...ordered(status).map((t) => t.orderKey)) + 1;
    const find = (id: string) => {
      const found = doc.tasks.find((t) => t.id === id);
      if (!found) throw new Error("That task no longer exists");
      return found;
    };
    const checkLabels = (labels: string[]) => {
      const names = labels.map((l) => l.trim());
      if (names.some((l) => !l)) throw new Error("A label needs a name");
      return [...new Set(names)];
    };
    const save = async (name: string, change: () => void) => {
      fake.calls.push(name);
      if (fake.fail) throw new Error(fake.fail);
      change();
      doc.revision++;
      return structuredClone(doc);
    };
    const b = module.tasksBackend;
    b.snapshot = async () => structuredClone(doc);
    b.createTask = (labels: string[], status: string, title: string) =>
      save("createTask", () => {
        if (!title.trim()) throw new Error("A task needs a title");
        doc.tasks.push({
          ...task(
            crypto.randomUUID(),
            checkLabels(labels),
            status,
            next(status),
          ),
          title: title.trim(),
        });
      });
    b.updateTask = (id: string, patch: Task) =>
      save("updateTask", () => {
        const t = find(id);
        if (
          t.jira &&
          (patch.title ||
            patch.priority ||
            patch.labels ||
            patch.descriptionMarkdown !== undefined)
        )
          throw new Error(
            "A JIRA task's title, description, priority and labels are JIRA's",
          );
        // `null` forgets the user's prompt, as Rust does.
        if ((patch as any).agentPrompt === null) {
          delete (t as any).agentPrompt;
          delete (patch as any).agentPrompt;
        }
        if (patch.labels) patch.labels = checkLabels(patch.labels);
        if (patch.title !== undefined && !patch.title.trim())
          throw new Error("A task needs a title");
        if (patch.status && patch.status !== t.status)
          t.orderKey = next(patch.status);
        Object.assign(
          t,
          patch,
          patch.title ? { title: patch.title.trim() } : {},
        );
      });
    b.moveTask = (
      id: string,
      status: string,
      before: string | null,
      after: string | null,
    ) =>
      save("moveTask", () => {
        const t = find(id);
        const order = ordered(status).filter((o) => o.id !== id);
        const index = before
          ? order.findIndex((o) => o.id === before)
          : after
            ? order.findIndex((o) => o.id === after) + 1
            : order.length;
        order.splice(index, 0, t);
        const previous = t.status;
        t.status = status;
        order.forEach((o, i) => (o.orderKey = i));
        ordered(previous).forEach((o, i) => (o.orderKey = i));
      });
    b.deleteTask = (id: string) =>
      save("deleteTask", () => {
        find(id);
        doc.tasks = doc.tasks.filter((t) => t.id !== id);
      });
    b.clearDone = (ids: string[]) =>
      save("clearDone", () => {
        doc.tasks = doc.tasks.filter(
          (t) => t.status !== "done" || !ids.includes(t.id),
        );
      });
    b.select = (selection: Record<string, string>) =>
      save("select", () => (doc.preferences.selection = selection));
    b.savePrompt = (name: string, text: string, replace: boolean) =>
      save("savePrompt", () => {
        const rest = (doc.preferences.prompts ?? []).filter(
          (p: any) => p.name !== name,
        );
        if (!replace && rest.length !== (doc.preferences.prompts ?? []).length)
          throw new Error(`A prompt named ${name} is saved already`);
        doc.preferences.prompts = [...rest, { name, text }].sort((x, y) =>
          x.name.localeCompare(y.name),
        );
      });
    b.deletePrompt = (name: string) =>
      save("deletePrompt", () => {
        doc.preferences.prompts = doc.preferences.prompts.filter(
          (p: any) => p.name !== name,
        );
      });
    b.rememberAgent = (labels: string[], defaults: unknown) =>
      save("rememberAgent", () => {
        doc.preferences.agentDefaults = {
          ...doc.preferences.agentDefaults,
          ...Object.fromEntries(labels.map((label) => [label, defaults])),
        };
      });
  }, seed);
}
export async function openTasks(page: Page) {
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("tasks");
  await page.keyboard.press("Enter");
}
export async function start(page: Page, seed: boolean | "jira" = false) {
  await page.goto("/");
  await expect(page.locator(".titlebar")).toBeVisible();
  await installFakeBackend(page, seed);
  await openTasks(page);
  await expect(page.locator(".tasks")).toBeVisible();
}
export const section = (page: Page, name: string) =>
  page.locator(".tasks-section", {
    has: page.getByRole("button", { name: new RegExp(`^${name} \\d+$`) }),
  });
export const titles = (page: Page, name: string) =>
  section(page, name).locator(".task-title");
export const fake = (page: Page) =>
  page.evaluate(() => (window as any).__tasks.doc);
/** Fake GitLab, JIRA and agent adapters: GitLab connected with a group, JIRA not connected. */
export async function installIntegrationFakes(page: Page) {
  await page.evaluate(async () => {
    const load = (path: string) =>
      import(
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path
      );
    const gitlab = (await load("/src/services/taskGitlab.ts"))
      .taskGitlabBackend;
    const jira = (await load("/src/services/taskJira.ts")).taskJiraBackend;
    const agents = (await load("/src/services/taskAgents.ts"))
      .taskAgentsBackend;
    const seen = { started: null as unknown, projects: 0 };
    (window as any).__integrations = seen;
    gitlab.settings = async () => ({
      origin: "https://gitlab.example",
      cloneProtocol: "ssh",
      hasToken: true,
      group: "team",
    });
    gitlab.projects = async () => {
      seen.projects++;
      return [
        {
          id: 1,
          name: "api",
          pathWithNamespace: "team/api",
          defaultBranch: "develop",
          webUrl: "",
        },
        {
          id: 2,
          name: "web",
          pathWithNamespace: "team/web",
          defaultBranch: "main",
          webUrl: "",
        },
      ];
    };
    gitlab.branches = async (id: number) =>
      id === 1 ? ["develop", "main", "release"] : ["main"];
    jira.settings = async () => ({ origin: null, hasToken: false });
    agents.models = async (provider: string) =>
      provider === "codex"
        ? [
            {
              id: "gpt-a",
              label: "GPT A",
              efforts: ["low", "high"],
              defaultEffort: "low",
              isDefault: true,
            },
            {
              id: "gpt-b",
              label: "GPT B",
              efforts: ["medium"],
              defaultEffort: "medium",
              isDefault: false,
            },
          ]
        : [];
    agents.startFolder = async (request: unknown) => {
      seen.started = request;
      return {};
    };
    agents.startRemote = async (request: unknown) => {
      seen.started = request;
      return {};
    };
  });
}

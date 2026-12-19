import { test, expect, type Page } from "@playwright/test";
import { start, openProject, openFile, code } from "./ide-support";

type Saved = {
  id: string;
  agent: "claude" | "codex";
  conversation: string | null;
  name: string | null;
  number: number;
  selected: boolean;
  started: boolean;
};
const saved = (
  agent: Saved["agent"],
  number: number,
  more: Partial<Saved> = {},
): Saved => ({
  id: `${agent}-${number}`,
  agent,
  conversation: `conversation-${agent}-${number}`,
  name: null,
  number,
  selected: false,
  started: true,
  ...more,
});

/** Stands in for `ide/agent_sessions.rs`: its list, and what it finds of each session. */
async function keep(
  page: Page,
  sessions: Saved[],
  options: {
    found?: Record<string, string>;
    list?: "fails" | "hangs";
    take?: "fails";
    damaged?: boolean;
  } = {},
) {
  await page.evaluate(
    async ({ sessions, options }) => {
      const path = "/src/services/agentSessions.ts";
      const url =
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((u) => new URL(u).pathname === path) ?? path;
      const { agentSessionsBackend: backend } = await import(url);
      const store = { sessions, shown: new Set<string>(), taken: 0 };
      (window as any).__kept = store;
      backend.list = async () => {
        if (options.list === "fails") throw new Error("no list");
        if (options.list === "hangs") await new Promise(() => {});
        return {
          sessions: store.sessions.filter((s) => !store.shown.has(s.id)),
          damaged: !!options.damaged,
        };
      };
      backend.put = async (_root: string, own: Saved[]) => {
        const known = new Map(store.sessions.map((s) => [s.id, s]));
        store.sessions = [
          ...store.sessions.filter((s) => !own.some((o) => o.id === s.id)),
          ...own.map((o) => ({
            ...o,
            started: known.get(o.id)?.started ?? false,
          })),
        ];
        own.forEach((o) => store.shown.add(o.id));
      };
      backend.remove = async (_root: string, ids: string[]) => {
        store.sessions = store.sessions.filter((s) => !ids.includes(s.id));
        ids.forEach((id) => store.shown.delete(id));
      };
      backend.release = async (ids: string[]) =>
        ids.forEach((id) => store.shown.delete(id));
      backend.take = async (_root: string, ids: string[]) => {
        store.taken++;
        if (options.take === "fails") throw new Error("no answer");
        const answer = store.sessions
          .filter((s) => ids.includes(s.id))
          .map((s) => [s, options.found?.[s.id] ?? "open"] as const);
        for (const [s, found] of answer) {
          if (found === "open") store.shown.add(s.id);
          if (found === "lost" || found === "empty")
            store.sessions = store.sessions.filter((o) => o.id !== s.id);
        }
        return answer;
      };
    },
    { sessions, options },
  );
}
const list = (page: Page) =>
  page.evaluate(() =>
    (window as any).__kept.sessions.map((s: { id: string }) => s.id),
  );
/** Every session of the panel as its terminal was asked for. */
const terminals = (page: Page) =>
  page.evaluate(async () => {
    const loaded = (path: string) =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .find((url) => new URL(url).pathname === path) ?? path;
    const { agentPanelOf } = await import(loaded("/src/plugins/ide/agents.ts"));
    const { getSession } = await import(
      loaded("/src/terminal-core/sessions.ts")
    );
    const { allProjects } = await import(
      loaded("/src/plugins/ide/project/projects.ts")
    );
    return agentPanelOf(allProjects()[0].id).sessions.map(
      (s: { id: string }) => {
        const { agent, conversation, status, directory } = getSession(s.id);
        return { agent, conversation, status, directory };
      },
    );
  });
const agents = (page: Page) => page.locator('.panel[data-plugin="ide-agent"]');
const icon = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^Open ${name}`) });

test("the sessions a project was left with wait dimmed on the icons and all open with the panel", async ({
  page,
}) => {
  await start(page);
  await keep(
    page,
    [
      saved("claude", 1, { name: "Refactor" }),
      saved("claude", 3, { selected: true }),
      saved("claude", 4, { started: false }),
      saved("codex", 1, { conversation: null }),
    ],
    { found: { "claude-4": "empty" } },
  );
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  const claude = icon(page, "Claude Code");
  const codex = icon(page, "Codex");
  const tabs = agents(page).getByRole("tab");

  // The project opened without its panel or any agent; a tab nothing was said in is not counted.
  await expect(claude.locator(".agent-count.waiting")).toHaveText("2");
  await expect(codex.locator(".agent-count.waiting")).toHaveText("1");
  await expect(agents(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__kept.taken)).toBe(0);

  await claude.click();
  await expect(tabs).toHaveText(["Refactor", "Session 3"]);
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(agents(page).locator(".agent-count.waiting")).toHaveCount(0);
  await expect(agents(page).getByTestId("codex-sessions")).toHaveText("1");
  await expect(page.locator(".toast-text")).toHaveCount(0);
  const resumed = (id: string, conversation: string | null) => ({
    conversation: { entry: id, id: conversation, resume: true },
    directory: "/proj",
  });
  expect(await terminals(page)).toMatchObject([
    resumed("claude-1", "conversation-claude-1"),
    resumed("claude-3", "conversation-claude-3"),
    resumed("codex-1", null),
  ]);
  // Those no view shows start too, one after another (here, without Rust, each start fails).
  await expect
    .poll(async () => (await terminals(page)).map((t: any) => t.status))
    .toEqual(["failed", "failed", "failed"]);

  // A new one gets a conversation of its own and the next number.
  await agents(page)
    .getByRole("button", { name: "New Claude Code Session" })
    .click();
  await expect(tabs).toHaveText(["Refactor", "Session 3", "Session 4"]);
  const added = (await terminals(page)).at(-1);
  expect(added.conversation.resume).toBe(false);
  expect(added.conversation.id).toMatch(/^[0-9a-f-]{36}$/);

  // Its own close takes a session off the list; the IDE's close keeps the others for next time.
  await agents(page).getByRole("button", { name: "Close Refactor" }).click();
  await expect
    .poll(() => list(page))
    .toEqual(["claude-3", "codex-1", added.conversation.entry]);
  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Close IDE" }).click();
  await expect(page.locator(".project")).toHaveCount(0);
  await openProject(page);
  await expect(claude.locator(".agent-count.waiting")).toHaveText("1");
  await expect(codex.locator(".agent-count.waiting")).toHaveText("1");
});

test("sessions that cannot open are named in one notice, and only the lost ones leave the list", async ({
  page,
}) => {
  await start(page);
  await keep(
    page,
    [
      saved("claude", 1, { name: "Refactor" }),
      saved("claude", 2),
      saved("codex", 1),
    ],
    {
      found: { "claude-1": "lost", "claude-2": "lost", "codex-1": "unknown" },
    },
  );
  await openProject(page);
  await openFile(page, "src", "main.cpp");
  await icon(page, "Claude Code").click();
  await expect(page.locator(".toast-text")).toHaveText(
    "2 agent sessions could not be found and left the list: Refactor, Claude Code 2. " +
      "1 agent session cannot be opened now and stays on the list: Codex 1.",
  );
  // The agent pressed starts anew, and the count follows.
  await expect(agents(page).getByRole("tab")).toHaveCount(1);
  expect(await terminals(page)).toMatchObject([
    { agent: "claude", conversation: { resume: false } },
  ]);
  await expect(agents(page).getByTestId("claude-sessions")).toHaveText("1");
  await expect(
    agents(page).locator('.agent-count.waiting[data-testid="codex-sessions"]'),
  ).toHaveText("1");
  expect(await list(page)).toContain("codex-1");
});

for (const [what, options] of [
  ["cannot be read", { list: "fails" }],
  ["never answers", { list: "hangs" }],
  ["was damaged", { damaged: true }],
  ["cannot be opened", { take: "fails" }],
] as const)
  test(`the IDE opens and starts agents when the list of sessions ${what}`, async ({
    page,
  }) => {
    await start(page);
    const damaged = "damaged" in options;
    await keep(page, damaged ? [] : [saved("claude", 1)], options);
    await openProject(page);
    await openFile(page, "src", "main.cpp");
    await expect(code(page, "main.cpp")).toBeVisible();
    if (damaged)
      await expect(page.locator(".toast-text")).toContainText("was damaged");
    await icon(page, "Claude Code").click();
    await expect(agents(page).getByRole("tab")).toHaveText(["Session 1"], {
      timeout: 10_000,
    });
    expect(await terminals(page)).toMatchObject([
      { agent: "claude", conversation: { resume: false } },
    ]);
  });

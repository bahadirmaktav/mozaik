import { expect, type Page } from "@playwright/test";

/** Enough of Tauri for the Agent: each agent's lines are played back for a message. */
export async function fakeAgents(page: Page, recents: unknown[] = []) {
  await page.evaluate(async (recents) => {
    const module = async (path: string) => {
      const loaded =
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path;
      return import(loaded);
    };
    const w = window as any;
    w.isTauri = true;
    w.__invoked = [];
    w.__recents = recents;
    const callbacks: ((event: unknown) => void)[] = [];
    const chats: Record<
      string,
      { channel: number; kind: string; index: number }
    > = {};
    const emit = (id: string, value: unknown) => {
      const chat = chats[id];
      callbacks[chat.channel]({
        index: chat.index++,
        message: { kind: "line", value },
      });
    }; // Claude's answers to the view's own requests, as Claude Code 2.1.358 gives them; its start
    // asks for the context, the usage and the MCP servers itself.
    const control = (args: any) => {
      const servers: { name: string; status: string; scope: string }[] =
        (w.__mcp ??= [
          { name: "serena", status: "pending", scope: "user" },
          { name: "blender", status: "disabled", scope: "user" },
          { name: "plugin:tools", status: "connected", scope: "dynamic" },
        ]);
      const reply = (request_id: string, response: unknown) =>
        setTimeout(
          () =>
            emit(args.id, {
              type: "control_response",
              response: { subtype: "success", request_id, response },
            }),
          10,
        );
      if (args.control === "context")
        reply("mozaik-context", {
          model: "claude-opus-5-6",
          totalTokens: 26823,
          maxTokens: 200000,
        });
      else if (args.control === "usage")
        reply("mozaik-usage", {
          rate_limits: {
            five_hour: {
              utilization: 29,
              resets_at: "2030-01-01T03:00:00+00:00",
            },
            seven_day: {
              utilization: 22,
              resets_at: "2030-01-04T21:00:00+00:00",
            },
            seven_day_opus: null,
          },
        });
      else if (args.control === "mcpStatus") {
        reply("mozaik-mcp-status", {
          mcpServers: servers.map((server) => ({
            ...server,
            source: server.scope === "dynamic" ? "plugin" : "user",
            tools:
              server.status === "connected"
                ? [{ name: "find" }, { name: "edit" }]
                : undefined,
          })),
        });
        // A server that was connecting is connected the next time.
        for (const server of servers)
          if (server.status === "pending") server.status = "connected";
      } else {
        const server = servers.find((s) => s.name === args.server);
        if (server)
          server.status =
            args.control === "mcpDisable" ? "disabled" : "connected";
        reply("mozaik-mcp-change", {});
      }
    };

    const claude = (text: string) => [
      { type: "system", subtype: "init", model: "claude-opus" },
      {
        type: "rate_limit_event",
        rate_limit_info: {
          unifiedWindows: {
            five_hour: {
              utilization: 0.42,
              resetsAt: 1798736400,
              status: "allowed",
            },
            seven_day: {
              utilization: 0.1,
              resetsAt: 1799096400,
              status: "allowed",
            },
          },
        },
      },
      {
        type: "assistant",
        message: {
          id: "m1",
          content: [
            {
              type: "tool_use",
              id: "t1",
              name: "Read",
              input: { file_path: "/work/api/src/main.rs" },
            },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "t1", content: "fn main() {}" },
          ],
        },
      },
      {
        type: "assistant",
        message: {
          id: "m2",
          content: [
            {
              type: "tool_use",
              id: "t2",
              name: "Edit",
              input: {
                file_path: "/work/api/src/main.rs",
                old_string: "fn main() {}",
                new_string: 'fn main() {\n    println!("hi");\n}',
              },
            },
          ],
        },
      },
      {
        type: "control_request",
        request_id: "r1",
        request: {
          subtype: "can_use_tool",
          tool_name: "Edit",
          description: "main.rs",
          input: { file_path: "/work/api/src/main.rs" },
          permission_suggestions: [{ type: "setMode", mode: "acceptEdits" }],
        },
      },
      {
        type: "assistant",
        message: {
          id: "m3",
          content: [
            {
              type: "text",
              text: `You asked: *${text}*\n\n| File | Change |\n| --- | --- |\n| \`src/main.rs\` | prints a greeting |\n\nRun it with \`cargo run\`:\n\n\`\`\`rust\nfn main() {\n    println!("hi");\n}\n\`\`\``,
            },
          ],
          usage: {
            input_tokens: 4,
            cache_read_input_tokens: 41000,
            output_tokens: 120,
          },
        },
      },
      {
        type: "result",
        subtype: "success",
        duration_ms: 4200,
        modelUsage: { "claude-opus": { contextWindow: 200000 } },
      },
    ];
    const codex = () => [
      { method: "turn/started", params: { turn: { id: "turn-1" } } },
      {
        method: "item/started",
        params: {
          item: {
            type: "commandExecution",
            id: "c1",
            command: "cargo test",
            status: "inProgress",
          },
        },
      },
      {
        id: 0,
        method: "item/commandExecution/requestApproval",
        params: {
          itemId: "c1",
          command: "cargo test",
          reason: "Runs the tests",
        },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "commandExecution",
            id: "c1",
            command: "cargo test",
            status: "completed",
            exitCode: 0,
            aggregatedOutput: "test result: ok",
          },
        },
      },
      {
        method: "item/agentMessage/delta",
        params: { itemId: "a1", delta: "All tests " },
      },
      {
        method: "item/completed",
        params: {
          item: { type: "agentMessage", id: "a1", text: "All tests **pass**." },
        },
      },
      {
        method: "thread/tokenUsage/updated",
        params: {
          tokenUsage: {
            last: { inputTokens: 15000, outputTokens: 800 },
            modelContextWindow: 258400,
          },
        },
      },
      {
        method: "account/rateLimits/updated",
        params: {
          rateLimits: {
            primary: {
              usedPercent: 12,
              windowDurationMins: 300,
              resetsAt: 1798736400,
            },
          },
        },
      },
      {
        method: "turn/completed",
        params: { turn: { status: "completed", durationMs: 2500 } },
      },
    ];
    // OpenCode 1.19.6's events, as its `/event` stream sends them.
    const S = "ses_d32202443ffePTQXYGrti1lycq";
    const oc = (type: string, properties: object) => ({ type, properties });
    const opencode = () => [
      oc("message.updated", {
        sessionID: S,
        info: { id: "msg_u", role: "user" },
      }),
      oc("session.status", { sessionID: S, status: { type: "busy" } }),
      oc("message.part.updated", {
        part: {
          id: "prt_t",
          messageID: "msg_a",
          sessionID: S,
          type: "tool",
          tool: "bash",
          callID: "call-1",
          state: { status: "running", input: { command: "npm test" } },
        },
      }),
      oc("permission.asked", {
        id: "per_1",
        sessionID: S,
        permission: "bash",
        patterns: ["npm test"],
        metadata: { command: "npm test" },
        always: ["npm *"],
      }),
      oc("message.part.updated", {
        part: {
          id: "prt_t",
          messageID: "msg_a",
          sessionID: S,
          type: "tool",
          tool: "bash",
          callID: "call-1",
          state: {
            status: "completed",
            input: { command: "npm test" },
            output: "ok",
          },
        },
      }),
      oc("message.part.updated", {
        part: {
          id: "prt_x",
          messageID: "msg_a",
          sessionID: S,
          type: "text",
          text: "Tests **pass**.",
          time: { start: 1, end: 2 },
        },
      }),
      oc("message.updated", {
        sessionID: S,
        info: {
          id: "msg_a",
          role: "assistant",
          providerID: "opencode",
          modelID: "big-pickle",
          tokens: {
            input: 9000,
            output: 200,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
        },
      }),
      oc("session.idle", { sessionID: S }),
    ];
    const rest: Record<string, unknown[]> = {};
    w.__TAURI_INTERNALS__ = {
      invoke: async (command: string, args: any) => {
        w.__invoked.push({ command, ...args, events: undefined });
        switch (command) {
          case "agent_info":
            return {
              claude: "claude",
              codex: "codex",
              opencode: "opencode",
              profiles: w.__profiles ?? [],
            };
          case "agent_claude_accounts":
            return (w.__accounts ??= [
              {
                profile: ".claude",
                loggedIn: true,
                email: "ada@example.com",
                plan: "pro",
                method: "claude.ai",
              },
              {
                profile: ".claude-work",
                loggedIn: false,
                email: null,
                plan: null,
                method: null,
              },
            ]);
          case "agent_claude_auth": {
            const account = w.__accounts.find(
              (a: any) => a.profile === args.profile,
            );
            Object.assign(
              account,
              args.login
                ? { loggedIn: true, email: "lin@example.com", plan: "max" }
                : { loggedIn: false, email: null, plan: null },
            );
            return { ...account };
          }
          case "agent_defaults":
            return args.kind === "claude"
              ? { model: "opus", effort: "medium" }
              : { model: null, effort: null };
          case "agent_take_request": {
            const asked = w.__request ?? null;
            w.__request = null;
            return asked;
          }
          case "agent_opencode_models":
            return ["opencode/big-pickle", "opencode/flint-v1.1-free"].map(
              (id) => ({
                id,
                label: id,
                efforts: [],
                defaultEffort: null,
                isDefault: false,
              }),
            );
          case "agent_codex_models":
            return [
              {
                id: "gpt-6-luna",
                label: "GPT-6 Luna",
                efforts: ["low", "medium", "high"],
                defaultEffort: "medium",
                isDefault: true,
              },
              {
                id: "gpt-5.6-luna",
                label: "GPT-5.6 Luna",
                efforts: ["low", "high"],
                defaultEffort: null,
                isDefault: false,
              },
            ];
          case "agent_start":
            chats[args.id] = {
              channel: args.events.id,
              kind: args.kind,
              index: 0,
            };
            // Claude answers its start with its commands, as its `initialize` does.
            if (args.kind === "claude")
              for (const what of ["context", "usage", "mcpStatus"])
                setTimeout(() => control({ id: args.id, control: what }), 0);
            if (args.kind === "claude")
              setTimeout(
                () =>
                  emit(args.id, {
                    type: "control_response",
                    response: {
                      subtype: "success",
                      request_id: "mozaik-initialize",
                      response: {
                        models: (
                          [
                            ["default", "Default", "claude-opus-5-6"],
                            ["opus", "Opus 5.6", "claude-opus-5-6"],
                            ["sonnet", "Sonnet 5.6", "claude-sonnet-5-6"],
                            ["claude-opus-5-5", "Opus 5.5"],
                            ["claude-haiku-4-5-20251001", "Haiku 4.5"],
                          ] as const
                        )
                          // As an account whose list has no Opus entry.
                          .filter(([id]) => !w.__noOpus || !/opus/.test(id))
                          .map(([value, displayName, resolved]) => ({
                            value,
                            displayName,
                            resolvedModel:
                              value === "default" && w.__noOpus === "sonnet"
                                ? "claude-sonnet-5-6"
                                : (resolved ?? value),
                            description:
                              value === "default" ? "Opus 5.6 · Everyday" : "",
                            overflow: resolved ? undefined : true,
                            supportedEffortLevels: value.includes("haiku")
                              ? undefined
                              : ["low", "medium", "high", "xhigh", "max"],
                          })),
                        commands: [
                          {
                            name: "compact",
                            description:
                              "Free up context by summarizing the conversation so far",
                            argumentHint: "<optional instructions>",
                          },
                          {
                            name: "context",
                            description: "Visualize current context usage",
                          },
                          { name: "doctor", description: "Check the install" },
                          ...Array.from({ length: 57 }, (_, n) => ({
                            name: `skill-${n}`,
                            description: "A skill",
                          })),
                        ],
                      },
                    },
                  }),
                30,
              );
            if (args.kind === "opencode")
              setTimeout(
                () =>
                  emit(args.id, {
                    type: "mozaik.ready",
                    properties: {
                      commands: [
                        { name: "review", description: "Review changes" },
                      ],
                      model: "opencode/big-pickle",
                      sizes: { "opencode/big-pickle": 200000 },
                    },
                  }),
                30,
              );
            if (args.kind === "opencode") return S;
            // A conversation continued keeps its id.
            if (args.kind === "claude" && args.resume) return args.session;
            return args.kind === "codex"
              ? "01a2cd42-f690-7ad0-aacb-8c3f4c6cddc8"
              : "11111111-2222-4333-8444-555555555555";
          case "agent_send": {
            const kind = chats[args.id].kind;
            const lines =
              kind === "codex"
                ? codex()
                : kind === "opencode"
                  ? opencode()
                  : claude(args.text);
            const cut = kind === "opencode" ? 4 : 6;
            setTimeout(
              () => lines.slice(0, cut).forEach((l) => emit(args.id, l)),
              50,
            );
            rest[args.id] = lines.slice(cut);
            return null;
          }
          case "agent_command":
            if (chats[args.id].kind === "opencode") {
              setTimeout(
                () =>
                  [
                    oc("session.status", {
                      sessionID: S,
                      status: { type: "busy" },
                    }),
                    oc("message.part.updated", {
                      part: {
                        id: "prt_r",
                        messageID: "msg_r",
                        sessionID: S,
                        type: "text",
                        text: "The **review** found nothing.",
                        time: { start: 1, end: 2 },
                      },
                    }),
                    oc("session.idle", { sessionID: S }),
                  ].forEach((l) => emit(args.id, l)),
                50,
              );
              return null;
            }
            setTimeout(
              () =>
                [
                  {
                    method: "turn/started",
                    params: { turn: { id: "turn-2" } },
                  },
                  {
                    method: "item/completed",
                    params: {
                      item: {
                        type: "exitedReviewMode",
                        id: "rv",
                        review: "**No issues** in the changes.",
                      },
                    },
                  },
                  {
                    method: "turn/completed",
                    params: { turn: { status: "completed", durationMs: 900 } },
                  },
                ].forEach((l) => emit(args.id, l)),
              50,
            );
            return null;
          case "agent_control":
            control(args);
            return null;
          case "agent_permission":
            setTimeout(
              () => rest[args.id].forEach((l) => emit(args.id, l)),
              50,
            );
            return null;
          case "agent_conversations":
            if (args.kind !== "claude") return [];
            if (args.profile)
              return [
                {
                  id: "bbbbbbbb-0000-4000-8000-000000000001",
                  title: "Work account",
                  named: true,
                  modified: Date.now() - 60000,
                },
              ];
            return [
              {
                id: "aaaaaaaa-0000-4000-8000-000000000001",
                title: "Fix the login bug",
                named: false,
                modified: Date.now() - 5 * 60000,
              },
              {
                id: "aaaaaaaa-0000-4000-8000-000000000002",
                title: "Release notes",
                named: true,
                modified: Date.now() - 3 * 3600000,
              },
            ];
          case "agent_branches":
            return args.folders.map((f: string) => w.__branches?.[f] ?? null);
          case "agent_folders":
            return ["/work/tools"];
          case "agent_claim_panel":
            return true;
          case "agent_recents":
            return w.__recents;
          case "agent_remember": {
            const { touch, ...recent } = args;
            const known = w.__recents.some(
              (r: any) => r.session === args.session,
            );
            const used = { ...recent, used: Date.now() };
            w.__recents = !known
              ? [...w.__recents, used]
              : w.__recents.map((r: any) =>
                  r.session !== args.session
                    ? r
                    : touch
                      ? used
                      : { ...r, title: args.title },
                );
            return null;
          }
          case "agent_forget":
            w.__recents = w.__recents.filter(
              (r: any) => r.session !== args.session,
            );
            return null;
          case "agent_transcript":
            if (w.__transcript) return w.__transcript;
            if (args.kind === "codex")
              return [
                {
                  method: "item/completed",
                  params: {
                    item: {
                      type: "userMessage",
                      id: "u",
                      content: [{ type: "text", text: "Migrate the API" }],
                    },
                  },
                },
                {
                  method: "item/completed",
                  params: {
                    item: { type: "agentMessage", id: "a", text: "Migrated." },
                  },
                },
              ];
            return [
              { type: "user", message: { content: "Fix the login bug" } },
              {
                type: "assistant",
                message: {
                  id: "x",
                  content: [{ type: "text", text: "Fixed." }],
                },
              },
            ];
        }
        return null;
      },
      transformCallback: (callback: (event: unknown) => void) =>
        callbacks.push(callback) - 1,
    };
    const workspace = await module("/src/plugins/contract/workspace.ts");
    workspace.setFolderBrowser(async () => "/work/api");
  }, recents);
}

export async function openAgent(page: Page) {
  await page.keyboard.press("Control+Shift+Quote");
  await page.getByRole("combobox", { name: "Search tools" }).fill("agent");
  await page.keyboard.press("Enter");
  await expect(page.locator(".agent")).toBeVisible();
}
export const shoot = (page: Page, name: string) =>
  process.env.AGENT_SHOTS
    ? page.screenshot({ path: `${process.env.AGENT_SHOTS}/${name}.png` })
    : Promise.resolve();
/** Starts a session from the list: New session, the agent, then Browse… in the palette. */
export async function start(page: Page, agent: "Claude Code" | "Codex") {
  await page
    .getByRole("navigation", { name: "Sessions" })
    .getByRole("button", { name: "New session", exact: true })
    .click();
  await page.getByRole("menuitem", { name: agent }).click();
  await expect(page.getByText("Browse…")).toBeVisible();
  await page.keyboard.press("Enter");
}
export const invoked = (page: Page, command: string) =>
  page.evaluate(
    (name) => (window as any).__invoked.filter((c: any) => c.command === name),
    command,
  );

import { createRoot } from "react-dom/client";
import { CommandPalette } from "./CommandPalette";

/**
 * A choice in the command palette's place with its question shown whole above the list, as
 * VS Code's quick picks ask: a new SSH host's fingerprint, copying the remote agent. Answers
 * the chosen id, or null when cancelled. Mounted on its own so any module can ask.
 */
export function askChoice(
  title: string,
  message: string,
  items: { id: string; label: string; detail?: string }[],
): Promise<string | null> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  return new Promise((resolve) => {
    const done = (answer: string | null) => {
      root.unmount();
      host.remove();
      resolve(answer);
    };
    root.render(
      <CommandPalette
        title={title}
        message={message}
        commands={items.map((item) => ({ ...item, run: () => {} }))}
        onPick={(item) => done(item.id)}
        onCancel={() => done(null)}
      />,
    );
  });
}

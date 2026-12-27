import { createRoot } from "react-dom/client";
import { NamePrompt } from "./NamePrompt";

/**
 * Asks for a line of text in the command palette's place, outside the App's own dialogs:
 * a host to connect to, or `ssh`'s password (`secret`). Answers the text, or null when
 * cancelled. Mounted on its own so any module can ask.
 */
export function askText(options: {
  title: string;
  placeholder: string;
  action: string;
  secret?: boolean;
  /** The question, shown whole above the field. */
  message?: string;
  /** Choices listed under the field; a click fills it in. */
  existing?: string[];
  existingCaption?: string;
}): Promise<string | null> {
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
      <NamePrompt
        title={options.title}
        placeholder={options.placeholder}
        secret={options.secret}
        message={options.message}
        existing={options.existing}
        existingCaption={options.existingCaption}
        action={() => options.action}
        onSubmit={(text) => done(text)}
        onCancel={() => done(null)}
      />,
    );
  });
}

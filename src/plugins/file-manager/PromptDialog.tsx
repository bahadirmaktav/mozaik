import { useState } from "react";
import { Dialog } from "../../components/Dialog";
import { type Prompt } from "./parts";

export function cancelPrompt(prompt: Prompt | null) {
  if (prompt?.kind === "conflict") prompt.resolve("cancel");
  if (prompt?.kind === "confirm") prompt.resolve(false);
}

export function PromptDialog({ prompt }: { prompt: Prompt }) {
  const [all, setAll] = useState(false);
  if (prompt.kind === "confirm")
    return (
      <Dialog title={prompt.title} onCancel={() => prompt.resolve(false)}>
        <p>{prompt.message}</p>
        <div className="dialog-actions">
          <button data-autofocus onClick={() => prompt.resolve(false)}>
            Cancel
          </button>
          <button className="danger" onClick={() => prompt.resolve(true)}>
            {prompt.action}
          </button>
        </div>
      </Dialog>
    );
  const { conflict, remaining } = prompt;
  const kind = (directory: boolean) => (directory ? "folder" : "file");
  const decide = (resolution: "replace" | "keepBoth" | "skip") =>
    prompt.resolve({ resolution, all });
  return (
    <Dialog
      title="Item already exists"
      onCancel={() => prompt.resolve("cancel")}
    >
      <p>
        A {kind(conflict.targetDirectory)} named “{conflict.name}” already
        exists in the destination. Replace moves the existing{" "}
        {kind(conflict.targetDirectory)} to the Trash.
      </p>
      {remaining > 0 && (
        <label className="fm-apply-all">
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => setAll(e.target.checked)}
          />{" "}
          Do this for the remaining {remaining}{" "}
          {remaining === 1 ? "conflict" : "conflicts"}
        </label>
      )}
      <div className="dialog-actions">
        <button onClick={() => prompt.resolve("cancel")}>Cancel</button>
        <button data-autofocus onClick={() => decide("skip")}>
          Skip
        </button>
        <button onClick={() => decide("keepBoth")}>Keep both</button>
        <button className="danger" onClick={() => decide("replace")}>
          Replace
        </button>
      </div>
    </Dialog>
  );
}

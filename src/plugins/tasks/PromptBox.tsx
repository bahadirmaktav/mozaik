import { useState } from "react";
import { TrashIcon } from "../../components/Icons";
import { Markdown } from "../../components/Markdown";
import type { SavedPrompt, Task } from "../../services/tasks";
import { confirmAction, report } from "../contract/workspace";
import { commit, setDraft, tasks, useTasks } from "./store";

/**
 * What the user adds to a task's prompt: Markdown, with Edit and Preview in its box as the
 * description has, and the prompts saved to be added to other tasks too (decision 055).
 */
export function PromptBox({ task, extra }: { task: Task; extra: string }) {
  const [mode, setMode] = useState<"edit" | "preview">(
    extra.trim() ? "preview" : "edit",
  );
  const [listed, setListed] = useState(false);
  const change = (text: string) => setDraft(task.id, "agentPrompt", text);
  return (
    <div className="task-start-field">
      <span className="saved-prompts-title">
        Additional prompt
        <button
          type="button"
          aria-expanded={listed}
          onClick={() => setListed(!listed)}
        >
          Saved Prompts
        </button>
      </span>
      {listed && (
        <SavedPrompts
          text={extra}
          onAdd={(prompt) => {
            const own = extra.trimEnd();
            change(own ? `${own}\n\n${prompt.text}` : prompt.text);
            void commit(task.id, "agentPrompt");
          }}
        />
      )}
      <div className="task-description-box">
        <div className="task-modes" role="group" aria-label="Prompt">
          <button
            type="button"
            aria-pressed={mode === "edit"}
            onClick={() => setMode("edit")}
          >
            Edit
          </button>
          <button
            type="button"
            aria-pressed={mode === "preview"}
            onClick={() => setMode("preview")}
          >
            Preview
          </button>
        </div>
        {mode === "edit" ? (
          <textarea
            className="task-markdown"
            aria-label="Prompt (Markdown)"
            placeholder="Instructions for the agent, added after the task's description"
            spellCheck={false}
            value={extra}
            onChange={(event) => change(event.target.value)}
            onBlur={() => void commit(task.id, "agentPrompt")}
          />
        ) : (
          <Markdown
            source={extra}
            className="task-preview"
            label="Prompt preview"
            empty="Nothing added"
          />
        )}
      </div>
    </div>
  );
}

/** A press adds a saved prompt to the text; the field below saves the text under a name. */
function SavedPrompts({
  text,
  onAdd,
}: {
  text: string;
  onAdd: (prompt: SavedPrompt) => void;
}) {
  const { document } = useTasks("");
  const prompts = document?.preferences.prompts ?? [];
  const [name, setName] = useState("");
  const taken = prompts.find(
    (prompt) => prompt.name.toLowerCase() === name.trim().toLowerCase(),
  );
  async function save() {
    if (
      taken &&
      !(await confirmAction(
        "Replace saved prompt",
        `The saved prompt “${taken.name}” gets the text of this task's additional prompt.`,
        "Replace",
      ))
    )
      return;
    const error = await tasks.savePrompt(name.trim(), text, !!taken);
    if (error === null) setName("");
    else report(error);
  }
  async function remove(prompt: SavedPrompt) {
    const sure = await confirmAction(
      "Delete saved prompt",
      `Delete the saved prompt “${prompt.name}”? Tasks it was added to keep their text.`,
      "Delete",
    );
    if (!sure) return;
    const error = await tasks.deletePrompt(prompt.name);
    if (error !== null) report(error);
  }
  return (
    <div className="saved-prompts" role="group" aria-label="Saved prompts">
      {prompts.map((prompt) => (
        <div key={prompt.name} className="saved-prompt">
          <button
            type="button"
            className="saved-prompt-add"
            title={prompt.text}
            onClick={() => onAdd(prompt)}
          >
            {prompt.name}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={`Delete saved prompt ${prompt.name}`}
            title="Delete"
            onClick={() => void remove(prompt)}
          >
            <TrashIcon />
          </button>
        </div>
      ))}
      <form
        className="saved-prompt"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && text.trim()) void save();
        }}
      >
        <input
          aria-label="Name of the saved prompt"
          placeholder={
            text.trim()
              ? "Name to save the text below"
              : "Write a prompt below to save it"
          }
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button disabled={!name.trim() || !text.trim()}>Save</button>
      </form>
    </div>
  );
}

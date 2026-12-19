import { useRef, useState } from "react";
import { TrashIcon } from "../../components/Icons";
import { useDismiss } from "../../components/Menu";
import { Markdown } from "../../components/Markdown";
import type { SavedPrompt, Task } from "../../services/tasks";
import { confirmAction, report } from "../contract/workspace";
import { commit, setDraft, tasks, useTasks } from "./store";

/**
 * What the user adds to a task's prompt: its own Markdown, with Edit and Preview in its box as
 * the description has, and the saved prompts picked for it (decision 055).
 */
export function PromptBox({ task, extra }: { task: Task; extra: string }) {
  const [mode, setMode] = useState<"edit" | "preview">(
    extra.trim() ? "preview" : "edit",
  );
  const change = (text: string) => setDraft(task.id, "agentPrompt", text);
  return (
    <>
      <div className="task-start-field">
        <span>Additional prompt</span>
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
        <SavePrompt text={extra} />
      </div>
      <SavedPrompts task={task} />
    </>
  );
}

/** The saved prompts as a closed list that names the picked ones; open, each has a checkbox. */
function SavedPrompts({ task }: { task: Task }) {
  const { document } = useTasks("");
  const prompts = document?.preferences.prompts ?? [];
  const picked = task.agentPrompts ?? [];
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(field, () => setOpen(false));
  const shown = open && prompts.length > 0;
  const summary = !prompts.length
    ? "No saved prompts"
    : picked.length
      ? prompts
          .map((prompt) => prompt.name)
          .filter((name) => picked.includes(name))
          .join(", ")
      : "None selected";
  async function remove(prompt: SavedPrompt) {
    const sure = await confirmAction(
      "Delete saved prompt",
      `Delete the saved prompt “${prompt.name}”? Tasks that have it picked lose it; started agents keep their text.`,
      "Delete",
    );
    if (!sure) return;
    const error = await tasks.deletePrompt(prompt.name);
    if (error !== null) report(error);
  }
  return (
    <div className="task-start-field">
      <span>Saved prompts</span>
      <div
        ref={field}
        className="saved-prompts"
        onKeyDown={(event) => {
          // Closes the list, not the details.
          if (event.key !== "Escape" || !shown) return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }}
        onBlur={(event) => {
          // Tab out of the list closes it; a press on nothing focusable does not.
          const next = event.relatedTarget;
          if (next && !event.currentTarget.contains(next)) setOpen(false);
        }}
      >
        <button
          ref={button}
          type="button"
          className="saved-prompts-field"
          aria-label={`Saved prompts: ${summary}`}
          aria-expanded={shown}
          disabled={!prompts.length}
          title={picked.length ? summary : undefined}
          onClick={() => setOpen(!open)}
        >
          <span className={picked.length ? undefined : "muted"}>{summary}</span>
          <span className="saved-prompts-arrow" aria-hidden="true">
            ▾
          </span>
        </button>
        {shown && (
          <div
            className="saved-prompts-list"
            role="group"
            aria-label="Saved prompts"
          >
            {prompts.map((prompt) => (
              <div key={prompt.name} className="saved-prompt">
                <label className="saved-prompt-pick" title={prompt.text}>
                  <input
                    type="checkbox"
                    checked={picked.includes(prompt.name)}
                    onChange={(event) =>
                      void tasks.update(task.id, {
                        agentPrompts: event.target.checked
                          ? [...picked, prompt.name]
                          : picked.filter((name) => name !== prompt.name),
                      })
                    }
                  />
                  <span>{prompt.name}</span>
                </label>
                <button
                  type="button"
                  className="task-icon-action"
                  aria-label={`Delete saved prompt ${prompt.name}`}
                  title="Delete"
                  onClick={() => void remove(prompt)}
                >
                  <TrashIcon />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Saves the task's additional prompt under a name, to be picked for any task. */
function SavePrompt({ text }: { text: string }) {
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
  return (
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
            ? "Name to save the text above"
            : "Write a prompt above to save it"
        }
        maxLength={80}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <button aria-label="Save prompt" disabled={!name.trim() || !text.trim()}>
        Save
      </button>
    </form>
  );
}

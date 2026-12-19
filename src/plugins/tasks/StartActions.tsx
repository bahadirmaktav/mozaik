import { createPortal } from "react-dom";
import { PlayIcon } from "../../components/Icons";
import { DateTimeField } from "./DateTimeField";

/**
 * Start work's actions, drawn in the details' header so they are there on every tab: the time
 * to start at (none: at once) and Start, which is Schedule once a time is chosen.
 */
export function StartActions({
  header,
  runAt,
  setRunAt,
  busy,
  blocked,
  start,
}: {
  header: HTMLElement | null;
  runAt: string;
  setRunAt: (value: string) => void;
  busy: boolean;
  /** Why the work cannot start yet, said on hover. */
  blocked: string | null;
  start: () => void;
}) {
  if (!header) return null;
  const name = runAt ? "Schedule" : "Start";
  return createPortal(
    <>
      <DateTimeField
        label="Start time"
        empty="now"
        title="Start time: choose a date and time to schedule the agent for, while Mozaik runs"
        value={runAt}
        onChange={setRunAt}
      />
      <button
        type="button"
        className="task-icon-action primary"
        aria-label={name}
        title={
          blocked ??
          (runAt ? "Schedule the agent for this time" : "Start the agent now")
        }
        disabled={busy || !!blocked}
        onClick={start}
      >
        <PlayIcon />
      </button>
    </>,
    header,
  );
}

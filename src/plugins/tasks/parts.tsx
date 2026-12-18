import { type CSSProperties } from "react";
import { priorityLabel, type Task } from "../../services/tasks";
import { type PriorityLevel } from "./model";

/** A label's color for its chip. */
export const tint = (color: string) =>
  ({ "--label-color": color }) as CSSProperties;

export type Prompt =
  | { kind: "delete-task"; task: Task }
  | { kind: "clear-done"; tasks: Task[]; scope: string }
  | null;

/** What a new task is: one typed here, or a JIRA issue the user picks. */
export type AddKind = "local" | "jira";

/** Where a task comes from: JIRA or Mozaik. */
export const sourceLabel = (task: Task) =>
  task.jira ? `JIRA ${task.jira.key}` : "Local";

export const priorityText = (task: Task) =>
  task.jira
    ? task.jira.priorityName || "No priority"
    : priorityLabel[task.priority];

/** Chevrons up for the high levels, down for the low ones, two lines for medium (as JIRA draws them). */
const priorityPaths: Record<PriorityLevel, string> = {
  highest: "M2 6.5L6 3l4 3.5M2 10L6 6.5l4 3.5",
  high: "M2 8L6 4.5 10 8",
  medium: "M2.5 4.5h7M2.5 7.5h7",
  low: "M2 4L6 7.5 10 4",
  lowest: "M2 2L6 5.5l4-3.5M2 5.5L6 9l4-3.5",
};

/** A card's priority: an icon in its color, named for screen readers and on hover. Without a
 * name it only decorates a field that already says the priority (the details). */
export function PriorityIcon({
  level,
  name,
}: {
  level: PriorityLevel;
  name?: string;
}) {
  return (
    <span
      className={`task-priority priority-${level}`}
      {...(name
        ? {
            role: "img",
            "aria-label": `Priority: ${name}`,
            title: `Priority: ${name}`,
          }
        : { "aria-hidden": true })}
    >
      <svg
        viewBox="0 0 12 12"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={priorityPaths[level]} />
      </svg>
    </span>
  );
}

/** The local date and time of a refresh, always as `05/12/2026-08:53`. */
export function refreshTime(at: Date) {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(at.getDate())}/${two(at.getMonth() + 1)}/${at.getFullYear()}-${two(at.getHours())}:${two(at.getMinutes())}`;
}

export const scheduleTime = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

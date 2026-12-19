import {
  type AgentDefaults,
  type Status,
  type Task,
  type TasksDocument,
} from "../../services/tasks";
import {
  branchSlug,
  fillBranch,
  labelAgentDefaults,
  addedPrompt,
  agentPrompt,
} from "./model";
import { agentScheduleFor, agentSessionFor, agentMove } from "./agentSessions";
import { askDiscard, failureText, finishWork } from "./SessionView";
import { report } from "../contract/workspace";
import {
  taskAgentsBackend,
  taskSchedulesBackend,
} from "../../services/taskAgents";
import {
  commit,
  current as savedDocument,
  discardDraft,
  draftOf,
  tasks,
} from "./store";

/**
 * A task moved to another column by hand, on the board or with its Status (decision 047).
 * With agent work, what the move means is done first (`agentMove`): its commit, Finish, or the
 * end of its session. A task without agent work moves freely, but To Do → In Progress starts
 * its agent when Start work choices were kept for it. `move` places it (or changes its status).
 */
export async function changeColumn(
  doc: TasksDocument,
  task: Task,
  status: Status,
  move: () => Promise<unknown>,
) {
  const session = agentSessionFor(task.id);
  if (session) {
    const next = agentMove(session, task.status, status);
    if (next.kind === "refused") report(next.why);
    else if (next.kind === "plain") await move();
    else
      try {
        if (next.kind === "finish") await finishWork(session);
        else if (next.kind === "review")
          await taskAgentsBackend.toReview(task.id);
        else if (next.kind === "publish")
          await taskAgentsBackend.retryPublish(task.id);
        else if (await askDiscard(session))
          await tasks.cancelWork(task.id, move);
      } catch (failure) {
        report(failureText(failure));
      }
    return;
  }
  if (status === task.status) {
    await move();
    return;
  }
  if (
    task.status === "todo" &&
    status === "in_progress" &&
    (await startKept(doc, task)) !== "none"
  )
    return;
  await move();
}

/**
 * Start work with the choices kept for the task: those made in its details, or else those
 * its label kept, which the details offer too; the prompt as the details show it. "none":
 * nothing was kept, so the card just moves. A start that cannot run is reported and the card
 * stays in To Do. A start waiting for its time is replaced by this one.
 */
async function startKept(
  doc: TasksDocument,
  task: Task,
): Promise<"none" | "started" | "failed"> {
  const slug = branchSlug(task);
  const label = task.agentStart ? null : labelAgentDefaults(doc, task);
  const kept: AgentDefaults | null =
    task.agentStart ??
    (label && {
      ...label.defaults,
      branch: label.defaults.branch
        ? fillBranch(label.defaults.branch, slug)
        : undefined,
    });
  if (!kept) return "none";
  const branch = kept.branch?.trim() || `mozaik/${slug}`;
  const picked = {
    model: kept.model ?? null,
    effort: kept.effort ?? null,
    profile: (kept.provider === "claude" && kept.profile) || null,
  };
  try {
    if (draftOf(task.id, "agentPrompt")) await commit(task.id, "agentPrompt");
    const latest = savedDocument() ?? doc;
    const current = latest.tasks.find((item) => item.id === task.id) ?? task;
    const extra = addedPrompt(current, latest.preferences.prompts);
    const prompt = agentPrompt(current, extra);
    const replaceSchedule = async () => {
      if (agentScheduleFor(task.id)) await taskSchedulesBackend.cancel(task.id);
    };
    if (kept.mode === "local") {
      if (!kept.repository)
        throw new Error("Choose the repository in the task's details first");
      const branches = await taskAgentsBackend.localBranches(kept.repository);
      const existingBranch = branches.local.includes(branch);
      const baseRef = kept.baseRef || branches.current || "";
      if (!existingBranch && !baseRef)
        throw new Error("Choose the base branch in the task's details first");
      await replaceSchedule();
      await taskAgentsBackend.startLocal({
        taskId: task.id,
        provider: kept.provider,
        repository: kept.repository,
        baseRef,
        branch,
        existingBranch,
        prompt,
        extraPrompt: extra,
        ...picked,
      });
    } else if (kept.mode === "folder") {
      await replaceSchedule();
      await taskAgentsBackend.startFolder({
        taskId: task.id,
        provider: kept.provider,
        prompt,
        extraPrompt: extra,
        ...picked,
      });
    } else {
      if (!kept.projectId || !kept.targetBranch)
        throw new Error(
          "Choose the project and target branch in the task's details first",
        );
      await replaceSchedule();
      await taskAgentsBackend.startRemote({
        taskId: task.id,
        provider: kept.provider,
        projectId: kept.projectId,
        targetBranch: kept.targetBranch,
        sourceBranch: branch,
        prompt,
        extraPrompt: extra,
        ...picked,
      });
    }
    return "started";
  } catch (failure) {
    report(`Start work: ${failureText(failure)}`);
    return "failed";
  }
}

/** Saves a task's title and description drafts; an empty title keeps the previous one. */
export async function saveDrafts(id: string) {
  const title = draftOf(id, "title");
  if (title && !title.value.trim()) discardDraft(id, "title");
  const saved = await Promise.all([
    commit(id, "title"),
    commit(id, "descriptionMarkdown"),
  ]);
  return saved.every(Boolean);
}

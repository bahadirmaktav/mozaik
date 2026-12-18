import { useEffect, useRef, useState } from "react";
import { type AgentDefaults, type Task } from "../../services/tasks";
import {
  branchSlug,
  branchTemplate,
  fillBranch,
  agentPrompt,
  extraPrompt,
} from "./model";
import { Markdown } from "../../components/Markdown";
import { Select } from "./Select";
import { DateTimeField } from "./DateTimeField";
import { failureText } from "./SessionView";
import { browseFolder, pick, report } from "../contract/workspace";
import { baseName, plainPath } from "../../lib/paths";
import { preferencesBackend } from "../../services/preferences";
import {
  taskAgentsBackend,
  taskSchedulesBackend,
  type AgentModel,
  type ClaudeProfile,
  type AgentProvider,
  type ScheduledStart,
  type LocalBranches,
  type StartLocalRequest,
  type StartRemoteRequest,
} from "../../services/taskAgents";
import {
  taskGitlabBackend,
  type GitLabProject,
} from "../../services/taskGitlab";
import { gitlabConnected, useIntegrations } from "./integrations";
import { commit, draftOf, setDraft, tasks } from "./store";
import { scheduleInputTime } from "./AgentSetup";

/** Models per provider, asked once per session: listing Codex's starts its app-server. */
const agentModels = new Map<AgentProvider, Promise<AgentModel[]>>();

/** Cancelling replaces the schedule with the form. Keep exactly what that schedule contained
 * so the remounted form does not lose a typed branch (or any of its other choices). */
export const cancelledScheduleStarts = new Map<
  string,
  { at: number; start: ScheduledStart }
>();

function loadModels(provider: AgentProvider) {
  let models = agentModels.get(provider);
  if (!models) {
    models = taskAgentsBackend.models(provider);
    agentModels.set(provider, models);
    models.catch(() => agentModels.delete(provider));
  }
  return models;
}

/** The branch name rule of Settings → Tasks, followed as it changes. */
function useBranchRule() {
  const [rule, setRule] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void preferencesBackend
      .get()
      .then((preferences) => live && setRule(preferences.taskBranchRule))
      .catch(() => {});
    const unlisten = preferencesBackend.onChange(
      (preferences) => live && setRule(preferences.taskBranchRule),
    );
    return () => {
      live = false;
      void unlisten.then((stop) => stop());
    };
  }, []);
  return rule;
}

/** Whether a branch name matches the rule. A rule JavaScript cannot read (RE2 syntax it
 * lacks) is left to Rust's check on start. */
function followsRule(rule: string, branch: string) {
  try {
    return new RegExp(rule, "u").test(branch);
  } catch {
    return true;
  }
}

/** Start work in the task's panel; the started session replaces it. */
export function StartWorkForm({
  task,
  kept,
}: {
  task: Task;
  /** The settings one of the task's labels kept from an earlier start, offered here. */
  kept: { label: string; defaults: AgentDefaults } | null;
}) {
  const [started, setStarted] = useState(false);
  const { gitlab } = useIntegrations();
  const slug = branchSlug(task);
  const cancelled = cancelledScheduleStarts.get(task.id);
  const cancelledRequest = cancelled?.start.request;
  const cancelledLocal =
    cancelled?.start.mode === "local" ? cancelled.start.request : null;
  const cancelledRemote =
    cancelled?.start.mode === "remote" ? cancelled.start.request : null;
  /** The choices made here before, kept with the task; else those a label kept. */
  const saved = task.agentStart;
  const initial = saved ?? kept?.defaults;
  const keptBranch = saved
    ? (saved.branch ?? null)
    : kept?.defaults.branch
      ? fillBranch(kept.defaults.branch, slug)
      : null;
  /** The user changed a choice here: from then on the form's choices are kept with the task. */
  const touched = useRef(false);
  const touch =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      touched.current = true;
      set(value);
    };
  /** What a label kept that waits for its list (models, branches, projects) to load. */
  const pending = useRef<Partial<AgentDefaults>>({
    ...initial,
    ...(cancelledRequest && {
      provider: cancelledRequest.provider,
      model: cancelledRequest.model ?? undefined,
      effort: cancelledRequest.effort ?? undefined,
    }),
    ...(cancelledLocal && {
      mode: "local" as const,
      repository: cancelledLocal.repository,
      baseRef: cancelledLocal.baseRef,
      branch: cancelledLocal.branch,
    }),
    ...(cancelledRemote && {
      mode: "remote" as const,
      projectId: cancelledRemote.projectId,
      targetBranch: cancelledRemote.targetBranch,
      branch: cancelledRemote.sourceBranch,
    }),
  });
  const [mode, setMode] = useState<"local" | "remote">(
    cancelled?.start.mode ?? initial?.mode ?? "local",
  );
  const [provider, setProvider] = useState<AgentProvider>(
    cancelledRequest?.provider ?? initial?.provider ?? "codex",
  );
  const [models, setModels] = useState<AgentModel[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [profiles, setProfiles] = useState<ClaudeProfile[]>([]);
  const [profile, setProfile] = useState(
    (cancelledRequest ? cancelledRequest.profile : initial?.profile) ?? "",
  );
  const [repository, setRepository] = useState(
    cancelledLocal?.repository ?? initial?.repository ?? "",
  );
  const [branches, setBranches] = useState<LocalBranches | null>(null);
  const [baseRef, setBaseRef] = useState("");
  const defaultBranch = `mozaik/${slug}`;
  const [branch, setBranch] = useState(
    cancelledLocal?.branch ||
      (initial?.mode === "local" && keptBranch) ||
      defaultBranch,
  );
  // A typed name that is one of the repository's local branches checks that branch out;
  // any other name is a new branch from the base branch.
  const existingBranch = !!branches?.local.includes(branch.trim());
  const [projects, setProjects] = useState<GitLabProject[] | null>(null);
  const [projectId, setProjectId] = useState(0);
  const [remoteBranches, setRemoteBranches] = useState<string[] | null>(null);
  const [targetBranch, setTargetBranch] = useState("");
  const [sourceBranch, setSourceBranch] = useState(
    cancelledRemote?.sourceBranch ||
      (initial?.mode === "remote" && keptBranch) ||
      defaultBranch,
  );
  /** The agent is given the task (its title and description; a JIRA task's key, summary and
   * JIRA's description), then what the user writes at the form's end, saved with the task.
   * How it works (on its own, without asking) is Rust's instruction to every agent. */
  const promptDraft = draftOf(task.id, "agentPrompt");
  const extra = promptDraft?.value ?? extraPrompt(task);
  const prompt = agentPrompt(task, extra);
  // As the description: shown as Markdown when there is text, Edit to change it.
  const [promptMode, setPromptMode] = useState<"edit" | "preview">(
    extra.trim() ? "preview" : "edit",
  );
  /** Empty: Start runs now; otherwise the local date and time it runs at (Schedule). */
  const [runAt, setRunAt] = useState(() =>
    cancelled ? scheduleInputTime(cancelled.at) : "",
  );
  const [busy, setBusy] = useState(false);
  // A new branch must follow the branch name rule (Rust checks it again on start).
  const branchRule = useBranchRule();
  const newBranch =
    mode === "local"
      ? existingBranch
        ? ""
        : branch.trim()
      : sourceBranch.trim();
  const ruleRefuses =
    !!branchRule && !!newBranch && !followsRule(branchRule, newBranch);
  const gitlabReady = gitlabConnected(gitlab) && !!gitlab?.group;
  // A task works on a branch of its own: not the one it starts from (or, in GitLab, the one
  // its merge request targets), and not one Git already has checked out in a worktree (the
  // repository's own folder included). Rust refuses both again on start.
  const branchConflict =
    mode === "local"
      ? !branches || !branch.trim()
        ? null
        : branches.checkedOut.includes(branch.trim())
          ? `${branch.trim()} is checked out in another worktree; give the task a new branch.`
          : branch.trim() === baseRef
            ? "The branch must differ from the base branch; give the task a new branch."
            : null
      : targetBranch && sourceBranch.trim() === targetBranch
        ? "The source branch must differ from the target branch; give the task a new branch."
        : null;

  useEffect(() => {
    let live = true;
    setModels(null);
    setModelsError(null);
    setModel("");
    setEffort("");
    loadModels(provider).then(
      (found) => {
        if (!live) return;
        setModels(found);
        // A label's model and effort, once, when its agent's models are known.
        const { model: keptModel, effort: keptEffort } = pending.current;
        pending.current.model = pending.current.effort = undefined;
        if (keptModel && found.some((item) => item.id === keptModel))
          setModel(keptModel);
        if (keptEffort) setEffort(keptEffort);
      },
      (failure) => {
        if (!live) return;
        setModels([]);
        setModelsError(failureText(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [provider]);
  // Read with each form: a profile may have been added since.
  useEffect(() => {
    if (provider !== "claude") return;
    let live = true;
    taskAgentsBackend.claudeProfiles().then(
      (found) => live && setProfiles(found),
      // Without the list Claude's own choice stays.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [provider]);
  const pickedProfile = provider === "claude" ? profile : "";
  /** Without a picked model the effort levels are the provider's default model's. */
  const effortModel =
    models?.find((item) => item.id === model) ??
    (model
      ? undefined
      : (models?.find((item) => item.isDefault) ?? models?.[0]));
  const efforts = provider === "opencode" ? [] : (effortModel?.efforts ?? []);
  useEffect(() => {
    if (effort && !efforts.includes(effort)) setEffort("");
  }, [effort, efforts]);

  useEffect(() => {
    setBranches(null);
    if (!repository) return;
    let live = true;
    void taskAgentsBackend.localBranches(repository).then(
      (found) => {
        if (!live) return;
        setBranches(found);
        const all = [...found.local, ...found.remote];
        const keptRef = pending.current.baseRef;
        pending.current.baseRef = undefined;
        setBaseRef(
          (keptRef && all.includes(keptRef) ? keptRef : null) ??
            found.current ??
            ["main", "master", "origin/main", "origin/master"].find((name) =>
              all.includes(name),
            ) ??
            all[0] ??
            "",
        );
      },
      (failure) => live && report(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [repository]);

  useEffect(() => {
    if (mode !== "remote" || !gitlabReady || projects) return;
    let live = true;
    void taskGitlabBackend.projects().then(
      (found) => {
        if (!live) return;
        setProjects(found);
        const keptId = pending.current.projectId;
        pending.current.projectId = undefined;
        const first =
          found.find((project) => project.id === keptId) ?? found[0];
        if (first) setProjectId(first.id);
      },
      (failure) => {
        if (!live) return;
        setProjects([]);
        report(failureText(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [mode, gitlabReady, projects]);
  useEffect(() => {
    setRemoteBranches(null);
    setTargetBranch("");
    if (!projectId) return;
    let live = true;
    const project = projects?.find((item) => item.id === projectId);
    void taskGitlabBackend.branches(projectId).then(
      (found) => {
        if (!live) return;
        setRemoteBranches(found);
        const keptTarget = pending.current.targetBranch;
        pending.current.targetBranch = undefined;
        setTargetBranch(
          keptTarget && found.includes(keptTarget)
            ? keptTarget
            : project?.defaultBranch && found.includes(project.defaultBranch)
              ? project.defaultBranch
              : (found[0] ?? ""),
        );
      },
      (failure) => {
        if (!live) return;
        setRemoteBranches([]);
        report(failureText(failure));
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, projects]);

  // The choices made here stay with the task: a move from To Do to In Progress starts the
  // agent with them (decision 047). Only after the user changed one; lists that load and
  // fill a field do not count.
  useEffect(() => {
    if (!touched.current) return;
    const chosen: AgentDefaults = {
      mode,
      provider,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(pickedProfile ? { profile: pickedProfile } : {}),
      ...(mode === "local"
        ? {
            ...(repository ? { repository } : {}),
            ...(baseRef ? { baseRef } : {}),
            ...(branch.trim() ? { branch: branch.trim() } : {}),
          }
        : {
            ...(projectId ? { projectId } : {}),
            ...(targetBranch ? { targetBranch } : {}),
            ...(sourceBranch.trim() ? { branch: sourceBranch.trim() } : {}),
          }),
    };
    const timer = window.setTimeout(() => {
      if (JSON.stringify(chosen) !== JSON.stringify(task.agentStart))
        void tasks.update(task.id, { agentStart: chosen });
    }, 500);
    return () => clearTimeout(timer);
  }, [
    mode,
    provider,
    model,
    effort,
    pickedProfile,
    repository,
    baseRef,
    branch,
    projectId,
    targetBranch,
    sourceBranch,
  ]);

  async function start() {
    setBusy(true);
    const picked = {
      model: model || null,
      effort: effort || null,
      profile: pickedProfile || null,
    };
    // The prompt the agent starts with stays the task's.
    await commit(task.id, "agentPrompt");
    const local: StartLocalRequest = {
      taskId: task.id,
      provider,
      repository,
      baseRef,
      branch: branch.trim(),
      existingBranch,
      prompt,
      extraPrompt: extra,
      ...picked,
    };
    const remote: StartRemoteRequest = {
      taskId: task.id,
      provider,
      projectId,
      targetBranch,
      sourceBranch,
      prompt,
      extraPrompt: extra,
      ...picked,
    };
    // The next tasks with one of these labels start the same way (the branch named for them).
    const remember = () =>
      task.labels.length > 0 &&
      void tasks.rememberAgent(task.labels, {
        mode,
        provider,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(pickedProfile ? { profile: pickedProfile } : {}),
        ...(mode === "local"
          ? {
              repository,
              baseRef,
              branch: branchTemplate(branch.trim(), slug, existingBranch),
            }
          : {
              projectId,
              targetBranch,
              branch: branchTemplate(sourceBranch.trim(), slug, false),
            }),
      });
    try {
      if (runAt) {
        // The schedule that Rust keeps replaces the form (`task-schedules-changed`).
        const at = new Date(runAt).getTime();
        if (!Number.isFinite(at)) throw new Error("Choose a valid time");
        if (mode === "local")
          await taskSchedulesBackend.scheduleLocal(local, at);
        else await taskSchedulesBackend.scheduleRemote(remote, at);
        cancelledScheduleStarts.delete(task.id);
        remember();
        return;
      }
      if (mode === "local") await taskAgentsBackend.startLocal(local);
      else await taskAgentsBackend.startRemote(remote);
      cancelledScheduleStarts.delete(task.id);
      setStarted(true);
      remember();
    } catch (failure) {
      report(failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  /**
   * The repository is picked in the palette, as an IDE project is: Browse… types or browses
   * to a folder; then the tasks' repositories (used last first) and the IDE's recent folders,
   * never a task's own worktree or clone (Rust leaves those out).
   */
  async function chooseRepository() {
    const BROWSE = "<browse>"; // never a folder: those are absolute paths
    const recents = (
      await taskAgentsBackend.recentRepositories().catch(() => [] as string[])
    ).map(plainPath);
    const choice = recents.length
      ? await pick(
          "Choose Repository",
          [
            {
              id: BROWSE,
              label: "Browse…",
              detail: "type or browse to a folder",
            },
            ...recents.map((path) => ({
              id: path,
              label: baseName(path),
              detail: path,
            })),
          ],
          repository ? { selected: repository } : undefined,
        )
      : BROWSE;
    const path =
      choice === BROWSE ? await browseFolder("Choose Repository") : choice;
    if (!path) return;
    touched.current = true;
    setRepository(path);
  }
  /** The group may hold many projects: they are picked in the palette, which searches them. */
  async function chooseProject() {
    if (!projects?.length) return;
    const choice = await pick(
      "Choose Project",
      projects.map((project) => ({
        id: String(project.id),
        label: project.pathWithNamespace,
        detail: project.name,
      })),
      projectId ? { selected: String(projectId) } : undefined,
    );
    if (!choice) return;
    touched.current = true;
    setProjectId(Number(choice));
  }
  const defaultProfile = profiles.find((item) => item.isDefault)?.name;
  const otherProfiles = profiles
    .filter((item) => !item.isDefault)
    .map((item) => item.name);
  // A kept profile stays in the list even when its folder is gone: Start then says so.
  if (pickedProfile && !otherProfiles.includes(pickedProfile))
    otherProfiles.push(pickedProfile);
  const defaultModel = models?.find((item) => item.isDefault);
  const defaultEffort = model ? undefined : effortModel?.defaultEffort;
  // Started: the form waits for the session that replaces it, and cannot start twice.
  if (started) {
    return (
      <p className="muted" role="status">
        Starting the agent…
      </p>
    );
  }
  return (
    <div className="task-start-form" role="region" aria-label="Start work">
      <label>
        <span>Workspace</span>
        <Select
          value={mode}
          onChange={(event) =>
            touch(setMode)(event.target.value as typeof mode)
          }
        >
          <option value="local">Local Repository</option>
          <option value="remote">Remote Repository</option>
        </Select>
      </label>
      <div className="task-start-row">
        <label>
          <span>Agent</span>
          <Select
            value={provider}
            onChange={(event) =>
              touch(setProvider)(event.target.value as AgentProvider)
            }
          >
            <option value="codex">Codex</option>
            <option value="claude">Claude</option>
            <option value="opencode">OpenCode</option>
          </Select>
        </label>
        <label>
          <span>Model</span>
          <Select
            value={model}
            disabled={!models}
            title={modelsError ?? undefined}
            onChange={(event) => touch(setModel)(event.target.value)}
          >
            <option value="">
              {models
                ? `Default${defaultModel ? ` (${defaultModel.label})` : ""}`
                : "Loading…"}
            </option>
            {models?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </Select>
        </label>
        <label>
          <span>Effort</span>
          <Select
            value={effort}
            disabled={efforts.length === 0}
            title={
              provider === "opencode"
                ? "OpenCode takes its effort from its own configuration"
                : undefined
            }
            onChange={(event) => touch(setEffort)(event.target.value)}
          >
            <option value="">
              {`Default${defaultEffort ? ` (${defaultEffort})` : ""}`}
            </option>
            {efforts.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {modelsError && <p className="muted">{modelsError}</p>}
      {provider === "claude" && otherProfiles.length > 0 && (
        <label>
          <span>Claude profile</span>
          <Select
            value={profile}
            title="The account, settings and conversations Claude works with"
            onChange={(event) => touch(setProfile)(event.target.value)}
          >
            <option value="">
              {`Default${defaultProfile ? ` (${defaultProfile})` : ""}`}
            </option>
            {otherProfiles.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </Select>
        </label>
      )}
      {mode === "local" && (
        <>
          <label>
            <span>Repository</span>
            <input
              readOnly
              className="task-path-picker"
              value={repository}
              placeholder="Choose a Git repository"
              onClick={() => void chooseRepository()}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                void chooseRepository();
              }}
            />
          </label>
          <div className="task-start-row pair">
            <label>
              <span>Base branch</span>
              <Select
                value={baseRef}
                disabled={!branches || existingBranch}
                onChange={(event) => touch(setBaseRef)(event.target.value)}
              >
                {!branches && (
                  <option value="">
                    {repository
                      ? "Loading branches…"
                      : "Choose a repository first"}
                  </option>
                )}
                {branches && branches.local.length > 0 && (
                  <optgroup label="Local branches">
                    {branches.local.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {branches && branches.remote.length > 0 && (
                  <optgroup label="Remote branches">
                    {branches.remote.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </Select>
            </label>
            <div className="task-start-field">
              <span id="task-start-branch">Branch</span>
              <BranchField
                labelledBy="task-start-branch"
                value={branch}
                branches={branches?.local ?? []}
                current={branches?.current ?? null}
                onChange={touch(setBranch)}
              />
            </div>
          </div>
          {branches && branch.trim() && !branchConflict && (
            <span className="task-start-hint" role="note">
              {existingBranch
                ? "Existing branch: the agent works on it; Base branch is not used."
                : baseRef
                  ? `New branch from ${baseRef}.`
                  : "New branch."}
            </span>
          )}
        </>
      )}
      {mode === "remote" && !gitlabReady && (
        <p className="muted" role="status">
          {gitlabConnected(gitlab)
            ? "Set a GitLab group in Settings → Tasks to pick one of its projects."
            : "Connect GitLab and set its group in Settings → Tasks."}
        </p>
      )}
      {mode === "remote" && gitlabReady && (
        <>
          <label>
            <span>Project</span>
            <input
              readOnly
              className="task-path-picker"
              disabled={!projects?.length}
              value={
                projects?.find((item) => item.id === projectId)
                  ?.pathWithNamespace ?? ""
              }
              placeholder={
                projects
                  ? `No projects in ${gitlab?.group}`
                  : "Loading projects…"
              }
              onClick={() => void chooseProject()}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                void chooseProject();
              }}
            />
          </label>
          <label>
            <span>Target branch</span>
            <Select
              value={targetBranch}
              disabled={!remoteBranches?.length}
              onChange={(event) => touch(setTargetBranch)(event.target.value)}
            >
              {!remoteBranches?.length && (
                <option value="">
                  {!projectId
                    ? "Choose a project first"
                    : remoteBranches
                      ? "No branches"
                      : "Loading branches…"}
                </option>
              )}
              {remoteBranches?.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          </label>
          <label>
            <span>Source branch</span>
            <input
              value={sourceBranch}
              onChange={(event) => touch(setSourceBranch)(event.target.value)}
            />
          </label>
        </>
      )}
      <div className="task-start-field">
        <span>Additional prompt</span>
        {/* Markdown, with Edit and Preview in its box as the description has. */}
        <div className="task-description-box">
          <div className="task-modes" role="group" aria-label="Prompt">
            <button
              type="button"
              aria-pressed={promptMode === "edit"}
              onClick={() => setPromptMode("edit")}
            >
              Edit
            </button>
            <button
              type="button"
              aria-pressed={promptMode === "preview"}
              onClick={() => setPromptMode("preview")}
            >
              Preview
            </button>
          </div>
          {promptMode === "edit" ? (
            <textarea
              className="task-markdown"
              aria-label="Prompt (Markdown)"
              placeholder="Instructions for the agent, added after the task's description"
              spellCheck={false}
              value={extra}
              onChange={(event) =>
                setDraft(task.id, "agentPrompt", event.target.value)
              }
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
      {ruleRefuses && (
        <p className="tasks-error" role="alert">
          The branch name does not follow the branch name rule of Settings →
          Tasks: <code>{branchRule}</code>
        </p>
      )}
      {branchConflict && (
        <p className="tasks-error" role="alert">
          {branchConflict}
        </p>
      )}
      <div className="task-start-actions">
        <div className="task-start-when">
          <span aria-hidden="true">Run at</span>
          <DateTimeField
            label="Run at"
            empty="Now"
            title="Now: Start runs at once. A date and time: Schedule runs it then, while Mozaik runs."
            value={runAt}
            onChange={setRunAt}
          />
        </div>
        <button
          disabled={
            busy ||
            ruleRefuses ||
            !!branchConflict ||
            (mode === "local"
              ? !repository ||
                !branch.trim() ||
                !branches ||
                (!existingBranch && !baseRef)
              : !projectId || !targetBranch || !sourceBranch)
          }
          onClick={() => void start()}
        >
          {runAt
            ? busy
              ? "Scheduling…"
              : "Schedule"
            : busy
              ? "Starting…"
              : "Start"}
        </button>
      </div>
    </div>
  );
}

/**
 * A local task's branch: typed (a new branch) or picked from the repository's local branches
 * (an existing one). As Settings' font field, the list shows every branch when it opens and
 * filters only once the user types (a datalist would show only names matching the typed one).
 */
function BranchField({
  labelledBy,
  value,
  branches,
  current,
  onChange,
}: {
  labelledBy: string;
  value: string;
  branches: string[];
  current: string | null;
  onChange: (branch: string) => void;
}) {
  const list = `${labelledBy}-list`;
  // null: closed; "": every branch; otherwise the typed filter.
  const [filter, setFilter] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const typed = (filter ?? "").trim().toLowerCase();
  const shown = branches.filter((name) => name.toLowerCase().includes(typed));
  const open = filter !== null && shown.length > 0;
  const show = () => {
    setFilter("");
    setActive(Math.max(0, branches.indexOf(value.trim())));
  };
  const pick = (name: string) => {
    onChange(name);
    setFilter(null);
  };
  return (
    <div className="combo-field">
      <input
        type="text"
        role="combobox"
        aria-labelledby={labelledBy}
        aria-expanded={open}
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${list}-${active}` : undefined}
        spellCheck={false}
        autoComplete="off"
        value={value}
        onClick={() => filter === null && show()}
        onBlur={() => setFilter(null)}
        onChange={(event) => {
          onChange(event.target.value);
          setFilter(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) return show();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((active + step + shown.length) % shown.length);
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            pick(shown[Math.min(active, shown.length - 1)]);
          } else if (event.key === "Escape" && open) {
            // Closes the list, not the dialog.
            event.preventDefault();
            event.stopPropagation();
            setFilter(null);
          }
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Show local branches"
        disabled={branches.length === 0}
        onMouseDown={(event) => {
          event.preventDefault();
          (event.currentTarget.previousSibling as HTMLInputElement).focus();
          if (open) setFilter(null);
          else show();
        }}
      >
        ▾
      </button>
      {open && (
        <div className="combo-list" role="listbox" id={list}>
          {shown.map((name, index) => (
            <div
              key={name}
              id={`${list}-${index}`}
              role="option"
              aria-selected={index === active}
              className={index === active ? "active" : undefined}
              ref={(element) => {
                if (index === active)
                  element?.scrollIntoView({ block: "nearest" });
              }}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(name);
              }}
              onMouseMove={() => index !== active && setActive(index)}
            >
              {name}
              {name === current && (
                <span className="muted"> · checked out</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

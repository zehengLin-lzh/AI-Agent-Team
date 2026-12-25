import type { StreamState } from "../api/stream";
import type { DiscussionSummary, Project, Task, TaskStatus } from "../types";
import { isActive } from "../types";

/** The folder a task belongs to: its repository if isolated, else the chosen folder. */
export function projectPath(task: Task): string {
  return task.repo_path || task.execution_path || "";
}

export function projectName(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

export interface TaskGroup {
  /** Project folder; "" collects tasks with no folder. */
  path: string;
  tasks: Task[];
}

/** Tasks that need an answer come first; the rest stay newest-first. */
export function orderTasks(tasks: Task[]): Task[] {
  const waiting = tasks.filter((t) => t.status === "waiting_for_user");
  return [...waiting, ...tasks.filter((t) => t.status !== "waiting_for_user")];
}

/**
 * Group tasks by project. Groups appear in the order of their most urgent
 * task, so a project with a question waiting rises to the top.
 */
export function groupTasks(tasks: Task[]): TaskGroup[] {
  const groups = new Map<string, Task[]>();
  for (const task of orderTasks(tasks)) {
    const path = projectPath(task);
    const group = groups.get(path);
    if (group) group.push(task);
    else groups.set(path, [task]);
  }
  return [...groups].map(([path, list]) => ({ path, tasks: list }));
}

export interface ProjectGroup extends TaskGroup {
  /** The project as the backend knows it; absent for tasks with no folder, and on an older backend. */
  project?: Project;
  /** The project's discussions, most recently updated first. */
  discussions: DiscussionSummary[];
}

/**
 * The list's groups: the backend's projects, each with its tasks and
 * discussions, and beside them the tasks that belong to no project (grouped
 * by folder, as before projects existed). A project with a question waiting
 * comes first; the rest follow by what happened in them most recently, so a
 * project just imported is at the top and not below every older one.
 */
export function groupProjects(tasks: Task[], projects: Project[], discussions: DiscussionSummary[]): ProjectGroup[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const groups = new Map<string, ProjectGroup>();
  const groupAt = (path: string, project?: Project) => {
    let group = groups.get(path);
    if (!group) groups.set(path, (group = { path, tasks: [], discussions: [], project }));
    group.project ??= project;
    return group;
  };
  for (const task of orderTasks(tasks)) {
    const project = task.project_id ? byId.get(task.project_id) : undefined;
    groupAt(project?.root ?? projectPath(task), project).tasks.push(task);
  }
  for (const project of projects) groupAt(project.root, project);
  for (const discussion of discussions) {
    // A chat that belongs to no project is listed in the chats panel, never under one.
    const project = discussion.project_id ? byId.get(discussion.project_id) : undefined;
    if (project) groupAt(project.root, project).discussions.push(discussion);
  }
  const latest = (group: ProjectGroup) =>
    [group.project?.created_at ?? "", ...group.tasks.map((t) => t.created_at), ...group.discussions.map((d) => d.updated_at)]
      .reduce((a, b) => (a > b ? a : b));
  const waits = (group: ProjectGroup) => group.tasks.some((t) => t.status === "waiting_for_user");
  // The sort is stable: groups that tie keep the order their tasks came in.
  return [...groups.values()].sort(
    (a, b) => Number(waits(b)) - Number(waits(a)) || latest(b).localeCompare(latest(a)),
  );
}

/** What a folded list of tasks still has to say: how many wait for an answer, how many for a review. */
export function waitingInside(tasks: Task[]): { waiting: number; review: number } {
  const lines = tasks.map((task) => taskLine(task, null).kind);
  return { waiting: lines.filter((k) => k === "waiting").length, review: lines.filter((k) => k === "review").length };
}

/**
 * What a folded project still has to say, because its tasks are out of
 * sight: someone is waiting for the user, there are changes to review, or
 * work is going on. The most pressing of the three, or nothing.
 */
export function groupSignal(tasks: Task[]): "waiting" | "review" | "running" | null {
  const lines = tasks.map((task) => taskLine(task, null).kind);
  if (lines.includes("waiting")) return "waiting";
  if (lines.includes("review")) return "review";
  if (tasks.some((task) => isActive(task.status))) return "running";
  return null;
}

/** What a task most needs said about it in one short line. */
export type TaskLine =
  | { kind: "waiting"; plan?: true }
  | { kind: "running"; agent: string | null }
  | { kind: "review"; files: number }
  | { kind: "reviewed"; review: "merged" | "kept" | "discarded" }
  | { kind: "status" };

/** The plan is written, and nothing is built until the user accepts it. */
export const waitsForPlan = (task: Task): boolean =>
  task.status === "waiting_for_user" && task.pending_question?.about === "plan";

/** The task waits to be told whether the project's tests may be run. */
export const asksAboutTests = (task: Task): boolean =>
  task.status === "waiting_for_user" && task.pending_question?.about === "tests";

export function taskLine(task: Task, agent: string | null): TaskLine {
  if (task.status === "waiting_for_user") return waitsForPlan(task) ? { kind: "waiting", plan: true } : { kind: "waiting" };
  if (task.status === "running") return { kind: "running", agent };
  if (isActive(task.status)) return { kind: "status" };
  if (task.review === "pending") return { kind: "review", files: task.review_files };
  // What became of the changes is the last word on a task, however it ended.
  if (task.review !== "none") return { kind: "reviewed", review: task.review };
  return { kind: "status" };
}

export function matchesQuery(task: Task, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [task.title, task.branch ?? "", projectPath(task)].some((s) => s.toLowerCase().includes(q));
}

const ended = (status: TaskStatus | null | undefined): status is TaskStatus => status != null && !isActive(status);

/**
 * A task's status, from the task list and from its event stream. The
 * stream is fresher while a task runs. But a task that has ended does not
 * start again, so when the list says it ended and the stream does not,
 * the stream is behind: it is replaying the task's past.
 */
export function currentStatus(listed: TaskStatus | undefined, streamed: TaskStatus | null): TaskStatus | undefined {
  if (ended(listed) && !ended(streamed)) return listed;
  return streamed ?? listed;
}

/** True while an ended task's record is still arriving: it is being read, not run. */
export function isCatchingUp(
  listed: TaskStatus | undefined,
  streamed: TaskStatus | null,
  stream: StreamState | undefined,
): boolean {
  if (!ended(listed) || ended(streamed)) return false;
  // A stream that closed, or never opened, has nothing more to bring.
  return stream === "connecting" || stream === "live" || stream === "reconnecting";
}

/** "work" from "/home/me/work/shop": the folder a project's folder is in. */
export function parentName(root: string): string {
  const parts = root.split(/[\\/]/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2] : "";
}

/**
 * What tells a project apart when another has the same name: the folder it
 * is in ("" when its name is its own). Two checkouts called "api" are then
 * "api · work" and "api · clients".
 */
export function projectHint(project: { id: string; name: string; root: string }, all: { id: string; name: string }[]): string {
  return all.some((other) => other.id !== project.id && other.name === project.name) ? parentName(project.root) : "";
}

/** A project's name as a choice in a list of projects. */
export function projectLabel(project: { id: string; name: string; root: string }, all: { id: string; name: string }[]): string {
  const hint = projectHint(project, all);
  return hint ? `${project.name} · ${hint}` : project.name;
}

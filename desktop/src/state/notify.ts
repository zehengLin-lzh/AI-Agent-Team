import type { Task } from "../types";

/** The three moments worth interrupting someone for. */
export type NoticeKind = "question" | "review" | "failed";

export interface Notice {
  /** The same moment always has the same key, so it is announced once. */
  key: string;
  kind: NoticeKind;
  taskId: string;
  task: Task;
}

export interface NotifyPrefs {
  enabled: boolean;
  question: boolean;
  review: boolean;
  failed: boolean;
}

export const DEFAULT_PREFS: NotifyPrefs = { enabled: true, question: true, review: true, failed: true };
const PREFS_KEY = "matAgent.notify";

export function loadPrefs(): NotifyPrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<NotifyPrefs> | null;
    return {
      enabled: saved?.enabled ?? DEFAULT_PREFS.enabled,
      question: saved?.question ?? DEFAULT_PREFS.question,
      review: saved?.review ?? DEFAULT_PREFS.review,
      failed: saved?.failed ?? DEFAULT_PREFS.failed,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(prefs: NotifyPrefs): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

const asking = (task: Task) => task.status === "waiting_for_user" && task.pending_question !== null;
const questionText = (task: Task) => task.pending_question?.question ?? "";

/**
 * What became worth a notification between two readings of the task list.
 *
 * `before` is null for the first reading after connecting: whatever is
 * already waiting then is old news (the app was just opened or reloaded),
 * so nothing is announced.
 */
export function noticesFor(before: Task[] | null, after: Task[]): Notice[] {
  if (before === null) return [];
  const was = new Map(before.map((task) => [task.id, task]));
  const notices: Notice[] = [];
  for (const task of after) {
    const old = was.get(task.id);
    if (asking(task) && !(old && asking(old) && questionText(old) === questionText(task))) {
      notices.push({ key: `question:${task.id}:${task.updated_at}`, kind: "question", taskId: task.id, task });
    }
    if (task.review === "pending" && old?.review !== "pending") {
      notices.push({ key: `review:${task.id}`, kind: "review", taskId: task.id, task });
    }
    // A task first seen as failed did so while nobody was connected.
    if (task.status === "failed" && old && old.status !== "failed") {
      notices.push({ key: `failed:${task.id}`, kind: "failed", taskId: task.id, task });
    }
  }
  return notices;
}

/** Drop what the user has switched off, and what they are looking at right now. */
export function worthSending(
  notices: Notice[],
  prefs: NotifyPrefs,
  watching: { focused: boolean; selected: string | null },
  sent: Set<string>,
): Notice[] {
  if (!prefs.enabled) return [];
  return notices.filter(
    (notice) =>
      prefs[notice.kind] &&
      !sent.has(notice.key) &&
      !(watching.focused && watching.selected === notice.taskId),
  );
}

/** Tasks that are waiting on the user: a question to answer or changes to review. */
export function waitingCount(tasks: Task[]): number {
  return tasks.filter((task) => asking(task) || task.review === "pending").length;
}

/** One line of at most `max` characters, for a notification body. */
export function oneLine(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

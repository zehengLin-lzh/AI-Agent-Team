export type TaskStatus =
  | "queued"
  | "running"
  | "waiting_for_user"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export const ACTIVE_STATUSES: readonly TaskStatus[] = ["queued", "running", "waiting_for_user"];

export function isActive(status: TaskStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/** One question an agent puts to the user. No options means a typed answer. */
export interface AskedQuestion {
  id: string;
  text: string;
  multi: boolean;
  options: string[];
}

/** One answered question, as the user's reply carries it. */
export interface ReplyAnswer {
  question: string;
  answer: string;
}

export interface PendingQuestion {
  question?: string;
  agent?: string;
  questions?: AskedQuestion[];
}

export interface Task {
  id: string;
  title: string;
  prompt: string;
  mode: string;
  status: TaskStatus;
  created_at: string;
  updated_at: string;
  execution_path: string | null;
  plan_only: boolean;
  pending_question: PendingQuestion | null;
  error: string | null;
  finished_at: string | null;
  /** True when the task works in its own git worktree, apart from the user's files. */
  isolated: boolean;
  repo_path: string | null;
  worktree_path: string | null;
  branch: string | null;
  /** Branch the task started from; null if the repository was on a detached HEAD. */
  base_branch: string | null;
  review: Review;
  /** Changed files waiting for review. */
  review_files: number;
}

/** Where an isolated task's changes stand with the user. */
export type Review = "none" | "pending" | "merged" | "kept" | "discarded";

export interface ChangedFile {
  path: string;
  status: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  binary: boolean;
  /** Unified diff; empty for a binary file. */
  diff: string;
  truncated: boolean;
}

/** How much an isolated task has changed, without the diffs. */
export interface ChangeStats {
  files: number;
  additions: number;
  deletions: number;
}

/** What a task would find in a folder. */
export interface RepoStatus {
  exists: boolean;
  is_repo: boolean;
  can_isolate: boolean;
  branch: string | null;
  /** Uncommitted files, which a task will not see. */
  dirty_files: number;
}

/** One entry of a task's event stream. Live-only events have `seq: null`. */
export interface TaskEvent {
  seq: number | null;
  type: string;
  ts?: string;
  // Payloads differ per event type and come from several backend modules.
  data: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface Meta {
  name: string;
  version: string;
  modes: string[];
  token_required: boolean;
}

export interface KeyStatus {
  provider: string;
  env_var: string;
  set: boolean;
  masked: string | null;
  url: string;
}

export interface ModelInfo {
  provider: string;
  /** What to show for the provider; older backends do not send it. */
  provider_label?: string;
  active_model: string;
  models: { name: string }[];
}

export interface ProviderInfo {
  name: string;
  /** What to show instead of the name. */
  label?: string;
  active: boolean;
  model: string;
  status: string;
  /** A line about its state, e.g. the sources "auto" will try, in order. */
  note?: string;
  /** Came from the local_providers folder rather than the app itself. */
  local?: boolean;
}

export interface Backend {
  /** Origin of the backend, e.g. http://localhost:8000 — no trailing slash. */
  url: string;
  token: string;
}

/** Desktop app: how far starting the backend has got. */
export interface StartupProgress {
  step: "preparing" | "starting" | "ready" | "failed";
  /** Latest line of installer output while preparing. */
  detail: string;
}

/** Whether a task could run right now. */
export interface SetupStatus {
  ready: boolean;
  active_provider: string;
  ollama_running: boolean;
  has_any_key: boolean;
  /** Whether the active source is one that takes an API key. Absent on an older backend. */
  needs_key?: boolean;
}

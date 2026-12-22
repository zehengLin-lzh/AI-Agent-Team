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

export interface PendingQuestion {
  question?: string;
  agent?: string;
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
  active_model: string;
  models: { name: string }[];
}

export interface ProviderInfo {
  name: string;
  active: boolean;
  model: string;
  status: string;
}

export interface Backend {
  /** Origin of the backend, e.g. http://localhost:8000 — no trailing slash. */
  url: string;
  token: string;
}

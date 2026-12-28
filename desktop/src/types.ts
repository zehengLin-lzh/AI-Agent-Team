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
  /** What the asking agent goes by; missing from an older backend. */
  display_name?: string;
  question?: string;
  agent?: string;
  /** "plan": the plan is written, and the task waits for the user to accept it. "tests": may the project's tests be run. */
  about?: string;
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
  /** The project the task belongs to; null for a task with no folder. Absent on an older backend. */
  project_id?: string | null;
  /** The discussion whose plan this task carries out, when it was started from one. */
  discussion_id?: string | null;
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
  /** A repository git cannot open: there is no git ("missing"), or it said no ("refused"). */
  git_problem?: "missing" | "refused" | null;
  git_detail?: string;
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

/** What a provider said about a key that was tried and not kept. */
export interface KeyVerdict {
  status: "ok" | "rejected" | "blocked" | "unreachable" | "unsure";
  detail: string;
}

export interface ModelInfo {
  provider: string;
  /** What to show for the provider; older backends do not send it. */
  provider_label?: string;
  active_model: string;
  /** What light agents and the others use while no model is picked. Absent on an older backend. */
  tiers?: { fast: string; reasoning: string } | null;
  /** Whether someone picked one model for every agent. */
  picked?: boolean;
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
  /** Ollama is running but has no model to answer with. */
  ollama_empty?: boolean;
  has_any_key: boolean;
  /** Whether the active source is one that takes an API key. Absent on an older backend. */
  needs_key?: boolean;
}

// ── Projects ────────────────────────────────────────────────────────────────

export type AnalysisStatus = "none" | "queued" | "running" | "done" | "failed" | "interrupted";

/** Carma Doc's understanding of a project: docs, diagrams, suggested rules. */
export interface AnalysisState {
  status: AnalysisStatus;
  /** 0..total while it runs. */
  step: number;
  total: number;
  /** What it is doing now, in English ("Writing Architecture"). */
  message: string;
  /** HEAD the finished docs describe; null when never run or not a repository. */
  commit: string | null;
  finished_at: string | null;
  error: string | null;
}

export function analysisRunning(analysis: AnalysisState): boolean {
  return analysis.status === "queued" || analysis.status === "running";
}

export interface Project {
  id: string;
  /** Folder name. */
  name: string;
  /** Absolute path: the git top level, or the folder itself. */
  root: string;
  is_repo: boolean;
  source: "local" | "git";
  git_url: string | null;
  created_at: string;
  /** Current HEAD, short. */
  head: string | null;
  /** Docs exist and HEAD has moved since they were written. */
  stale: boolean;
  languages: string[];
  /** Tracked files. */
  files: number;
  /** Whether its tests may be run before a review; "" until the user was asked. Absent from an older backend. */
  run_tests?: "" | "yes" | "no";
  analysis: AnalysisState;
  counts: {
    rules_active: number;
    rules_proposed: number;
    artifacts: number;
    discussions: number;
    /** Active rules read from configuration files; absent on a backend that does not count them. */
    rules_extracted?: number;
    /** Absent on a backend from before meetings. */
    meetings?: number;
    /** Meetings whose decisions wait for the user. */
    meetings_ready?: number;
  };
}

export type RuleOrigin = "repo" | "extracted" | "carma" | "discussion" | "meeting" | "user";
export type RuleStatus = "active" | "proposed" | "off" | "ignored";

export interface Rule {
  id: string;
  project_id: string;
  /** "repo" is a rule file in the repository itself, which the app only reads. */
  origin: RuleOrigin;
  /** proposed: waits for the user; off: switched off; ignored: dismissed. */
  status: RuleStatus;
  /** One line. */
  text: string;
  detail: string;
  /** Globs from the project root; none means the rule always applies. */
  paths: string[];
  /** Which of planner, executor, reviewer get it; none means all three. */
  stages: string[];
  /** Files it was read from. */
  evidence: string[];
  /** How it was checked. */
  check: string;
  /** Tasks that carried it. */
  used_by: number;
  discussion_id: string | null;
  editable: boolean;
  /**
   * True for the read-only row that stands for the file the app itself
   * exported: its rules are already in the list, so it is not counted.
   */
  exported?: boolean;
  created_at: string;
}

export type ArtifactKind = "plan" | "answer" | "document" | "query" | "meeting";

export interface ArtifactSummary {
  id: string;
  project_id: string;
  task_id: string | null;
  discussion_id: string | null;
  kind: ArtifactKind;
  title: string;
  /** Display name of who wrote it, e.g. "Atlas". */
  agent: string;
  /** A plan no work stands on yet: its task stopped at it, or its changes were discarded. Absent on an older backend. */
  buildable?: boolean;
  /** The task that built this plan, while its work stands. */
  built_by?: string | null;
  created_at: string;
}

export interface Artifact extends ArtifactSummary {
  /** Markdown, or SQL for a query. */
  content: string;
}

export type MeetingKind = "decision" | "action" | "question";

export interface MeetingItem {
  id: string;
  kind: MeetingKind;
  text: string;
  /** The words in the notes it rests on. */
  quote: string;
  /** Those words were found in the notes. */
  quoted: boolean;
  who: string;
  /** By when, as the notes say it. */
  due: string;
  /** A decision that holds from now on: it becomes a rule when the meeting is approved. */
  standing: boolean;
  status: "proposed" | "accepted" | "rejected";
  rule_id: string | null;
}

export interface MeetingSummary {
  id: string;
  project_id: string;
  /** "" while the notes are read and no title was given. */
  title: string;
  created_at: string;
  status: "reading" | "ready" | "failed" | "approved";
}

export interface Meeting extends MeetingSummary {
  notes: string;
  error: string | null;
  summary: string;
  items: MeetingItem[];
  artifact_id: string | null;
}

export type DocGroup = "onboarding" | "architecture" | "context";

export interface DocSection {
  key: string;
  group: DocGroup;
  title: string;
  markdown: string;
}

export interface DocDiagram {
  key: string;
  title: string;
  mermaid: string;
}

export interface ProjectDocs {
  analysis: AnalysisState;
  /** 0 when never written. */
  version: number;
  generated_at: string | null;
  sections: DocSection[];
  /** Diagrams belong to the architecture group. */
  diagrams: DocDiagram[];
  warnings: string[];
  /** Files the docs were written from. */
  sources: string[];
}

export interface DiscussionSummary {
  id: string;
  /** The project it is about; null for a chat that belongs to no project. */
  project_id: string | null;
  title: string;
  created_at: string;
  updated_at: string;
  /** A reply is being written. */
  pending: boolean;
  /** The task that carries out its plan, once started. */
  task_id: string | null;
}

export interface DiscussionMessage {
  id: string;
  role: "user" | "assistant";
  /** "" for the user; "Atlas"; "Team" for a round of the whole team. */
  agent: string;
  kind: "reply" | "team";
  /** Markdown. */
  content: string;
  /** Project files the agent was shown for this reply. */
  read: string[];
  /** Tokens the reply took; null when that is not known. */
  usage: { prompt: number; completion: number } | null;
  created_at: string;
}

export interface DiscussionPlan {
  title: string;
  steps: string[];
  files: string[];
  markdown: string;
}

export interface Discussion extends DiscussionSummary {
  messages: DiscussionMessage[];
  plan: DiscussionPlan | null;
  /** Agreed in the discussion; they become suggested rules when the plan is carried out. */
  conventions: string[];
  /** While a reply is pending: the name of the agent at work in a team round, or "". */
  pending_note: string;
  /** Why the last reply failed. */
  error: string | null;
}

/** Which project rules a task's agents carried, from its `project_context` event. */
export interface ProjectContext {
  rules: { id: string; text: string; origin: RuleOrigin; stages: string[] }[];
  /** Active rules the project had when the task ran. */
  available: number;
  /** Whether the planner was given the project brief. */
  brief: boolean;
}

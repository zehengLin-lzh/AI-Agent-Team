import type { AskedQuestion, Discussion, ProjectContext, ReplyAnswer, Review, TaskEvent, TaskStatus } from "../types";
import { isActive } from "../types";

export interface FileChange {
  path: string;
  isNew: boolean;
  diff?: string;
}

export type TimelineItem =
  | { kind: "user"; id: string; text: string }
  | {
      kind: "agent";
      id: string;
      agent: string;
      name: string;
      color: string;
      model: string;
      text: string;
      streaming: boolean;
      error?: string;
      toolCalls: number;
      /** What the agent had written before it was asked to carry on. */
      base?: string;
      /** When it was set to work (it thinks before its first word) and last stopped writing. */
      startedAt?: string;
      endedAt?: string;
    }
  | { kind: "status"; id: string; text: string; phase: string }
  | {
      kind: "question";
      id: string;
      agent: string;
      /** The whole ask as plain text. */
      question: string;
      /** The plan is written and waits to be accepted; answered on the plan's own page. */
      aboutPlan?: boolean;
      /** May this project's tests be run; answered on the page, not in the question window. */
      aboutTests?: boolean;
      /** The same ask one question at a time; empty for an agent that asked in prose. */
      questions: AskedQuestion[];
      answer?: string;
      answers?: ReplyAnswer[];
    }
  | { kind: "files"; id: string; files: FileChange[]; baseDir?: string }
  // `agent`: whose turn it was, when the turn never opened on the page (a source that failed before it wrote).
  | { kind: "error"; id: string; text: string; agent?: string }
  | {
      kind: "review"; id: string; review: Review; files: number; branch: string; baseBranch: string;
      /** What was put up for review: each file and its line counts, without the diffs. */
      changes?: ReviewedFile[];
    }
  | { kind: "end"; id: string; status: TaskStatus; error?: string };

/** How the project's tests went on the work, the last time they were run. */
export interface TestResult {
  status: "running" | "passed" | "failed" | "not_run";
  command: string;
  passed: number | null;
  failed: number | null;
  output: string;
  /** Why there is no result, as the backend names it. */
  reason: string;
  detail: string;
  /** They failed without this work as well. */
  failedBefore: boolean;
}

/** A file a task changed, as the backend counted it when the run ended. */
export interface ReviewedFile {
  path: string;
  status: "added" | "modified" | "deleted";
  /** Null for a binary file, which has no lines to count. */
  additions: number | null;
  deletions: number | null;
}

function reviewedFiles(raw: unknown): ReviewedFile[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((file) => {
    if (!file || typeof file.path !== "string") return [];
    const status = file.status === "added" || file.status === "deleted" ? file.status : "modified";
    const count = (n: unknown) => (file.binary || typeof n !== "number" ? null : n);
    return [{ path: file.path, status, additions: count(file.additions), deletions: count(file.deletions) }];
  });
}

/** One place a change is in: line numbers of the file as it is now, and what stands there. */
export interface ChangedPlace {
  start: number;
  end: number;
  names: string[];
}

/**
 * What a run changed, for someone who will not read the code. The words are
 * the reviewer's; every number, place and file name was counted by the backend.
 */
export interface ChangeReport {
  changes: { what: string; why: string; places: { path: string; isNew: boolean; places: ChangedPlace[] }[] }[];
  affects: string[];
  /** What the person can do to see that it works. */
  tryIt: string[];
  files: { path: string; isNew: boolean; added: number; removed: number }[];
  level: "small" | "medium" | "large";
  added: number;
  removed: number;
  /** Share of the project's code as it is now, tests aside, in percent; null when that says nothing. */
  percent: number | null;
  newProject: boolean;
  usedBy: string[];
  usedByCount: number;
  testsAdded: string[];
  /** Tests that were there before and were edited: they may have been made to pass. */
  testsChanged: string[];
}

const texts = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x !== "") : []);
const count = (raw: unknown): number => (typeof raw === "number" && Number.isFinite(raw) ? raw : 0);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function changeReport(data: Record<string, any>): ChangeReport | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const list = (raw: unknown): Record<string, any>[] => (Array.isArray(raw) ? raw.filter((x) => x && typeof x === "object") : []);
  const files = list(data.files).map((f) => ({
    path: String(f.path ?? ""), isNew: Boolean(f.is_new), added: count(f.added), removed: count(f.removed),
  })).filter((f) => f.path);
  if (!files.length) return null;
  const size = data.size ?? {};
  return {
    changes: list(data.changes).map((c) => ({
      what: String(c.what ?? ""),
      why: String(c.why ?? ""),
      places: list(c.places).map((p) => ({
        path: String(p.path ?? ""),
        isNew: Boolean(p.is_new),
        places: list(p.places).map((at) => ({ start: count(at.start), end: count(at.end), names: texts(at.names) })),
      })),
    })).filter((c) => c.what),
    affects: texts(data.affects),
    tryIt: texts(data.try),
    files,
    level: size.level === "small" || size.level === "large" ? size.level : "medium",
    added: count(size.added),
    removed: count(size.removed),
    percent: typeof size.percent === "number" ? size.percent : null,
    newProject: Boolean(size.new_project),
    usedBy: texts(data.used_by),
    usedByCount: count(data.used_by_count),
    testsAdded: texts(data.tests_added),
    testsChanged: texts(data.tests_changed),
  };
}

/** How the review said the run ended. */
export interface Outcome {
  summary: string;
  verdict: "approved" | "needs_work" | "";
}

export interface Timeline {
  items: TimelineItem[];
  /** Highest stored sequence number applied; stored events at or below it are skipped. */
  lastSeq: number;
  status: TaskStatus | null;
  /** The pipeline stages this run goes through, in order, when the backend said. */
  stages: string[];
  /** The stage that went to work last, and how many items there were then: its agent may not have said a word yet. */
  working: { stage: string; at: number } | null;
  tests: TestResult | null;
  totalTokens: number | null;
  /** Tokens of the rounds that have finished so far; stands in while no total has come. */
  spentTokens: number;
  outcome: Outcome | null;
  /** What the run changed and what that touches; null for a run from before this, or one that wrote nothing. */
  report: ChangeReport | null;
  /** The project rules the run's agents carried; null when it had none, or the backend did not say. */
  projectContext: ProjectContext | null;
  /** When the first and the closing event of the run were recorded. */
  startedAt: string | null;
  endedAt: string | null;
  /** When the latest event of any kind was recorded. */
  lastAt: string | null;
  /** When the run last moved on: from here the next agent is at work, though it has written nothing yet. */
  movedOnAt: string | null;
  /** When the question that is still open was asked; null when none is. */
  askedAt: string | null;
  /** Since when the task has been queued for a run slot; null while it has one. */
  queuedAt: string | null;
  /** Milliseconds the run stood still: waiting for answers, or queued for a slot. */
  waitedMs: number;
  /** agent id → index of its card that is still streaming. */
  open: Record<string, number>;
  /** agent id → index of its most recent card. */
  latest: Record<string, number>;
  counter: number;
}

/**
 * The short route's four agents carry only their role as a name. They do the
 * jobs of these four from the full team, so they are shown under their names.
 */
const SHORT_ROUTE_NAMES: Record<string, string> = {
  ORCHESTRATOR: "Lumusi", PLANNER: "Atlas", EXECUTOR: "Kai", REVIEWER: "Quinn",
};

/** The name an agent is shown under. */
export function agentName(agent: string, given?: unknown): string {
  const name = typeof given === "string" ? given.trim() : "";
  return name && name !== agent ? name : (SHORT_ROUTE_NAMES[agent] ?? agent);
}

function msBetween(from?: string | null, to?: string | null): number {
  if (!from || !to) return 0;
  const span = Date.parse(to) - Date.parse(from);
  return Number.isFinite(span) && span > 0 ? span : 0;
}

/**
 * What the run has used: the total it reported when it finished, or, for a
 * run that was cancelled or cut off before it could, its finished rounds.
 */
export function usedTokens(timeline: Timeline | undefined): number | null {
  if (!timeline) return null;
  return timeline.totalTokens ?? (timeline.spentTokens > 0 ? timeline.spentTokens : null);
}

/**
 * The tokens a discussion's replies took, and whether that is all of them: a
 * reply from before this was kept, or from a source that does not say, has no
 * number. Null when none has one.
 */
export function spentIn(thread: Discussion | undefined): { tokens: number; whole: boolean } | null {
  const replies = thread?.messages.filter((message) => message.role === "assistant") ?? [];
  const known = replies.flatMap((reply) => (reply.usage ? [reply.usage.prompt + reply.usage.completion] : []));
  if (known.length === 0) return null;
  return { tokens: known.reduce((sum, each) => sum + each, 0), whole: known.length === replies.length };
}

/** "18.5k" for 18452: a count short enough for a tile or a narrow bar. */
export const shortCount = (count: number) => (count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count));

export function emptyTimeline(): Timeline {
  return {
    items: [], lastSeq: 0, status: null, stages: [], working: null, tests: null, totalTokens: null, spentTokens: 0, outcome: null, report: null,
    projectContext: null, startedAt: null, endedAt: null, lastAt: null, movedOnAt: null, askedAt: null, queuedAt: null, waitedMs: 0, open: {}, latest: {}, counter: 0,
  };
}

type AgentItem = Extract<TimelineItem, { kind: "agent" }>;

/**
 * Fold one event into a timeline, returning a new timeline.
 *
 * Stored events (seq != null) are applied at most once, so replaying a log
 * that overlaps what is already here is harmless. Live-only events (token,
 * agent_partial) carry no seq and are always applied.
 */
export function applyEvent(prev: Timeline, event: TaskEvent): Timeline {
  if (event.seq != null) {
    if (event.seq <= prev.lastSeq) return prev;
  }
  const tl: Timeline = {
    ...prev,
    items: prev.items.slice(),
    open: { ...prev.open },
    latest: { ...prev.latest },
    lastSeq: event.seq ?? prev.lastSeq,
    startedAt: prev.startedAt ?? (event.seq != null && event.ts ? event.ts : null),
    lastAt: event.ts ?? prev.lastAt,
  };
  // An agent reports in with its first word, minutes after it was set to work
  // when it thinks long. It was set to work by whatever happened last: the
  // agent before it finished, the user answered, the tests ended. A status
  // line only comments on that.
  if (event.seq != null && event.ts && event.type !== "status") tl.movedOnAt = event.ts;
  // Every task begins queued, with no event to say so: its first event is its
  // place in the queue, and its first "running" is where the work starts.
  if (prev.startedAt == null && tl.startedAt != null) tl.queuedAt = tl.startedAt;
  const data = event.data ?? {};
  const agent: string = data.agent ?? "";

  const push = (item: TimelineItem): number => {
    tl.items.push(item);
    return tl.items.length - 1;
  };
  const nextId = () => `i${tl.counter++}`;
  const patchAgent = (index: number, patch: Partial<AgentItem>) => {
    tl.items[index] = { ...(tl.items[index] as AgentItem), ...patch };
  };
  const openCard = (): number => {
    if (tl.open[agent] !== undefined) return tl.open[agent];
    const index = push({
      kind: "agent", id: nextId(), agent,
      name: agentName(agent, data.display_name), color: data.color || "", model: data.model || "",
      text: "", streaming: true, toolCalls: 0, startedAt: prev.movedOnAt ?? event.ts,
    });
    tl.open[agent] = index;
    tl.latest[agent] = index;
    return index;
  };

  switch (event.type) {
    case "user_message":
      push({ kind: "user", id: nextId(), text: String(data.content ?? "") });
      break;

    case "agent_start": {
      // Carrying on: the block is already open, and keeps what it holds.
      const continued = tl.open[agent];
      if (continued !== undefined && (tl.items[continued] as AgentItem).base !== undefined) break;
      delete tl.open[agent];
      openCard();
      break;
    }

    case "token": {
      const index = openCard();
      patchAgent(index, { text: (tl.items[index] as AgentItem).text + String(data.content ?? "") });
      break;
    }

    // Sent once to a client that joins while an agent is mid-sentence: the
    // text so far. Tokens that follow continue from it.
    case "agent_partial": {
      const index = openCard();
      patchAgent(index, { text: ((tl.items[index] as AgentItem).base ?? "") + String(data.content ?? "") });
      break;
    }

    // The agent's complete streamed text, stored when it finishes.
    case "agent_text": {
      const index = tl.open[agent] ?? tl.latest[agent];
      if (index !== undefined) {
        patchAgent(index, { text: ((tl.items[index] as AgentItem).base ?? "") + String(data.content ?? "") });
      }
      break;
    }

    // An executor that stopped short is asked to carry on. What it writes
    // next belongs to the answer it already began, not to a new turn.
    case "agent_continues": {
      const index = tl.latest[agent];
      if (index === undefined) break;
      const written = (tl.items[index] as AgentItem).text;
      const base = data.resumes ? written : `${written.replace(/\s+$/, "")}\n\n`;
      patchAgent(index, { base, text: base, streaming: true });
      tl.open[agent] = index;
      break;
    }

    // The answer with its continuation, joined as the backend joined it.
    case "agent_whole": {
      const index = tl.latest[agent];
      if (index !== undefined) patchAgent(index, { text: String(data.content ?? ""), base: undefined });
      break;
    }

    case "agent_done": {
      const index = tl.open[agent];
      if (index !== undefined) patchAgent(index, { streaming: false, endedAt: event.ts });
      delete tl.open[agent];
      // A run that is cancelled or cut off never sends its total: the rounds add up to it.
      if (typeof data.token_stats?.total_tokens === "number") tl.spentTokens += data.token_stats.total_tokens;
      break;
    }

    // A capped copy of the output. Only useful for an agent whose text did
    // not arrive as a stream (non-streaming follow-up rounds).
    case "agent_output": {
      const index = tl.latest[agent];
      const content = String(data.content ?? "");
      if (index === undefined) {
        if (content) {
          const created = openCard();
          patchAgent(created, { text: content, streaming: false });
          delete tl.open[agent];
        }
      } else if (!(tl.items[index] as AgentItem).text && content) {
        patchAgent(index, { text: content });
      }
      break;
    }

    case "tool_results": {
      const index = tl.open[agent] ?? tl.latest[agent];
      const count = Array.isArray(data.tools_executed) ? data.tools_executed.length : 1;
      if (index !== undefined) {
        patchAgent(index, { toolCalls: (tl.items[index] as AgentItem).toolCalls + count });
      }
      break;
    }

    case "error": {
      const text = String(data.content ?? data.message ?? "Error");
      const index = agent ? (tl.open[agent] ?? tl.latest[agent]) : undefined;
      if (index !== undefined) patchAgent(index, { error: text });
      else push({ kind: "error", id: nextId(), text, ...(agent ? { agent } : {}) });
      break;
    }

    case "status":
      if (data.message) {
        push({ kind: "status", id: nextId(), text: String(data.message), phase: data.phase ?? "" });
      }
      break;

    case "stages":
      if (Array.isArray(data.stages)) tl.stages = data.stages.map(String);
      break;

    case "stage":
      if (typeof data.stage === "string") tl.working = { stage: data.stage, at: tl.items.length };
      break;

    case "tests":
      tl.tests = {
        status: (["running", "passed", "failed"] as const).find((s) => s === data.status) ?? "not_run",
        command: String(data.command ?? ""),
        passed: typeof data.passed === "number" ? data.passed : null,
        failed: typeof data.failed === "number" ? data.failed : null,
        output: String(data.output ?? ""),
        reason: String(data.reason ?? ""),
        detail: String(data.detail ?? ""),
        failedBefore: Boolean(data.failed_before),
      };
      break;

    case "waiting_for_user": {
      const asked: unknown[] = Array.isArray(data.questions) ? data.questions : [];
      tl.askedAt = event.ts ?? null;
      push({
        kind: "question", id: nextId(), agent,
        question: String(data.question ?? ""),
        ...(data.about === "plan" ? { aboutPlan: true } : {}),
        ...(data.about === "tests" ? { aboutTests: true } : {}),
        questions: asked.map((entry, i): AskedQuestion => {
          const q = entry as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
          return {
            id: String(q.id ?? `q${i + 1}`),
            text: String(q.text ?? ""),
            multi: Boolean(q.multi),
            options: Array.isArray(q.options) ? q.options.map(String) : [],
          };
        }).filter((q) => q.text),
      });
      break;
    }

    case "user_reply":
      tl.waitedMs += msBetween(tl.askedAt, event.ts);
      tl.askedAt = null;
      for (let i = tl.items.length - 1; i >= 0; i--) {
        const item = tl.items[i];
        if (item.kind === "question" && item.answer === undefined) {
          const answers: unknown[] = Array.isArray(data.answers) ? data.answers : [];
          tl.items[i] = {
            ...item,
            answer: String(data.content ?? ""),
            answers: answers.map((entry): ReplyAnswer => {
              const a = entry as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
              return { question: String(a.question ?? ""), answer: String(a.answer ?? "") };
            }),
          };
          break;
        }
      }
      break;

    case "file_changes": {
      const raw: unknown[] = Array.isArray(data.files) ? data.files
        : Array.isArray(data.changes) ? data.changes : [];
      const baseDir = typeof data.base_dir === "string" ? data.base_dir.replace(/\/+$/, "") : "";
      // Inside the project a path is given from its folder, not from the disk's root.
      const inProject = (path: string) =>
        baseDir && path.startsWith(`${baseDir}/`) ? path.slice(baseDir.length + 1) : path;
      const files = raw.map((entry): FileChange => {
        if (typeof entry === "string") return { path: inProject(entry), isNew: false };
        const f = entry as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
        return {
          path: inProject(String(f.path ?? f.file ?? f.name ?? "")),
          isNew: Boolean(f.is_new ?? f.new ?? f.created),
          diff: typeof f.diff === "string" && f.diff ? f.diff : undefined,
        };
      }).filter((f) => f.path);
      if (files.length) push({ kind: "files", id: nextId(), files, baseDir: data.base_dir });
      break;
    }

    case "task_review":
      push({
        kind: "review", id: nextId(), review: data.review as Review,
        files: Number(data.files ?? 0), branch: String(data.branch ?? ""),
        baseBranch: String(data.base_branch ?? ""),
        changes: reviewedFiles(data.changes),
      });
      break;

    case "complete":
      if (typeof data.token_summary?.total === "number") tl.totalTokens = data.token_summary.total;
      break;

    case "change_report":
      tl.report = changeReport(data);
      break;

    // The review's closing lines: what was done, and whether it passed.
    case "outcome":
      tl.outcome = {
        summary: String(data.summary ?? ""),
        verdict: data.verdict === "approved" || data.verdict === "needs_work" ? data.verdict : "",
      };
      break;

    case "task_status": {
      const status = data.status as TaskStatus;
      tl.status = status;
      if (status === "queued") {
        tl.queuedAt = tl.queuedAt ?? event.ts ?? null;
      } else if (tl.queuedAt && isActive(status)) {
        tl.waitedMs += msBetween(tl.queuedAt, event.ts);
        tl.queuedAt = null;
      }
      if (!isActive(status)) {
        // Nothing can still be streaming once the task is over.
        for (const index of Object.values(tl.open)) patchAgent(index, { streaming: false });
        tl.open = {};
        // "interrupted" is written when the backend comes back, which can be
        // long after the run stopped: the run ended at its last sign of life.
        tl.endedAt = (status === "interrupted" ? prev.lastAt : null) ?? event.ts ?? null;
        // Still waiting for an answer when it ended: that wait was not work either.
        if (tl.askedAt) {
          tl.waitedMs += msBetween(tl.askedAt, tl.endedAt);
          tl.askedAt = null;
        }
        // Ended while still queued (cancelled before its turn): no work either.
        if (tl.queuedAt) {
          tl.waitedMs += msBetween(tl.queuedAt, tl.endedAt);
          tl.queuedAt = null;
        }
        push({ kind: "end", id: nextId(), status, error: data.error });
      }
      break;
    }

    case "project_context": {
      // Sent once per stage that carries rules: the page shows each rule once, with every stage it reached.
      const before = tl.projectContext;
      const rules = [...(before?.rules ?? [])];
      for (const rule of Array.isArray(data.rules) ? data.rules : []) {
        if (!rule || typeof rule.id !== "string") continue;
        const stages: string[] = Array.isArray(rule.stages) ? rule.stages : [];
        const at = rules.findIndex((r) => r.id === rule.id);
        if (at < 0) rules.push({ id: rule.id, text: String(rule.text ?? ""), origin: rule.origin, stages });
        else rules[at] = { ...rules[at], stages: [...new Set([...rules[at].stages, ...stages])] };
      }
      tl.projectContext = {
        rules,
        available: Math.max(before?.available ?? 0, Number(data.available) || 0),
        brief: Boolean(before?.brief) || Boolean(data.brief),
      };
      break;
    }

    default:
      // Unknown and purely informational events (memory_context, …) are not shown.
      break;
  }
  return tl;
}

export function applyEvents(timeline: Timeline, events: TaskEvent[]): Timeline {
  return events.reduce(applyEvent, timeline);
}

/** Display name of the agent that is writing right now, if any. */
export function activeAgent(timeline: Timeline | undefined): string | null {
  if (!timeline) return null;
  const indexes = Object.values(timeline.open);
  if (!indexes.length) return null;
  const item = timeline.items[Math.max(...indexes)];
  return item?.kind === "agent" ? item.name : null;
}

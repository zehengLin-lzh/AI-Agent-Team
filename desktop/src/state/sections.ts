import i18n from "i18next";
import { isActive } from "../types";
import type { ChangedFile } from "../types";
import { localLabels, outsideFences } from "./labels";
import { agentName, type Timeline, type TimelineItem } from "./timeline";

/**
 * The conversation as the reader should see it: one section per stage of
 * the work, rather than one card per agent turn. A stage can take several
 * turns from several agents (think, discuss, combine); the reader wants
 * what the stage concluded, with the turns available underneath.
 */

export type StageKey = "understand" | "analyze" | "plan" | "build" | "review" | "other";
export type StepKey = StageKey | "ask" | "result";

type Item<K extends TimelineItem["kind"]> = Extract<TimelineItem, { kind: K }>;
export type AgentItem = Item<"agent">;
export type QuestionItem = Item<"question">;
export type ResultItem = Item<"files"> | Item<"review"> | Item<"end"> | Item<"error">;

export type Section =
  | { kind: "request"; id: string; text: string }
  | {
      kind: "stage";
      id: string;
      stage: StageKey;
      /** Every turn taken in this stage, oldest first. */
      turns: AgentItem[];
      /** Things worth telling the reader that happened during it. */
      notes: Item<"status">[];
    }
  | { kind: "question"; id: string; item: QuestionItem; stage: StageKey }
  | { kind: "result"; id: string; items: ResultItem[] };

export interface Step {
  key: StepKey;
  /** "stopped": the run ended while this stage was still at work. */
  state: "done" | "current" | "todo" | "stopped";
}

const BACKEND_STAGES: Record<string, StageKey> = {
  orchestrator: "understand",
  thinker: "analyze",
  planner: "plan",
  executor: "build",
  reviewer: "review",
};

/** The stage an agent works in, from its id (ORCH_LUMUSI, THINK_SOREN, REVIEWER, …). */
export function stageOf(agentId: string): StageKey {
  const id = agentId.toUpperCase();
  if (id.startsWith("ORCH")) return "understand";
  if (id.startsWith("THINK") || id.startsWith("CHALLENG")) return "analyze";
  if (id.startsWith("PLAN") || id.startsWith("REFIN")) return "plan";
  if (id.startsWith("EXEC") || id.includes("EXECUTOR")) return "build";
  if (id.startsWith("REV") || id.startsWith("QA")) return "review";
  return "other";
}

/** Status lines the reader needs; the rest is the pipeline talking to itself. */
function worthShowing(item: Item<"status">): boolean {
  if (item.phase === "provider" || item.phase === "retry" || item.phase === "project") return true;
  if (item.phase === "fix") return true;      // the review sent the work back for one round
  return item.phase === "execute" && UNFINISHED.test(item.text);
}

/** The executor's own account of what it left undone. */
const UNFINISHED = /^(warning|stopped before|the request names)/i;

export function buildSections(timeline: Timeline): { sections: Section[]; steps: Step[] } {
  const sections: Section[] = [];
  const stages = new Map<StageKey, Extract<Section, { kind: "stage" }>>();
  let lastStage: Extract<Section, { kind: "stage" }> | undefined;
  let result: Extract<Section, { kind: "result" }> | undefined;
  const early: Item<"status">[] = [];

  const stageSection = (stage: StageKey) => {
    let section = stages.get(stage);
    if (!section) {
      section = { kind: "stage", id: `stage-${stage}`, stage, turns: [], notes: early.splice(0) };
      stages.set(stage, section);
      sections.push(section);
    }
    lastStage = section;
    return section;
  };
  const resultSection = () => {
    if (!result) {
      result = { kind: "result", id: "result", items: [] };
      sections.push(result);
    }
    return result;
  };

  // Only the last "waiting for review" marker is current.
  const lastReview = timeline.items.findLast((i) => i.kind === "review")?.id;

  for (const item of timeline.items) {
    switch (item.kind) {
      case "user":
        sections.push({ kind: "request", id: item.id, text: item.text });
        break;
      case "agent":
        stageSection(stageOf(item.agent)).turns.push(item);
        break;
      case "status":
        if (worthShowing(item)) (lastStage ? lastStage.notes : early).push(item);
        break;
      case "question":
        sections.push({ kind: "question", id: item.id, item, stage: stageOf(item.agent) });
        break;
      case "review":
        if (item.review === "pending" && item.id !== lastReview) break;
        resultSection().items.push(item);
        break;
      case "files":
      case "error":
      case "end":
        resultSection().items.push(item);
        break;
    }
  }
  // The result closes the page, whatever order its parts arrived in.
  if (result) {
    sections.splice(sections.indexOf(result), 1);
    sections.push(result);
  }

  return { sections, steps: buildSteps(timeline, sections) };
}

function buildSteps(timeline: Timeline, sections: Section[]): Step[] {
  const seen = sections.flatMap((s) => (s.kind === "stage" ? [s.stage] : []));
  const planned = timeline.stages.map((name) => BACKEND_STAGES[name] ?? "other");
  const keys: StepKey[] = [];
  for (const key of [...planned, ...seen]) if (!keys.includes(key)) keys.push(key);
  if (!keys.length) return [];

  if (sections.some((s) => s.kind === "question")) {
    const asker = sections.find((s) => s.kind === "question");
    const after = asker?.kind === "question" ? keys.indexOf(asker.stage) : 0;
    keys.splice(after + 1, 0, "ask");
  }
  keys.push("result");

  const status = timeline.status;
  const over = status !== null && !isActive(status);
  let current: StepKey | null = null;
  if (over) {
    current = status === "completed" ? null : "result";
  } else if (status === "waiting_for_user") {
    current = "ask";
  } else {
    const open = Object.values(timeline.open);
    const item = timeline.items[open.length ? Math.max(...open) : -1];
    const last = item?.kind === "agent" ? item : timeline.items.findLast((i) => i.kind === "agent");
    current = last?.kind === "agent" ? stageOf(last.agent) : keys[0];
  }

  const at = current === null ? keys.length : keys.indexOf(current);
  // Once answered, the asking stage runs again with the answers: the questions stay done.
  const answered = sections.every((s) => s.kind !== "question" || s.item.answer !== undefined);
  // A run that was cancelled or failed finished only the stages before the one it stopped in.
  let stoppedAt = keys.length;
  if (over && status !== "completed") {
    const last = timeline.items.findLast((i) => i.kind === "agent");
    stoppedAt = last?.kind === "agent" ? keys.indexOf(stageOf(last.agent)) : -1;
  }
  return keys.map((key, index): Step => {
    if (index === at) return { key, state: "current" };
    if (key === "ask" && answered && current !== "ask") return { key, state: "done" };
    if (index > at) return { key, state: "todo" };
    if (index === stoppedAt) return { key, state: "stopped" };
    return { key, state: index < stoppedAt ? "done" : "todo" };
  });
}

const HANDOFF = /-{3}HANDOFF-{3}[\s\S]*?(-{3}END_HANDOFF-{3}|$)/g;
const QUESTIONS = /-{3}\s*QUESTIONS\s*-{3}[\s\S]*?(-{3}\s*END_QUESTIONS\s*-{3}|$)/gi;
const WAITING = /^WAITING_FOR_USER:[\s\S]*?(\n\n|$)/gm;
// "Routing to: PLANNER", with or without an arrow, tells the pipeline who is next.
const ROUTING = /^[ \t]*(?:(?:->|→)[ \t]*)?Routing to[ \t]*[:：].*$/gm;
// A line of the executor's import map: "todo.py imports: (none)". Written one
// under the other with no list marks, they would run into one paragraph.
const IMPORT_LINE = /^[ \t]*(`?[\w./-]+\.[A-Za-z0-9]{1,8}`? imports[ \t]*[:：].*)$/gm;
const importsAsList = (text: string) => outsideFences(text, (part) => part.replace(IMPORT_LINE, "- $1"));
// Between the files it writes, the executor says which comes next: "Next: tests/test_x.py",
// and "Next: all files complete" after the last. The files themselves are on the page.
const NEXT_FILE = /^[ \t]*Next[ \t]*[:：][ \t]*(?:all files complete|[^\s:：]+\.[A-Za-z0-9]{1,8})[ \t]*\.?[ \t]*$/gim;
const OWN_NAME = /^\s*\[[^\]\n]{1,40}\]\s*\n?/;
// The review's closing lines (a Summary line, then the Verdict) are read by
// the app and shown on the result page, so the review itself ends before them.
const CLOSING = /(?:^[ \t]*\**[ \t]*Summary[ \t]*\**[ \t]*[:：].*\n(?:[ \t]*\n)*)?^[ \t]*\**[ \t]*(?:Verdict|Overall)[ \t]*\**[ \t]*[:：][ \t]*\**[ \t]*(?:APPROVED|NEEDS[ _]WORK)\b.*\n?/gim;
const RULE_AT_END = /\n[ \t]*={6,}[ \t]*\s*$/;
// "-> Executor: EXECUTOR" at the end of a plan step tells the pipeline who runs it.
const ASSIGNED_TO = /[ \t]*(?:->|→)[ \t]*Executor[ \t]*[:：][ \t]*[A-Z][A-Z_]*\b/g;
const AGENT_ID = /\b(?:ORCHESTRATOR|THINKER|PLANNER|EXECUTOR|REVIEWER|(?:ORCH|THINK|PLAN|EXEC|REV)_[A-Z]+)\b/g;
// The thinker has no turn of its own on the short route, so no name there; on the full team it is Soren.
const ROLE_NAMES: Record<string, string> = { THINKER: "Soren" };

/** Runs a change over the text outside code fences and inline code only. */
function outsideCode(text: string, change: (prose: string) => string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      return line.split(/(`[^`\n]*`)/).map((part, i) => (i % 2 ? part : change(part))).join("");
    })
    .join("\n");
}

/** "EXEC_KAI" and "EXECUTOR" are how the pipeline names an agent; a reader knows it as "Kai". */
function namedAgents(text: string): string {
  return outsideCode(text, (prose) =>
    prose.replace(ASSIGNED_TO, "").replace(AGENT_ID, (id) => {
      const name = ROLE_NAMES[id] ?? agentName(id);
      if (name !== id) return name;
      const given = id.split("_")[1];
      return given ? given[0] + given.slice(1).toLowerCase() : id;
    }),
  );
}

/** The text without the closing Summary and Verdict lines, and without the rule drawn above them. */
function withoutClosing(text: string): string {
  const cut = text.replace(CLOSING, "");
  return cut === text ? text : cut.replace(RULE_AT_END, "");
}

// A title an agent boxed between two rules of "=" signs, then its "Label: value" lines.
const BANNER = /^[ \t]*[=═]{6,}[ \t]*\n[ \t]*(\S[^\n]*?)[ \t]*\n[ \t]*[=═]{6,}[ \t]*(?:\n|$)((?:[ \t]*[A-Z][A-Za-z ]{1,24}[:：][ \t]*\S.*(?:\n|$))*)/gm;
const FIELD = /^[ \t]*([A-Z][A-Za-z ]{1,24})[:：][ \t]*(\S.*)$/gm;
const LONE_RULE = /^[ \t]*[=═]{6,}[ \t]*$/gm;

/** Runs a change over the stretches of text between code fences. */
function betweenFences(text: string, change: (prose: string) => string): string {
  return text
    .split(/(^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$)/m)
    .map((part, i) => (i % 2 ? part : change(part)))
    .join("");
}

/**
 * A report an agent drew as a box of "=" rules, as a heading over a short
 * list. Left alone, a rule under a line of text reads as Markdown for "this
 * line is a top heading", and the lines of the report run into one paragraph.
 */
function reportsAsLists(text: string): string {
  return betweenFences(text, (prose) =>
    prose
      .replace(BANNER, (_box, title: string, fields: string) => {
        const heading = /[a-z]/.test(title) ? title : title[0] + title.slice(1).toLowerCase();
        const list = fields.replace(FIELD, "- **$1:** $2").trim();
        return `\n#### ${heading}\n\n${list}\n\n`;
      })
      .replace(LONE_RULE, ""),
  );
}

const LONE_LABEL = /^([A-Z][A-Za-z][A-Za-z ()/-]{1,48}):[ \t]*$/gm;

const FILE_BLOCK = /-{3}\s*FILE:\s*(.+?)\s*-{3}\n([\s\S]*?)(?:-{3}\s*END\s*FILE\s*-{3}|$)/g;

/** A file an agent wrote out, as its name over its content set as code. */
function fileAsCode(path: string, content: string): string {
  // An agent often wraps the whole content in a fence of its own: that is not part of the file.
  const wrapped = /^```\w*\n([\s\S]*?)\n```\s*$/.exec(content);
  const body = (wrapped ? wrapped[1] : content).replace(/\s+$/, "");
  // A fence longer than any run of backticks inside, so the file cannot close it.
  const longest = Math.max(2, ...[...body.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  return `**\`${path}\`**\n\n${fence}\n${body}\n${fence}`;
}

/**
 * An agent's text as a reader wants it: without the blocks meant for the
 * next stage or for the app (handoff, questions, routing), without the
 * agent's own name repeated on top, with its bare "Label:" lines turned
 * into headings, with the fixed labels of its format in the reader's
 * language, and with each file it wrote out shown as a named block of
 * code rather than run into the prose.
 */
export function readableText(text: string, language: string | undefined = i18n.language): string {
  // Files are set aside first: what is inside one is content, not the agent talking.
  const files: string[] = [];
  const prose = text.replace(FILE_BLOCK, (_block, path: string, content: string) => {
    files.push(fileAsCode(path, content));
    return `\n\n\u0000${files.length - 1}\u0000\n\n`;
  });
  const forReaders = prose
    .replace(HANDOFF, "")
    .replace(QUESTIONS, "")
    .replace(WAITING, "")
    .replace(ROUTING, "")
    .replace(NEXT_FILE, "");
  return localLabels(namedAgents(reportsAsLists(withoutClosing(importsAsList(forReaders)
    .replace(OWN_NAME, "")
    .replace(LONE_LABEL, "#### $1")))), language)
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\u0000(\d+)\u0000/g, (_mark, index: string) => files[Number(index)])
    .trim();
}

export interface Brief {
  understanding: string;
  kind: string;
  /** What is left of the text once the lines above are taken out. */
  rest: string;
}

const LABELLED = (label: string) =>
  new RegExp(`^\\s*(?:[-*]\\s*)?\\**\\s*(?:${label})\\s*\\**\\s*[:：]\\s*\\**\\s*(.+)$`, "im");

/** The orchestrator's opening lines, lifted out of its prose. Null when it wrote something else. */
export function parseBrief(text: string, language: string | undefined = i18n.language): Brief | null {
  // The lines are found by their English labels, so those are translated only afterwards.
  const clean = readableText(text, "en");
  const understanding = LABELLED("Understanding").exec(clean);
  if (!understanding) return null;
  const kind = LABELLED("Kind of work|Mode").exec(clean);
  const context = LABELLED("Context used").exec(clean);
  let rest = clean.replace(understanding[0], "");
  if (kind) rest = rest.replace(kind[0], "");
  if (context) rest = rest.replace(context[0], "");
  const tidy = (value: string) => value.replace(/\*\*/g, "").trim();
  return { understanding: tidy(understanding[1]), kind: kind ? tidy(kind[1]) : "", rest: localLabels(rest.trim(), language) };
}


/** The steps that get a page of their own. Understanding and the questions sit above them. */
export function tabsOf(steps: Step[]): Step[] {
  return steps.filter((step) => step.key !== "understand" && step.key !== "ask");
}

/** How long the run worked: first event to last, without the time it waited for answers or for a run slot. */
export function workedSeconds(timeline: Timeline): number | null {
  const whole = secondsBetween(timeline.startedAt, timeline.endedAt);
  return whole == null ? null : Math.max(0, whole - Math.round(timeline.waitedMs / 1000));
}

/** Whole seconds from one backend stamp to another; null when either is missing. */
export function secondsBetween(from?: string | null, to?: string | null): number | null {
  if (!from || !to) return null;
  const span = Date.parse(to) - Date.parse(from);
  return Number.isFinite(span) && span >= 0 ? Math.round(span / 1000) : null;
}

/** How long a stage took, first word to last. */
export function stageSeconds(turns: AgentItem[]): number | null {
  if (turns.some((turn) => turn.streaming)) return null;
  return secondsBetween(turns[0]?.startedAt, turns.findLast((turn) => turn.endedAt)?.endedAt);
}

export interface ResultFile {
  path: string;
  status: "added" | "modified" | "deleted";
  /** Lines added and removed; null when nobody counted. */
  additions: number | null;
  deletions: number | null;
  /** The change itself, when the page holds it and no panel beside it does. */
  diff?: string;
}

export interface Result {
  end?: Item<"end">;
  review?: Item<"review">;
  files: ResultFile[];
  errors: Item<"error">[];
  /** What the executor said it left undone. */
  warnings: string[];
  /** Agents whose turn ended in an error, and what each error said; the run may have carried on without them. */
  stumbled: { names: string[]; errors: string[] };
  models: string[];
  seconds: number | null;
  /** A review stage ran, whether or not it reached a verdict. */
  reviewed: boolean;
}

function countDiff(diff: string): [number, number] {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
  }
  return [additions, deletions];
}

/**
 * How the run ended, gathered from wherever it was said. The files come
 * from the task's branch when it has one (`changes`), which knows what
 * each file gained and lost; otherwise from what the executor reported.
 */
export function resultOf(timeline: Timeline, changes?: ChangedFile[]): Result {
  const items = timeline.items;
  const reviewed = items.findLast((item): item is Item<"review"> => item.kind === "review" && !!item.changes)?.changes;
  let files: ResultFile[];
  if (changes?.length) {
    files = changes.map((file) => ({
      path: file.path,
      status: file.status,
      additions: file.binary ? null : file.additions,
      deletions: file.binary ? null : file.deletions,
    }));
  } else if (reviewed?.length) {
    // The worktree is gone (merged, kept, discarded): what the run ended with is on record.
    files = reviewed.map((file) => ({ ...file }));
  } else {
    const byPath = new Map<string, ResultFile>();
    for (const item of items) {
      if (item.kind !== "files") continue;
      for (const file of item.files) {
        const [additions, deletions] = file.diff ? countDiff(file.diff) : [null, null];
        // Written twice in one run: it is new if it was new the first time.
        const before = byPath.get(file.path);
        byPath.set(file.path, {
          path: file.path,
          status: before?.status === "added" || file.isNew ? "added" : "modified",
          additions, deletions, diff: file.diff,
        });
      }
    }
    files = [...byPath.values()];
  }
  const agents = items.filter((item): item is AgentItem => item.kind === "agent");
  // A turn that failed is on its agent's block, or on its own when the block never opened.
  const shownAs = (agent: string) => agents.findLast((a) => a.agent === agent)?.name || agent;
  const failures = items.flatMap((item) =>
    item.kind === "agent" && item.error
      ? [{ name: item.name, text: item.error }]
      : item.kind === "error" && item.agent
        ? [{ name: shownAs(item.agent), text: item.text }]
        : [],
  );
  const stumbled = {
    names: [...new Set(failures.map((f) => f.name))],
    errors: [...new Set(failures.map((f) => f.text))],
  };
  return {
    end: items.findLast((item): item is Item<"end"> => item.kind === "end"),
    review: items.findLast((item): item is Item<"review"> => item.kind === "review"),
    files,
    errors: items.filter((item): item is Item<"error"> => item.kind === "error"),
    warnings: items.flatMap((item) =>
      item.kind === "status" && item.phase === "execute" && UNFINISHED.test(item.text) ? [item.text] : [],
    ),
    stumbled,
    models: [...new Set(agents.map((agent) => agent.model).filter(Boolean))],
    seconds: workedSeconds(timeline),
    reviewed: agents.some((agent) => stageOf(agent.agent) === "review"),
  };
}

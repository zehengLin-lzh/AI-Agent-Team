import { AlertTriangle, Check, ChevronDown, ChevronRight, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  buildSections, parseBrief, readableText, resultOf, stageSeconds, stepsAsList, tabsOf,
  type AgentItem, type QuestionItem, type Result, type ResultFile, type Section, type Step, type StepKey,
} from "../state/sections";
import { adviceOn } from "../state/report";
import { AdviceLine, ChangeReportView } from "./ChangeReport";
import { localNote } from "../state/labels";
import { shortCount, usedTokens, type TestResult, type Timeline as TimelineState } from "../state/timeline";
import type { AskedQuestion, ChangedFile, ReplyAnswer } from "../types";
import { isActive } from "../types";
import { QuestionForm } from "./QuestionForm";
import { Button, errorMessage, FailureReason, fieldClass, Inline } from "./ui";

export { readableText };

type Stage = Extract<Section, { kind: "stage" }>;

/** The step lines of a plan as a list: see `stepsAsList`. Text that came through `readableText` already is one. */
export const tidy = stepsAsList;

/**
 * Markdown as the app shows it. `plain` skips the tidying of a plan's "Step N:"
 * lines: a document or a reply is shown as it was written.
 */
export function Prose({ text, plain = false }: { text: string; plain?: boolean }) {
  return (
    <div className="prose-agent">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
        }}
      >
        {plain ? text : tidy(text)}
      </Markdown>
    </div>
  );
}

/**
 * A request on one line. A task started from a discussion asks for the plan's
 * title and then quotes what the user said ("> …"); on one line the quote
 * marks run into the text, so only what stands before them is shown there.
 */
const headline = (request: string) => request.split(/\n\s*\n(?=> )/)[0];

/** "42 s", "1 min 52 s": how long something took. */
function useSpan() {
  const { t } = useTranslation();
  return (seconds: number) =>
    seconds < 60
      ? t("span.seconds", { n: seconds })
      : t("span.minutes", { m: Math.floor(seconds / 60), s: seconds % 60 });
}

/**
 * The stages of the run as tabs: one stage on the page at a time. A tab
 * also says where its stage stands (done, running, not reached).
 */
function StageTabs({
  id,
  tabs,
  selected,
  running,
  onSelect,
}: {
  id: string;
  tabs: Step[];
  selected: StepKey | undefined;
  /** The task is still going: its current stage is being worked on. */
  running: boolean;
  onSelect: (key: StepKey) => void;
}) {
  const { t } = useTranslation();
  if (!tabs.length) return null;
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const at = tabs.findIndex((tab) => tab.key === selected);
    const next = tabs[(at + step + tabs.length) % tabs.length];
    onSelect(next.key);
    document.getElementById(`${id}-tab-${next.key}`)?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={t("section.progress")}
      onKeyDown={onKeyDown}
      className="@container sticky top-0 z-10 -mx-1 mb-2 flex gap-0.5 bg-canvas px-1 py-1.5 text-small"
    >
      {tabs.map((tab) => {
        const on = tab.key === selected;
        const live = running && tab.state === "current";
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            id={`${id}-tab-${tab.key}`}
            aria-selected={on}
            aria-controls={`${id}-panel`}
            tabIndex={on ? 0 : -1}
            data-state={tab.state}
            onClick={() => onSelect(tab.key)}
            className={`flex min-w-0 flex-auto cursor-pointer items-center justify-center gap-1 rounded-md px-0.5 py-1 @md:px-1.5 ${
              on
                ? "bg-accent-wash font-medium text-accent"
                : `hover:bg-hover ${
                    live
                      ? "text-run"
                      : tab.state === "done"
                        ? "text-done"
                        : tab.state === "failed"
                          ? "text-fail"
                        : tab.state === "current" || tab.state === "stopped"
                          ? "text-ink"
                          : "text-ink-faint"
                  }`
            }`}
          >
            {/* In a narrow column the colour says it; the tick comes back when there is room. */}
            {tab.state === "done" && <Check size={12} aria-hidden className="hidden shrink-0 @md:block" />}
            {tab.state === "failed" && <X size={12} aria-hidden className="hidden shrink-0 @md:block" />}
            {live && <span aria-hidden className="breathe size-[0.4375rem] shrink-0 rounded-full bg-current" />}
            <span className="truncate">{t(`step.${tab.key}`)}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Long text is cut short until asked for. Finished text shows how it
 * begins; text still being written shows its latest lines, so the page
 * does not grow under the reader while an agent writes.
 */
function Foldable({ text, live, closeOn, whole = false }: { text: string; live: boolean; closeOn: number; whole?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // The reader moved on (answered a question): what they had opened closes again.
  useEffect(() => setOpen(false), [closeOn]);
  const long = text.length > 900 || text.split("\n").length > 14;
  const folded = long && !open && !whole;
  return (
    <>
      <div className={folded ? (live ? "clamped-live" : "clamped") : undefined}>
        <Prose text={text} />
      </div>
      {long && !whole && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 cursor-pointer text-small font-medium text-accent hover:underline"
        >
          {open ? t("task.showLess") : t("task.showAll")}
        </button>
      )}
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2.5 py-0.5 text-read">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** What the backend takes as "build this plan as it stands"; anything else is a change to it. */
const PLAN_ACCEPTED = "Build it";
const PLAN_KEPT = "Keep the plan only";

/** What the backend takes as "their tests may be run", now and in later tasks of the project. */
const TESTS_ALLOWED = "Run them";
const TESTS_REFUSED = "Don't run them";

/** Every turn of a stage, for the reader who wants to see how it got there. */
function Turns({ turns, label, closeOn }: { turns: AgentItem[]; label: string; closeOn: number }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Opened to read before answering: once the answer is sent, it closes again.
  useEffect(() => setOpen(false), [closeOn]);
  return (
    <details className="mt-2" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-small text-ink-soft hover:text-ink">{label}</summary>
      <ol className="mt-2 flex flex-col gap-3 border-l border-line pl-3">
        {turns.map((turn) => (
          <li key={turn.id}>
            <p className="mb-0.5 text-small">
              <span className="font-semibold">{turn.name}</span>
              {turn.model && <span className="ml-2 font-mono text-mini text-ink-faint">{turn.model}</span>}
            </p>
            {readableText(turn.text) ? (
              <Prose text={readableText(turn.text)} />
            ) : (
              <p className="text-small text-ink-faint">{t("task.noOutput")}</p>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** Where a stage stands, in a few words. */
function StageState({ turns }: { turns: AgentItem[] }) {
  const { t } = useTranslation();
  const span = useSpan();
  const writing = turns.findLast((turn) => turn.streaming);
  if (writing) {
    return (
      <span className="inline-flex items-center gap-1.5 text-run">
        <span aria-hidden className="breathe size-[0.4375rem] rounded-full bg-current" />
        {t("section.runningBy", { agent: writing.name })}
      </span>
    );
  }
  if (turns.some((turn) => turn.error)) return <span className="text-fail">{t("section.failed")}</span>;
  // A turn that neither finished nor failed was cut short: the run was cancelled or interrupted.
  if (turns.some((turn) => !turn.endedAt)) return <span className="text-ink-soft">{t("section.stopped")}</span>;
  const seconds = stageSeconds(turns);
  return (
    <span className="text-ink-soft">
      {t("section.done")}
      {seconds != null && seconds > 0 && <span className="text-ink-faint"> · {span(seconds)}</span>}
    </span>
  );
}

/** What surrounds a stage's text: its tool calls, its notes, what went wrong, how it got there. */
function StageExtras({ section, closeOn, brief }: { section: Stage; closeOn: number; brief?: boolean }) {
  const { t, i18n } = useTranslation();
  const { turns, notes } = section;
  const tools = turns.reduce((sum, turn) => sum + turn.toolCalls, 0);
  return (
    <>
      {tools > 0 && <p className="mt-1 text-small text-ink-faint">{t("task.tools", { count: tools })}</p>}
      {notes.map((note) => (
        <p key={note.id} className={`mt-1 text-small ${note.phase === "project" ? "text-ink-faint" : "text-warn"}`}>
          {localNote(note.text, i18n.language)}
        </p>
      ))}
      {turns.filter((turn) => turn.error).map((turn) => (
        <div key={turn.id} role="alert" className="mt-2 max-w-[78ch] rounded-lg bg-fail-wash px-3 py-2 text-fail [overflow-wrap:anywhere]">
          <FailureReason text={turn.error!} />
        </div>
      ))}
      {(turns.length > 1 || brief) && (
        <Turns
          turns={turns}
          closeOn={closeOn}
          label={brief && turns.length === 1 ? t("section.fullText") : t("section.rounds", { count: turns.length })}
        />
      )}
    </>
  );
}

/** What a stage concluded: the turn being written, else the last one that said something. */
function conclusionOf(turns: AgentItem[]) {
  const writing = turns.findLast((turn) => turn.streaming);
  const shown = writing ?? turns.findLast((turn) => readableText(turn.text)) ?? turns[turns.length - 1];
  return { writing, shown, text: shown ? readableText(shown.text) : "" };
}

/**
 * The line above the stages: what was asked, as the team understood it.
 * It opens to the orchestrator's full account, and it is where the
 * questions are reached from.
 */
function BriefBar({
  request,
  section,
  pending,
  answered,
  closeOn,
  onAsk,
}: {
  request: string;
  section?: Stage;
  /** Questions the task is waiting on right now. */
  pending: AskedQuestion[];
  /** How many questions the user has answered so far. */
  answered: number;
  /** Changes when the user answers: whatever they had unfolded folds again. */
  closeOn: number;
  onAsk: () => void;
}) {
  const { t } = useTranslation();
  const body = useId();
  const turns = section?.turns ?? [];
  const { writing, shown, text } = conclusionOf(turns);
  const brief = !writing && shown ? parseBrief(shown.text) : null;
  const failed = turns.some((turn) => turn.error);
  // Null: follow the run. It opens by itself only while the request is first being read.
  const [toggled, setToggled] = useState<boolean | null>(null);
  useEffect(() => setToggled(null), [closeOn]);
  const open = toggled ?? (Boolean(writing) && answered === 0);
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <div className="@container mb-3 rounded-lg bg-surface">
      <div className="flex min-h-8 items-center gap-2 pr-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? body : undefined}
          onClick={() => setToggled(!open)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-hover"
        >
          <Chevron size={14} aria-hidden className="shrink-0 text-ink-faint" />
          <span className="shrink-0 text-small text-ink-soft">{t(brief ? "brief.want" : "brief.request")}</span>
          <span className={open ? "sr-only" : "min-w-0 flex-1 truncate"}><Inline text={brief?.understanding ?? (open ? request : headline(request))} /></span>
        </button>
        {pending.length > 0 ? (
          <button
            type="button"
            onClick={onAsk}
            className="shrink-0 cursor-pointer rounded-md border border-wait-line bg-wait-wash px-2 py-0.5 text-small font-medium text-wait hover:underline"
          >
            {t("brief.answerNow", { count: pending.length })}
          </button>
        ) : writing ? (
          <span className="shrink-0 text-small"><StageState turns={turns} /></span>
        ) : failed ? (
          <span className="shrink-0 text-small text-fail">{t("section.failed")}</span>
        ) : (
          answered > 0 && (
            <button type="button" onClick={onAsk} className="hidden shrink-0 cursor-pointer text-small text-ink-soft hover:text-ink hover:underline @md:block">
              {t("brief.answered", { count: answered })}
            </button>
          )
        )}
      </div>

      {open && (
        <div id={body} className="px-2.5 pb-2.5 pt-0.5" aria-busy={Boolean(writing)}>
          {brief ? (
            <dl>
              {request && <Row label={t("brief.request")}><span className="whitespace-pre-wrap">{request}</span></Row>}
              <Row label={t("brief.want")}><Inline text={brief.understanding} /></Row>
              {brief.kind && <Row label={t("brief.kind")}><Inline text={brief.kind} /></Row>}
              {pending.length > 0 && <Row label={t("brief.open")}>{pending.map((q) => q.text).join(" ")}</Row>}
            </dl>
          ) : (
            <>
              {request && <p className="max-w-[78ch] whitespace-pre-wrap font-medium">{request}</p>}
              {text && (
                <div className="mt-1.5">
                  <Foldable text={text} live={Boolean(writing)} closeOn={closeOn} />
                </div>
              )}
            </>
          )}
          {section && <StageExtras section={section} closeOn={closeOn} brief={Boolean(brief)} />}
          {answered > 0 && pending.length === 0 && (
            <button type="button" onClick={onAsk} className="mt-2 block cursor-pointer text-small text-accent hover:underline @md:hidden">
              {t("brief.answered", { count: answered })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** One stage, alone on the page. */
/**
 * Under a plan that waits: have it built, say what should change and have it
 * written again, or stop there with the plan as the result. It stays in view while the plan is read.
 */
function PlanDecision({ planned, onReply }: { planned: boolean; onReply: (content: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [changing, setChanging] = useState(false);
  const [wish, setWish] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const send = async (content: string) => {
    setSending(true);
    setError("");
    try {
      await onReply(content);
    } catch (e) {
      setError(errorMessage(e));
      setSending(false);
    }
  };
  return (
    <section
      aria-label={t("plan.label")}
      className="sticky bottom-0 z-10 mt-4 rounded-lg border border-wait-line bg-raised px-3.5 py-3 shadow-lg"
    >
      <p className="font-medium">{t(planned ? "plan.ready" : "plan.none")}</p>
      {changing ? (
        <form
          className="mt-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (wish.trim() && !sending) void send(wish.trim());
          }}
        >
          <textarea
            autoFocus
            rows={3}
            value={wish}
            aria-label={t("plan.changeLabel")}
            placeholder={t("plan.placeholder")}
            onChange={(event) => setWish(event.target.value)}
            className={`${fieldClass} resize-y`}
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={sending || !wish.trim()}>
              {sending ? t("ask.sending") : t("plan.rewrite")}
            </Button>
            <Button disabled={sending} onClick={() => setChanging(false)}>{t("plan.back")}</Button>
          </div>
        </form>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={sending} onClick={() => void send(PLAN_ACCEPTED)}>
            {sending ? t("ask.sending") : t(planned ? "plan.build" : "plan.buildWithout")}
          </Button>
          <Button disabled={sending} onClick={() => setChanging(true)}>{t("plan.change")}</Button>
          {planned && <Button disabled={sending} onClick={() => void send(PLAN_KEPT)}>{t("plan.keep")}</Button>}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-small text-fail">{error}</p>}
    </section>
  );
}

/** Asked once per project: running the tests runs code an agent has just written. */
function TestsDecision({ onReply }: { onReply: (content: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const send = async (content: string) => {
    setSending(true);
    setError("");
    try {
      await onReply(content);
    } catch (e) {
      setError(errorMessage(e));
      setSending(false);
    }
  };
  return (
    <section aria-label={t("tests.label")} className="mb-4 rounded-lg border border-wait-line bg-raised px-3.5 py-3 shadow-lg">
      <p className="font-medium">{t("tests.ask")}</p>
      <p className="mt-1 max-w-[78ch] text-small text-ink-soft">{t("tests.why")}</p>
      <p className="mt-1 max-w-[78ch] text-small text-ink-soft">{t("tests.held")}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={sending} onClick={() => void send(TESTS_ALLOWED)}>
          {sending ? t("ask.sending") : t("tests.allow")}
        </Button>
        <Button disabled={sending} onClick={() => void send(TESTS_REFUSED)}>{t("tests.refuse")}</Button>
      </div>
      {error && <p role="alert" className="mt-2 text-small text-fail">{error}</p>}
    </section>
  );
}

/** "23 passed", "2 failed, 21 passed": how the tests went, in a few words. */
function useTestWords() {
  const { t } = useTranslation();
  return ({ status, passed, failed }: TestResult): string => {
    if (status === "passed") return passed ? t("tests.passed", { count: passed }) : t("tests.passedAll");
    if (status === "failed") return failed ? t("tests.failed", { count: failed, passed: passed ?? 0 }) : t("tests.failedAll");
    return t(status === "running" ? "tests.running" : "tests.notRun");
  };
}

/** Over the review: what the tests said, which is what the reviewer was given to go by. */
function TestsLine({ tests, live }: { tests: TestResult; live: boolean }) {
  const { t } = useTranslation();
  const words = useTestWords();
  if (tests.status === "running" && !live) return null;       // the run stopped while they ran
  const tone = { passed: "text-done", failed: "text-fail", running: "text-ink-soft", not_run: "text-ink-soft" }[tests.status];
  return (
    <section aria-label={t("tests.title")} className="mb-3 rounded-lg bg-surface px-3 py-2 text-small">
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-medium">{t("tests.title")}</span>
        <span className={tone}>{words(tests)}</span>
        {tests.command && <code className="min-w-0 font-mono text-mini text-ink-soft [overflow-wrap:anywhere]">{tests.command}</code>}
      </p>
      {tests.status === "not_run" && (
        <p className="mt-0.5 text-ink-soft">{t(`tests.reason.${tests.reason || "setup"}`, { detail: tests.detail })}</p>
      )}
      {tests.failedBefore && <p className="mt-0.5 text-ink-soft">{t("tests.failedBefore")}</p>}
      {tests.status !== "passed" && tests.output && (
        <details className="mt-1">
          <summary className="cursor-pointer text-accent hover:underline">{t("tests.output")}</summary>
          <pre className="mt-1 max-h-72 overflow-auto rounded-md border border-line bg-code p-3 font-mono text-mini leading-snug">{tests.output}</pre>
        </details>
      )}
    </section>
  );
}

function StagePanel({ section, closeOn, whole }: { section: Stage; closeOn: number; whole?: boolean }) {
  const { t } = useTranslation();
  const { turns, stage } = section;
  const { writing, text } = conclusionOf(turns);
  const names = [...new Set(turns.map((turn) => turn.name))].join(t("section.and"));
  const failed = turns.some((turn) => turn.error);
  return (
    <>
      <header className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h3 className="text-[0.9375rem] font-semibold">{t(`stage.${stage}`)}</h3>
        <span className="text-small text-ink-soft">{names}</span>
        <span className="ml-auto text-small"><StageState turns={turns} /></span>
      </header>
      <div aria-busy={Boolean(writing)}>
        {text ? (
          <Foldable text={text} live={Boolean(writing)} closeOn={closeOn} whole={whole} />
        ) : (
          !writing && !failed && <p className="text-ink-faint">{t("task.noOutput")}</p>
        )}
      </div>
      <StageExtras section={section} closeOn={closeOn} />
    </>
  );
}

/**
 * The agents' questions, in a window of their own over the page. It can be
 * put aside and reopened from the line above the stages; once answered it
 * shows what was asked and what was said.
 */
function QuestionDialog({
  open,
  asker,
  pending,
  answered,
  onClose,
  onReply,
}: {
  open: boolean;
  asker?: string;
  /** The question the task is waiting on, if any. */
  pending?: QuestionItem;
  answered: QuestionItem[];
  onClose: () => void;
  onReply?: (content: string, answers: ReplyAnswer[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const title = useId();
  const panel = useRef<HTMLDivElement>(null);
  const form = Boolean(pending && onReply);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    // Focus goes into the window, and back to where it was when the window goes.
    const before = document.activeElement as HTMLElement | null;
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.();
    };
  }, [open]);

  // A form being filled in stays mounted while put aside, so nothing typed is lost.
  if (!open && !form) return null;
  // An agent that asked in prose still gets one question, answered by typing.
  const questions: AskedQuestion[] = pending?.questions.length
    ? pending.questions
    : [{ id: "q1", text: pending?.question ?? "", multi: false, options: [] }];

  return createPortal(
    <div
      hidden={!open}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title}
        tabIndex={-1}
        className="selectable flex max-h-full w-full max-w-[34rem] flex-col rounded-xl border border-line-strong bg-raised text-read shadow-2xl outline-none"
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-line py-2 pl-4 pr-2">
          <h2 id={title} className="min-w-0 flex-1 truncate text-small font-medium text-ink-soft">
            {form ? t("ask.title", { agent: asker || t("question.someone") }) : t("ask.answersTitle")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-small text-ink-soft hover:bg-hover hover:text-ink"
          >
            {form ? t("ask.later") : t("ask.close")}
            <X size={14} aria-hidden />
          </button>
        </header>
        <div className="min-h-0 overflow-y-auto px-4 py-3.5">
          {form ? (
            <QuestionForm key={pending!.id} bare questions={questions} onReply={onReply!} />
          ) : (
            <dl className="flex flex-col gap-3">
              {answered.flatMap((item) =>
                item.answers?.length
                  ? item.answers.map((a, i) => (
                      <div key={`${item.id}-${i}`}>
                        <dt className="whitespace-pre-wrap font-medium"><Inline text={a.question} /></dt>
                        <dd className="mt-0.5 whitespace-pre-wrap text-ink-soft [overflow-wrap:anywhere]"><Inline text={a.answer} /></dd>
                      </div>
                    ))
                  : [
                      <div key={item.id}>
                        <dt className="whitespace-pre-wrap font-medium"><Inline text={item.question} /></dt>
                        <dd className="mt-0.5 whitespace-pre-wrap text-ink-soft [overflow-wrap:anywhere]"><Inline text={item.answer ?? ""} /></dd>
                      </div>,
                    ],
              )}
            </dl>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Counts({ file }: { file: ResultFile }) {
  if (file.additions == null || file.deletions == null) return <span />;
  return (
    <span className="shrink-0 font-mono text-mini">
      <span className="text-done">+{file.additions}</span>
      {file.deletions > 0 && <span className="text-fail"> −{file.deletions}</span>}
    </span>
  );
}

/** One figure about the run, under its name. */
function Figure({ label, children, tone = "" }: { label: string; children: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0 rounded-lg bg-surface px-2.5 py-1.5">
      <dt className="text-mini text-ink-soft">{label}</dt>
      <dd className={`truncate ${tone}`}>{children}</dd>
    </div>
  );
}

const tokens = shortCount;

function Folded({ when, label, children }: { when: boolean; label: string; children: ReactNode }) {
  if (!when) return <div>{children}</div>;
  return (
    <details>
      <summary className="cursor-pointer text-small text-accent hover:underline">{label}</summary>
      {children}
    </details>
  );
}

/**
 * How the run ended: what was done in a sentence, whether the review
 * passed, each file with what it gained and lost, what the run cost, and
 * what is left for the user to decide.
 */
function ResultPanel({
  timeline,
  result,
  onOpenFile,
  onSeeReview,
  actions,
  planActions,
  said,
  asAnswer,
}: {
  timeline: TimelineState;
  result: Result;
  /** The last stage of a run that was never going to write files: what it said is the result. */
  said?: Stage;
  /** That stage answered a question, rather than planning work for later. */
  asAnswer?: boolean;
  onOpenFile?: (path: string) => void;
  /** Show the review stage, where a verdict's reasons are. */
  onSeeReview?: () => void;
  actions?: ReactNode;
  /** What can be done with a plan that is the run's result; shown above it. */
  planActions?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const span = useSpan();
  const testWords = useTestWords();
  const { end, review, files, errors, warnings, stumbled, models, seconds, reviewed } = result;
  const outcome = timeline.outcome;
  const status = end?.status;
  const verdict = outcome?.verdict || "";
  // With a report the page says what changed in words, and the code stays closed until asked for.
  const report = status === "completed" ? timeline.report : null;
  const seeCode = (path: string) => {
    const open = onOpenFile;
    const file = files.find((f) => f.path === path || f.path.endsWith(`/${path}`));
    if (open && file) {
      return (
        <button type="button" onClick={() => open(file.path)} className="cursor-pointer text-accent hover:underline">
          {t("report.seeCode")}
        </button>
      );
    }
    const written = timeline.items.flatMap((item) => (item.kind === "files" ? item.files : [])).findLast((f) => f.path === path);
    return written?.diff ? (
      <details>
        <summary className="cursor-pointer text-accent hover:underline">{t("report.seeCode")}</summary>
        <pre className="mt-1 overflow-x-auto rounded-md border border-line bg-code p-3 font-mono text-small leading-snug text-ink">
          {written.diff}
        </pre>
      </details>
    ) : null;
  };
  const used = usedTokens(timeline);
  // Shown in full: it is what the run was for.
  const answer = status === "completed" && !files.length && said ? conclusionOf(said.turns).text : "";
  const isAnswer = Boolean(answer) && said?.stage === "plan" && Boolean(asAnswer);
  const nothingWritten = isAnswer
    ? t("result.answerReady")
    : answer && said?.stage === "plan"
      ? t("result.planReady")
      : t("result.noFiles");

  return (
    <div className="flex flex-col gap-3">
      <div>
        {!end ? (
          // A task known to be over whose record has not arrived yet is loading, not running.
          <p className="text-ink-soft">
            {timeline.status !== null && !isActive(timeline.status) ? t("model.loading") : t("result.running")}
          </p>
        ) : status === "completed" ? (
          <h3 className="max-w-[78ch] text-[0.9375rem] font-semibold leading-snug">
            {outcome?.summary
              ? <Inline text={outcome.summary} />
              : (files.length ? t("result.wrote", { count: files.length }) : nothingWritten)}
          </h3>
        ) : (
          <>
            <h3 className={`text-[0.9375rem] font-semibold ${status === "failed" ? "text-fail" : ""}`}>{t(`end.${status}`)}</h3>
            {end.error && <div className="mt-1 max-w-[78ch] text-ink-soft [overflow-wrap:anywhere]"><FailureReason text={end.error} /></div>}
          </>
        )}
        {review ? (
          <p className={`mt-1 max-w-[78ch] ${review.review === "merged" ? "text-done" : "text-ink-soft"}`}>
            {review.review === "pending"
              ? t("result.where.pending", { count: review.files })
              : t(`review.done.${review.review}`, { branch: review.branch, base: review.baseBranch })}
          </p>
        ) : (
          end && files.length > 0 && <p className="mt-1 text-ink-soft">{t("result.where.direct")}</p>
        )}
      </div>

      {report && (
        <AdviceLine
          advice={adviceOn(report, outcome, timeline.tests, warnings.length + stumbled.names.length)}
          onSeeReview={onSeeReview}
        />
      )}

      {end && !report && (
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))] gap-2">
          {reviewed && (
            <Figure
              label={t("stage.review")}
              tone={verdict === "approved" ? "text-done" : verdict === "needs_work" ? "text-warn" : "text-ink-soft"}
            >
              {t(`verdict.${verdict || "none"}`)}
            </Figure>
          )}
          {timeline.tests && timeline.tests.status !== "running" && timeline.tests.reason !== "no_tests" && (
            <Figure
              label={t("tests.title")}
              tone={timeline.tests.status === "passed" ? "text-done" : timeline.tests.status === "failed" ? "text-fail" : "text-ink-soft"}
            >
              {testWords(timeline.tests)}
            </Figure>
          )}
          {seconds != null && seconds > 0 && <Figure label={t("result.took")}>{span(seconds)}</Figure>}
          {models.length > 0 && (
            <Figure label={t("result.models", { count: models.length })}>
              <span title={models.join("\n")}>{models.map((model) => model.split("/").pop()).join(t("section.and"))}</span>
            </Figure>
          )}
          {used != null && <Figure label={t("result.tokens")}>{tokens(used)}</Figure>}
        </dl>
      )}

      {verdict === "needs_work" && onSeeReview && !report && (
        <p className="flex items-start gap-1.5 text-warn">
          <AlertTriangle size={14} aria-hidden className="mt-[0.2rem] shrink-0" />
          <span>
            {t("result.needsWork")}{" "}
            <button type="button" onClick={onSeeReview} className="cursor-pointer font-medium underline">
              {t("result.seeReview")}
            </button>
          </span>
        </p>
      )}
      {status === "completed" && stumbled.names.length > 0 && (
        <div className="flex items-start gap-1.5 text-warn">
          <AlertTriangle size={14} aria-hidden className="mt-[0.2rem] shrink-0" />
          <div className="min-w-0">
            <p>{t("result.stumbled", { names: stumbled.names.join(t("section.and")) })}</p>
            {stumbled.errors.map((text) => (
              <div key={text} className="max-w-[78ch] text-small text-ink-soft [overflow-wrap:anywhere]"><FailureReason text={text} /></div>
            ))}
          </div>
        </div>
      )}
      {warnings.map((warning, i) => (
        <p key={i} className="flex items-start gap-1.5 text-warn">
          <AlertTriangle size={14} aria-hidden className="mt-[0.2rem] shrink-0" />
          <span className="[overflow-wrap:anywhere]">{localNote(warning, i18n.language)}</span>
        </p>
      ))}
      {errors
        // Said once: a failure's reason is under the heading, and in a run that finished an
        // agent's own failure is the warning above.
        .filter((error) => !end?.error?.includes(error.text) && !(status === "completed" && error.agent))
        .map((error) => (
        <div key={error.id} role="alert" className="max-w-[78ch] rounded-lg bg-fail-wash px-3.5 py-2.5 text-fail [overflow-wrap:anywhere]">
          <FailureReason text={error.text} />
        </div>
      ))}

      {answer && !isAnswer && planActions}
      {answer && said && (
        <section className="border-t border-line pt-3">
          <header className="mb-2 flex flex-wrap items-baseline gap-x-2">
            <h4 className="text-[0.9375rem] font-semibold">{isAnswer ? t("result.answer") : t(`stage.${said.stage}`)}</h4>
            <span className="text-small text-ink-soft">
              {[...new Set(said.turns.map((turn) => turn.name))].join(t("section.and"))}
            </span>
          </header>
          <Prose text={answer} />
        </section>
      )}

      {report && (
        <ChangeReportView
          report={report}
          tests={timeline.tests}
          testsLine={
            !timeline.tests || timeline.tests.status === "running" ? t("tests.notRun")
              : timeline.tests.status === "not_run"
                ? t(`tests.reason.${timeline.tests.reason || "setup"}`, { detail: timeline.tests.detail })
                : [testWords(timeline.tests), timeline.tests.failedBefore && t("tests.failedBefore")].filter(Boolean).join(t("report.comma"))
          }
          seeCode={seeCode}
        />
      )}

      {files.length > 0 && (
        // Folded under a report, which has already said where the changes are.
        <Folded when={report != null} label={t("report.allFiles", { count: files.length })}>
          {!report && <h4 className="text-small font-semibold">{t("result.files", { count: files.length })}</h4>}
          <ul className="mt-1">
            {files.map((file) => (
              <li key={file.path} className="border-t border-line py-1 first:border-t-0">
                <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3">
                  {onOpenFile ? (
                    <button
                      type="button"
                      title={t("result.openDiff")}
                      onClick={() => onOpenFile(file.path)}
                      className="min-w-0 cursor-pointer truncate text-left font-mono text-small hover:text-accent hover:underline"
                    >
                      {file.path}
                    </button>
                  ) : (
                    <span className="min-w-0 truncate font-mono text-small" title={file.path}>{file.path}</span>
                  )}
                  <span className={`text-small ${file.status === "added" ? "text-done" : file.status === "deleted" ? "text-fail" : "text-ink-soft"}`}>
                    {t(`review.status.${file.status}`)}
                  </span>
                  <Counts file={file} />
                </div>
                {file.diff && !onOpenFile && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-small text-accent hover:underline">{t("files.diff")}</summary>
                    <pre className="mt-1 overflow-x-auto rounded-md border border-line bg-code p-3 font-mono text-small leading-snug">
                      {file.diff}
                    </pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </Folded>
      )}

      {report && (
        <p className="text-small text-ink-soft">
          {[
            seconds != null && seconds > 0 && `${t("result.took")} ${span(seconds)}`,
            models.length > 0 && models.map((model) => model.split("/").pop()).join(t("section.and")),
            used != null && `${tokens(used)} tokens`,
          ].filter(Boolean).join(" · ")}
        </p>
      )}

      {actions}
    </div>
  );
}

export function Timeline({
  timeline,
  onReply,
  changes,
  onOpenFile,
  actions,
  planActions,
}: {
  timeline: TimelineState;
  /** Sends the user's answer to the question the task is waiting on. */
  onReply?: (content: string, answers: ReplyAnswer[]) => Promise<void>;
  /** What the task's own branch changed, when it has one. */
  changes?: ChangedFile[];
  /** Show one changed file beside the page. */
  onOpenFile?: (path: string) => void;
  /** What the user can do with the changes once the run is over. */
  actions?: ReactNode;
  /** What can be done with a plan that is the run's result; shown above it. */
  planActions?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const { sections, steps } = buildSections(timeline);
  const tabs = tabsOf(steps);
  const active = timeline.status !== null && isActive(timeline.status);
  const over = timeline.status !== null && !active;

  const stages = sections.filter((s): s is Stage => s.kind === "stage");
  const request = sections.find((s) => s.kind === "request");
  const everyAsk = timeline.items.filter((i): i is QuestionItem => i.kind === "question");
  const asked = everyAsk.filter((q) => !q.aboutPlan && !q.aboutTests);
  const plans = everyAsk.filter((q) => q.aboutPlan);
  const undecided = timeline.status === "waiting_for_user" ? plans.find((q) => q.answer === undefined) : undefined;
  const lastAsk = everyAsk.at(-1);
  const testsAsked = timeline.status === "waiting_for_user" && lastAsk?.aboutTests && lastAsk.answer === undefined ? lastAsk : undefined;
  const wishes = plans.filter((q) => q.answer && q.answer !== PLAN_ACCEPTED && q.answer !== PLAN_KEPT);
  const answered = asked.filter((q) => q.answer !== undefined);
  const pending = timeline.status === "waiting_for_user" ? asked.findLast((q) => q.answer === undefined) : undefined;
  const asker = timeline.items.findLast((i) => i.kind === "agent" && i.agent === (pending ?? answered.at(-1))?.agent);

  // The page follows the run until the reader picks a stage; when the run ends it shows the result.
  const follow: StepKey | undefined = over
    ? "result"
    : (tabs.find((tab) => tab.state === "current") ?? tabs.findLast((tab) => tab.state === "done") ?? tabs[0])?.key;
  const [picked, setPicked] = useState<StepKey | null>(null);
  // Also when a plan waits to be read: that is where the reader is needed.
  useEffect(() => setPicked(null), [over, undecided?.id]);
  const selected = tabs.length
    ? picked && tabs.some((tab) => tab.key === picked) ? picked : follow
    : over ? "result" : undefined;
  useEffect(() => {
    // A new page starts at its top.
    const scroller = root.current?.closest("[data-scroll]");
    if (scroller) scroller.scrollTop = 0;
  }, [selected]);

  // The questions come forward when asked, and step back once answered.
  const [asking, setAsking] = useState(false);
  useEffect(() => setAsking(Boolean(pending)), [pending?.id]);

  const understand = stages.find((s) => s.stage === "understand");
  const section = stages.find((s) => s.stage === selected);
  // A run with no build stage (plan only, or a question answered) writes nothing: the last stage
  // that wrote for the user is the result. A review judges that text, so it only stands in when
  // nothing else was said.
  const spoke = (s: Stage) => s.stage !== "understand" && Boolean(conclusionOf(s.turns).text);
  const said = tabs.some((tab) => tab.key === "build")
    ? undefined
    : (stages.findLast((s) => spoke(s) && s.stage !== "review") ?? stages.findLast(spoke));
  // Reviewed but never built: the run was asked a question, and its planning stage wrote the answer.
  const asAnswer = tabs.some((tab) => tab.key === "review");
  return (
    <div ref={root} className="text-read">
      <StageTabs
        id={id}
        tabs={tabs}
        selected={selected}
        running={active}
        onSelect={(key) => setPicked(key === follow ? null : key)}
      />
      {(request || understand) && (
        <BriefBar
          request={request?.kind === "request" ? request.text : ""}
          section={understand}
          pending={pending ? (pending.questions.length ? pending.questions : [{ id: "q1", text: pending.question, multi: false, options: [] }]) : []}
          answered={answered.reduce((sum, q) => sum + (q.answers?.length || 1), 0)}
          closeOn={answered.length}
          onAsk={() => setAsking(true)}
        />
      )}
      {testsAsked && onReply && <TestsDecision key={testsAsked.id} onReply={(content) => onReply(content, [])} />}
      {selected ? (
        <div
          role={tabs.length ? "tabpanel" : undefined}
          id={`${id}-panel`}
          aria-labelledby={tabs.length ? `${id}-tab-${selected}` : undefined}
        >
          {selected === "result" ? (
            <ResultPanel
              timeline={timeline}
              result={resultOf(timeline, changes)}
              onOpenFile={onOpenFile}
              onSeeReview={tabs.some((tab) => tab.key === "review") ? () => setPicked("review") : undefined}
              actions={actions}
              planActions={planActions}
              said={said}
              asAnswer={asAnswer}
            />
          ) : (
            <>
              {selected === "plan" && wishes.map((q) => (
                <p key={q.id} className="mb-2 text-small text-ink-soft [overflow-wrap:anywhere]">{t("plan.asked", { wish: q.answer })}</p>
              ))}
              {selected === "review" && timeline.tests && <TestsLine tests={timeline.tests} live={active} />}
              {section ? (
                <StagePanel key={section.id} section={section} closeOn={answered.length} whole={selected === "plan" && Boolean(undecided)} />
              ) : !(selected === "plan" && undecided) && !(testsAsked || (selected === "review" && timeline.tests?.status === "running" && active)) && (
                <p className="text-ink-faint">
                  {t(active && tabs.some((tab) => tab.key === selected && tab.state === "current") ? "section.thinking" : "section.notStarted")}
                </p>
              )}
              {selected === "plan" && undecided && onReply && (
                <PlanDecision
                  key={undecided.id}
                  planned={Boolean(section && conclusionOf(section.turns).text)}
                  onReply={(content) => onReply(content, [])}
                />
              )}
            </>
          )}
        </div>
      ) : (
        active && <p className="text-small text-ink-faint">{t("section.preparing")}</p>
      )}
      <QuestionDialog
        open={asking}
        asker={asker?.kind === "agent" ? asker.name : undefined}
        pending={pending}
        answered={answered}
        onClose={() => setAsking(false)}
        onReply={onReply}
      />
    </div>
  );
}

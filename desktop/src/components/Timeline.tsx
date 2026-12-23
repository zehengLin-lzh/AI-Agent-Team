import { Check } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  buildSections, parseBrief, readableText,
  type AgentItem, type QuestionItem, type ResultItem, type Section, type Step,
} from "../state/sections";
import type { Timeline as TimelineState, TimelineItem } from "../state/timeline";
import type { AskedQuestion, ReplyAnswer } from "../types";
import { isActive } from "../types";
import { QuestionForm } from "./QuestionForm";

export { readableText };

function Prose({ text }: { text: string }) {
  return (
    <div className="prose-agent">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

/** Where the run is, as a row of steps across the top. */
function StageBar({ steps }: { steps: Step[] }) {
  const { t } = useTranslation();
  if (steps.length < 2) return null;
  return (
    <ol
      aria-label={t("section.progress")}
      className="@container sticky top-0 z-10 -mx-1 mb-4 flex gap-0.5 bg-canvas px-1 py-1.5 text-small"
    >
      {steps.map((step) => (
        <li
          key={step.key}
          aria-current={step.state === "current" ? "step" : undefined}
          data-state={step.state}
          className={`flex min-w-0 flex-auto items-center justify-center gap-1 rounded-md px-0.5 py-1 @md:px-1.5 ${
            step.state === "current"
              ? "bg-accent-wash font-medium text-accent"
              : step.state === "done"
                ? "text-done"
                : "text-ink-faint"
          }`}
        >
          {/* In a narrow column the colour says it; the tick comes back when there is room. */}
          {step.state === "done" && <Check size={12} aria-hidden className="hidden shrink-0 @xl:block" />}
          <span className="truncate">{t(`step.${step.key}`)}</span>
        </li>
      ))}
    </ol>
  );
}

/** A numbered section of the page: what it is, who did it, where it stands. */
function SectionShell({
  number,
  title,
  who,
  state,
  children,
}: {
  number: number;
  title: string;
  who?: string;
  state?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="border-t border-line pt-3.5 first:border-t-0 first:pt-0">
      <header className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span
          aria-hidden
          className="flex size-5 shrink-0 items-center justify-center rounded-full border border-line-strong text-mini text-ink-soft"
        >
          {number}
        </span>
        <h3 className="text-[0.9375rem] font-semibold">{title}</h3>
        {who && <span className="text-small text-ink-soft">{who}</span>}
        {state && <span className="ml-auto text-small">{state}</span>}
      </header>
      {children}
    </section>
  );
}

/**
 * Long text is cut short until asked for. Finished text shows how it
 * begins; text still being written shows its latest lines, so the page
 * does not grow under the reader while an agent writes.
 */
function Foldable({ text, live, closeOn }: { text: string; live: boolean; closeOn: number }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // The reader moved on (answered a question): what they had opened closes again.
  useEffect(() => setOpen(false), [closeOn]);
  const long = text.length > 900 || text.split("\n").length > 14;
  const folded = long && !open;
  return (
    <>
      <div className={folded ? (live ? "clamped-live" : "clamped") : undefined}>
        <Prose text={text} />
      </div>
      {long && (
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

/** Plain text with its `code` spans set as code. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/`([^`]+)`/).map((part, i) =>
        i % 2 ? (
          <code key={i} className="rounded bg-code px-1 font-mono text-[0.9em]">{part}</code>
        ) : (
          part
        ),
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

function StageSection({
  section,
  number,
  open,
  closeOn,
}: {
  section: Extract<Section, { kind: "stage" }>;
  number: number;
  /** Questions of this stage the user has not answered yet. */
  open: AskedQuestion[];
  /** Changes when the user answers: whatever they had unfolded folds again. */
  closeOn: number;
}) {
  const { t } = useTranslation();
  const { turns, notes, stage } = section;
  const writing = turns.findLast((turn) => turn.streaming);
  // What the stage concluded: the turn being written, else the last one that said something.
  const shown = writing ?? turns.findLast((turn) => readableText(turn.text)) ?? turns[turns.length - 1];
  const text = shown ? readableText(shown.text) : "";
  const names = [...new Set(turns.map((turn) => turn.name))].join(t("section.and"));
  const errors = turns.filter((turn) => turn.error);
  const tools = turns.reduce((sum, turn) => sum + turn.toolCalls, 0);
  const brief = stage === "understand" && !writing ? parseBrief(shown?.text ?? "") : null;

  const state = writing ? (
    <span className="inline-flex items-center gap-1.5 text-run">
      <span aria-hidden className="breathe size-[0.4375rem] rounded-full bg-current" />
      {t("section.runningBy", { agent: writing.name })}
    </span>
  ) : errors.length ? (
    <span className="text-fail">{t("section.failed")}</span>
  ) : (
    <span className="text-ink-soft">{t("section.done")}</span>
  );

  return (
    <SectionShell number={number} title={t(`stage.${stage}`)} who={names} state={state}>
      <div aria-busy={Boolean(writing)}>
        {brief ? (
          <dl>
            <Row label={t("brief.want")}><Inline text={brief.understanding} /></Row>
            {brief.kind && <Row label={t("brief.kind")}><Inline text={brief.kind} /></Row>}
            {open.length > 0 && <Row label={t("brief.open")}>{open.map((q) => q.text).join(" ")}</Row>}
          </dl>
        ) : text ? (
          <Foldable text={text} live={Boolean(writing)} closeOn={closeOn} />
        ) : (
          !writing && !errors.length && <p className="text-ink-faint">{t("task.noOutput")}</p>
        )}
      </div>

      {tools > 0 && <p className="mt-1 text-small text-ink-faint">{t("task.tools", { count: tools })}</p>}
      {notes.map((note) => (
        <p key={note.id} className={`mt-1 text-small ${note.phase === "project" ? "text-ink-faint" : "text-warn"}`}>
          {note.text}
        </p>
      ))}
      {errors.map((turn) => (
        <p key={turn.id} role="alert" className="mt-2 max-w-[78ch] rounded-lg bg-fail-wash px-3 py-2 text-fail [overflow-wrap:anywhere]">
          {turn.error}
        </p>
      ))}

      {(turns.length > 1 || brief) && (
        <Turns
          turns={turns}
          closeOn={closeOn}
          label={brief && turns.length === 1 ? t("section.fullText") : t("section.rounds", { count: turns.length })}
        />
      )}
    </SectionShell>
  );
}

function QuestionSection({
  item,
  number,
  asker,
  waiting,
  onReply,
}: {
  item: QuestionItem;
  number: number;
  asker?: string;
  /** The task is waiting on this question right now. */
  waiting: boolean;
  onReply?: (content: string, answers: ReplyAnswer[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const answered = item.answer !== undefined;
  // An agent that asked in prose still gets one question, answered by typing.
  const questions: AskedQuestion[] = item.questions.length
    ? item.questions
    : [{ id: "q1", text: item.question, multi: false, options: [] }];

  const state = answered ? (
    <span className="text-ink-soft">{t("section.answered")}</span>
  ) : waiting ? (
    <span className="font-medium text-wait">{t("section.waiting")}</span>
  ) : (
    <span className="text-ink-faint">{t("section.notAnswered")}</span>
  );

  return (
    <SectionShell number={number} title={t("stage.ask")} who={asker} state={state}>
      {answered ? (
        item.answers?.length ? (
          <dl className="flex flex-col gap-1.5">
            {item.answers.map((a, i) => (
              <div key={i} className="text-read">
                <dt className="text-small text-ink-soft">{a.question}</dt>
                <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{a.answer}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <>
            <p className="whitespace-pre-wrap text-small text-ink-soft">{item.question}</p>
            <p className="mt-1 whitespace-pre-wrap text-read">
              <span className="text-small text-ink-soft">{t("question.yourAnswer")}: </span>
              {item.answer}
            </p>
          </>
        )
      ) : waiting && onReply ? (
        <QuestionForm key={item.id} questions={questions} onReply={onReply} />
      ) : (
        <ul className="list-disc pl-5 text-read text-ink-soft">
          {questions.map((q) => (
            <li key={q.id} className="whitespace-pre-wrap">{q.text}</li>
          ))}
        </ul>
      )}
    </SectionShell>
  );
}

type FilesItem = Extract<TimelineItem, { kind: "files" }>;

function Files({ item }: { item: FilesItem }) {
  const { t } = useTranslation();
  return (
    <div>
      {/* Where they went is the task's folder, already named in the bar above. */}
      <h4 className="text-small font-semibold">{t("files.heading")}</h4>
      <ul className="mt-0.5">
        {item.files.map((file) => (
          <li key={file.path} className="py-0.5">
            <span className="font-mono text-small [overflow-wrap:anywhere]">{file.path}</span>
            <span className={`ml-2 text-small ${file.isNew ? "text-done" : "text-ink-soft"}`}>
              {file.isNew ? t("files.new") : t("files.changed")}
            </span>
            {file.diff && (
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
    </div>
  );
}

function ResultPart({ item }: { item: ResultItem }) {
  const { t } = useTranslation();
  switch (item.kind) {
    case "files":
      return <Files item={item} />;
    case "error":
      return (
        <p role="alert" className="max-w-[78ch] rounded-lg bg-fail-wash px-3.5 py-2.5 text-fail [overflow-wrap:anywhere]">
          {item.text}
        </p>
      );
    case "review":
      return item.review === "pending" ? (
        <p className="max-w-[78ch] rounded-lg bg-accent-wash px-3.5 py-2.5">
          <span className="font-semibold">{t("review.note.pending", { count: item.files })}</span>{" "}
          {t("review.note.pendingHint")}
        </p>
      ) : (
        <p className={`font-medium ${item.review === "merged" ? "text-done" : "text-ink-soft"}`}>
          {t(`review.done.${item.review}`, { branch: item.branch, base: item.baseBranch })}
        </p>
      );
    case "end":
      return (
        <p
          className={`font-medium ${
            item.status === "completed" ? "text-done" : item.status === "failed" ? "text-fail" : "text-ink-soft"
          }`}
        >
          {t(`end.${item.status}`)}
          {item.error && (
            <span className="mt-1 block max-w-[78ch] font-normal [overflow-wrap:anywhere]">{item.error}</span>
          )}
        </p>
      );
  }
}

export function Timeline({
  timeline,
  onReply,
}: {
  timeline: TimelineState;
  /** Sends the user's answer to the question the task is waiting on. */
  onReply?: (content: string, answers: ReplyAnswer[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { sections, steps } = buildSections(timeline);
  const waiting = timeline.status === "waiting_for_user";
  const active = timeline.status !== null && isActive(timeline.status);
  const pending = timeline.items.findLast((i) => i.kind === "question" && i.answer === undefined);
  const names = new Map<string, string>();
  for (const item of timeline.items) if (item.kind === "agent") names.set(item.agent, item.name);
  const started = sections.some((s) => s.kind === "stage");
  const answered = timeline.items.filter((i) => i.kind === "question" && i.answer !== undefined).length;

  let number = 0;
  return (
    <div className="text-read">
      <StageBar steps={steps} />
      <div className="flex flex-col gap-3.5">
        {sections.map((section) => {
          switch (section.kind) {
            case "request":
              return (
                <p key={section.id} className="max-w-[78ch] whitespace-pre-wrap text-[0.9375rem] font-semibold leading-snug">
                  {section.text}
                </p>
              );
            case "stage":
              return (
                <StageSection
                  key={section.id}
                  section={section}
                  number={++number}
                  open={
                    pending?.kind === "question" && waiting && section.stage === "understand" ? pending.questions : []
                  }
                  closeOn={answered}
                />
              );
            case "question":
              return (
                <QuestionSection
                  key={section.id}
                  item={section.item}
                  number={++number}
                  asker={names.get(section.item.agent)}
                  waiting={waiting && section.item.id === pending?.id}
                  onReply={onReply}
                />
              );
            case "result":
              return (
                <SectionShell key={section.id} number={++number} title={t("stage.result")}>
                  <div className="flex flex-col gap-2.5">
                    {section.items.map((item) => (
                      <ResultPart key={item.id} item={item} />
                    ))}
                  </div>
                </SectionShell>
              );
          }
        })}
        {active && !started && <p className="text-small text-ink-faint">{t("section.preparing")}</p>}
      </div>
    </div>
  );
}

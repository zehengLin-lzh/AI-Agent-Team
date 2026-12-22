import { useState } from "react";
import { useTranslation } from "react-i18next";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { TimelineItem } from "../state/timeline";

/** Agents end their turn with a machine-readable block meant for the next stage, not the reader. */
export function readableText(text: string): string {
  return text
    .replace(/-{3}HANDOFF-{3}[\s\S]*?(-{3}END_HANDOFF-{3}|$)/g, "")
    .trimEnd();
}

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

type AgentItem = Extract<TimelineItem, { kind: "agent" }>;

/**
 * One agent's turn. The rail on the left carries the agent's own colour, so
 * a long run reads as a relay between named speakers rather than a wall of
 * text.
 */
function AgentTurn({ item, startOpen }: { item: AgentItem; startOpen: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(startOpen);
  const long = item.text.length > 500 || item.text.split("\n").length > 7;
  const collapsed = long && !open && !item.streaming;

  return (
    <article
      className="border-l-2 pl-3.5"
      style={{ borderColor: item.color || "var(--line)" }}
      aria-busy={item.streaming}
    >
      <header className="mb-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-small">
        <h3 className="font-semibold">{item.name}</h3>
        {item.model && <span className="font-mono text-mini text-ink-faint">{item.model}</span>}
        {item.streaming && (
          <span className="inline-flex items-center gap-1.5 text-run">
            <span aria-hidden className="breathe size-[0.4375rem] rounded-full bg-current" />
            {t("task.working")}
          </span>
        )}
        {item.toolCalls > 0 && <span className="text-ink-faint">{t("task.tools", { count: item.toolCalls })}</span>}
      </header>

      {item.text ? (
        <div className={collapsed ? "clamped" : undefined}>
          <Prose text={readableText(item.text)} />
        </div>
      ) : (
        !item.streaming && !item.error && <p className="text-ink-faint">{t("task.noOutput")}</p>
      )}

      {item.error && (
        <p role="alert" className="mt-2 max-w-[78ch] rounded-lg bg-fail-wash px-3 py-2 text-fail [overflow-wrap:anywhere]">
          {item.error}
        </p>
      )}

      {long && !item.streaming && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 cursor-pointer text-small font-medium text-accent hover:underline"
        >
          {open ? t("task.showLess") : t("task.showAll")}
        </button>
      )}
    </article>
  );
}

type QuestionItem = Extract<TimelineItem, { kind: "question" }>;

function Question({
  item,
  asker,
  open,
}: {
  item: QuestionItem;
  /** The asking agent's display name, when it has spoken before. */
  asker?: string;
  /** The task is waiting on this question right now. */
  open: boolean;
}) {
  const { t } = useTranslation();
  const answered = item.answer !== undefined;
  return (
    <section
      className={`max-w-[78ch] rounded-lg border px-3.5 py-3 ${
        answered ? "border-line bg-surface" : "border-wait-line bg-wait-wash"
      }`}
    >
      <h3 className={`mb-1 text-small font-semibold ${answered ? "text-ink-soft" : "text-wait"}`}>
        {t("question.asks", { agent: asker || item.agent || t("question.someone") })}
      </h3>
      <Prose text={item.question} />
      {answered ? (
        <p className="mt-2.5 border-t border-line pt-2.5 text-read">
          <span className="text-small text-ink-soft">{t("question.yourAnswer")}: </span>
          {item.answer}
        </p>
      ) : (
        open && <p className="mt-2 text-small text-ink-soft">{t("question.answerBelow")}</p>
      )}
    </section>
  );
}

type ReviewItem = Extract<TimelineItem, { kind: "review" }>;

/** A marker where the task's changes were put up for review, or dealt with. */
function ReviewNote({ item }: { item: ReviewItem }) {
  const { t } = useTranslation();
  if (item.review === "pending") {
    return (
      <p className="max-w-[78ch] rounded-lg bg-accent-wash px-3.5 py-2.5">
        <span className="font-semibold">{t("review.note.pending", { count: item.files })}</span>{" "}
        {t("review.note.pendingHint")}
      </p>
    );
  }
  return (
    <p className={`font-medium ${item.review === "merged" ? "text-done" : "text-ink-soft"}`}>
      {t(`review.done.${item.review}`, { branch: item.branch, base: item.baseBranch })}
    </p>
  );
}

type FilesItem = Extract<TimelineItem, { kind: "files" }>;

function Files({ item }: { item: FilesItem }) {
  const { t } = useTranslation();
  return (
    <section className="max-w-[78ch] rounded-lg border border-line bg-surface px-3.5 py-3">
      <h3 className="text-small font-semibold">
        {t("files.heading")}
        {item.baseDir && (
          <span className="ml-2 font-normal text-ink-soft">{t("files.in", { dir: item.baseDir })}</span>
        )}
      </h3>
      <ul className="mt-1">
        {item.files.map((file) => (
          <li key={file.path} className="py-1">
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
    </section>
  );
}

export function Timeline({
  items,
  waiting = false,
}: {
  items: TimelineItem[];
  /** The task is waiting for an answer to its last question. */
  waiting?: boolean;
}) {
  const { t } = useTranslation();
  const lastAgent = items.findLast((i) => i.kind === "agent")?.id;
  const openQuestion = items.findLast((i) => i.kind === "question" && i.answer === undefined)?.id;
  // Once the changes are dealt with, the note that they were waiting is out of date.
  const lastReview = items.findLast((i) => i.kind === "review")?.id;
  const names = new Map<string, string>();
  for (const item of items) if (item.kind === "agent") names.set(item.agent, item.name);

  return (
    <ol className="flex flex-col gap-4 text-read">
      {items
        .filter((item) => !(item.kind === "review" && item.review === "pending" && item.id !== lastReview))
        .map((item) => (
        <li key={item.id}>
          {item.kind === "user" && (
            <p className="max-w-[78ch] whitespace-pre-wrap rounded-lg border border-line bg-surface px-3.5 py-2.5 leading-normal">
              {item.text}
            </p>
          )}
          {item.kind === "agent" && <AgentTurn item={item} startOpen={item.streaming || item.id === lastAgent} />}
          {item.kind === "status" && (
            <p className={`pl-4 text-small ${item.phase === "retry" ? "text-warn" : "text-ink-faint"}`}>
              {item.text}
            </p>
          )}
          {item.kind === "question" && (
            <Question
              item={item}
              asker={names.get(item.agent)}
              open={waiting && item.id === openQuestion}
            />
          )}
          {item.kind === "review" && <ReviewNote item={item} />}
          {item.kind === "files" && <Files item={item} />}
          {item.kind === "error" && (
            <p role="alert" className="max-w-[78ch] rounded-lg bg-fail-wash px-3.5 py-2.5 text-fail [overflow-wrap:anywhere]">
              {item.text}
            </p>
          )}
          {item.kind === "end" && (
            <p
              className={`border-t border-line pt-3 text-small font-medium ${
                item.status === "completed" ? "text-done" : item.status === "failed" ? "text-fail" : "text-ink-soft"
              }`}
            >
              {t(`end.${item.status}`)}
              {item.error && (
                <span className="mt-1 block max-w-[78ch] font-normal [overflow-wrap:anywhere]">{item.error}</span>
              )}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { TimelineItem } from "../state/timeline";
import { Button, errorMessage, fieldClass } from "./ui";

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
      className="border-l-[3px] pl-4"
      style={{ borderColor: item.color || "var(--line)" }}
      aria-busy={item.streaming}
    >
      <header className="mb-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h3 className="font-bold">{item.name}</h3>
        {item.model && <span className="text-sm text-ink-soft">{item.model}</span>}
        {item.streaming && (
          <span className="inline-flex items-center gap-1.5 text-sm text-run">
            <span aria-hidden className="breathe size-2 rounded-full bg-current" />
            {t("task.working")}
          </span>
        )}
        {item.toolCalls > 0 && (
          <span className="text-sm text-ink-soft">{t("task.tools", { count: item.toolCalls })}</span>
        )}
      </header>

      {item.text ? (
        <div className={collapsed ? "clamped" : undefined}>
          <Prose text={readableText(item.text)} />
        </div>
      ) : (
        !item.streaming && !item.error && <p className="text-ink-soft">{t("task.noOutput")}</p>
      )}

      {item.error && (
        <p role="alert" className="mt-2 max-w-[72ch] rounded-md bg-fail-wash px-3 py-2 text-fail [overflow-wrap:anywhere]">
          {item.error}
        </p>
      )}

      {long && !item.streaming && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 cursor-pointer font-bold text-accent underline"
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
  onReply,
}: {
  item: QuestionItem;
  /** The asking agent's display name, when it has spoken before. */
  asker?: string;
  onReply?: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const answered = item.answer !== undefined;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onReply || !text.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onReply(text.trim());
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <section
      className={`rounded-md border-l-[3px] border-wait px-4 py-3 ${answered ? "bg-surface" : "bg-wait-wash"}`}
    >
      <h3 className="mb-1 font-bold text-wait">
        {t("question.asks", { agent: asker || item.agent || t("question.someone") })}
      </h3>
      <Prose text={item.question} />

      {answered ? (
        <p className="mt-3">
          <span className="font-bold">{t("question.yourAnswer")}: </span>
          {item.answer}
        </p>
      ) : (
        onReply && (
          <form onSubmit={submit} className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-label={t("question.placeholder")}
              placeholder={t("question.placeholder")}
              className={fieldClass}
            />
            <Button type="submit" variant="primary" disabled={busy || !text.trim()} className="shrink-0">
              {busy ? t("question.sending") : t("question.send")}
            </Button>
          </form>
        )
      )}
      {error && (
        <p role="alert" className="mt-2 text-fail">
          {error}
        </p>
      )}
    </section>
  );
}

type FilesItem = Extract<TimelineItem, { kind: "files" }>;

function Files({ item }: { item: FilesItem }) {
  const { t } = useTranslation();
  return (
    <section className="rounded-md border border-line bg-surface px-4 py-3">
      <h3 className="font-bold">
        {t("files.heading")}
        {item.baseDir && (
          <span className="ml-2 font-normal text-ink-soft">{t("files.in", { dir: item.baseDir })}</span>
        )}
      </h3>
      <ul className="mt-1">
        {item.files.map((file) => (
          <li key={file.path} className="py-1">
            <span className="font-mono text-sm [overflow-wrap:anywhere]">{file.path}</span>
            <span className={`ml-2 text-sm ${file.isNew ? "text-done" : "text-ink-soft"}`}>
              {file.isNew ? t("files.new") : t("files.changed")}
            </span>
            {file.diff && (
              <details className="mt-1">
                <summary className="cursor-pointer text-sm text-accent underline">{t("files.diff")}</summary>
                <pre className="mt-1 overflow-x-auto rounded-md border border-line bg-code p-3 font-mono text-sm leading-snug">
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
  onReply,
}: {
  items: TimelineItem[];
  /** Given while the task is waiting; answers the open question. */
  onReply?: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const lastAgent = items.findLast((i) => i.kind === "agent")?.id;
  const openQuestion = items.findLast((i) => i.kind === "question" && i.answer === undefined)?.id;
  const names = new Map<string, string>();
  for (const item of items) if (item.kind === "agent") names.set(item.agent, item.name);

  return (
    <ol className="flex flex-col gap-5">
      {items.map((item) => (
        <li key={item.id}>
          {item.kind === "user" && (
            <p className="max-w-[72ch] whitespace-pre-wrap rounded-md bg-raised px-4 py-3 text-lg leading-snug shadow-[inset_0_0_0_1px_var(--line)]">
              {item.text}
            </p>
          )}
          {item.kind === "agent" && <AgentTurn item={item} startOpen={item.streaming || item.id === lastAgent} />}
          {item.kind === "status" && (
            <p className={`pl-[19px] text-sm ${item.phase === "retry" ? "text-run" : "text-ink-soft"}`}>
              {item.text}
            </p>
          )}
          {item.kind === "question" && (
            <Question
              item={item}
              asker={names.get(item.agent)}
              onReply={item.id === openQuestion ? onReply : undefined}
            />
          )}
          {item.kind === "files" && <Files item={item} />}
          {item.kind === "error" && (
            <p role="alert" className="max-w-[72ch] rounded-md bg-fail-wash px-4 py-3 text-fail [overflow-wrap:anywhere]">
              {item.text}
            </p>
          )}
          {item.kind === "end" && (
            <p
              className={`border-t border-line pt-4 font-bold ${
                item.status === "completed" ? "text-done" : item.status === "failed" ? "text-fail" : "text-ink-soft"
              }`}
            >
              {t(`end.${item.status}`)}
              {item.error && (
                <span className="mt-1 block max-w-[72ch] font-normal [overflow-wrap:anywhere]">{item.error}</span>
              )}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

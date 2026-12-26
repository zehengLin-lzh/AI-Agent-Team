import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api/client";
import { explainFailure } from "../state/failures";
import { planKey, useStore } from "../state/store";
import { projectLabel } from "../state/tasks";
import { agentName, shortCount } from "../state/timeline";
import type { Discussion, DiscussionMessage, DiscussionPlan } from "../types";
import { Problem } from "./pageParts";
import { RuleText } from "./RulesPage";
import { readableText } from "../state/sections";
import { Prose } from "./Timeline";
import { Button, chipClass, composingKey, selectClass } from "./ui";

/** The column the conversation is set in, as on a task's page. */
const COLUMN = "mx-auto w-full max-w-[46rem] px-5";
/** The room left above a long reply when it is shown from its first line, in pixels. */
const REPLY_MARGIN = 16;

function Message({ message, free }: { message: DiscussionMessage; free: boolean }) {
  const { t, i18n } = useTranslation();
  if (message.role === "user") {
    return (
      <li data-role="user" className="ml-auto max-w-[85%] whitespace-pre-wrap break-words rounded-lg bg-accent-wash px-3 py-2">
        <span className="sr-only">{t("discussion.you")}: </span>
        {message.content}
      </li>
    );
  }
  return (
    <li data-role="assistant" data-kind={message.kind}>
      <p className="mb-1 flex flex-wrap items-center gap-2 text-small">
        <span className="font-semibold">{message.kind === "team" ? t("discussion.team") : message.agent}</span>
        {!free && message.read.length > 0 && (
          // What the answer rests on: the files the agent was shown. A chat that belongs to no project reads none.
          <span className={`${chipClass} h-5 max-w-full`} title={message.read.join("\n")}>
            <span className="truncate">
              {t("discussion.read")} <span className="font-mono">{message.read.join(t("discussion.readJoin"))}</span>
            </span>
          </span>
        )}
        {message.usage && (
          <span
            data-usage
            className="ml-auto shrink-0 font-mono text-ink-faint"
            title={t("discussion.usage", {
              prompt: message.usage.prompt.toLocaleString("en"), completion: message.usage.completion.toLocaleString("en"),
            })}
          >
            {t("discussion.tokens", { amount: shortCount(message.usage.prompt + message.usage.completion) })}
          </span>
        )}
      </p>
      {message.kind === "team" ? (
        // The team's reply is its planner's own text: read as on a task's page.
        <Prose text={readableText(message.content, i18n.language)} />
      ) : (
        <Prose plain text={message.content} />
      )}
    </li>
  );
}

/** The plan the discussion has arrived at, and the two things that can be done with it. */
function PlanPanel({ discussion, plan }: { discussion: Discussion; plan: DiscussionPlan }) {
  const { t } = useTranslation();
  const implementPlan = useStore((s) => s.implementPlan);
  const savePlan = useStore((s) => s.savePlan);
  const select = useStore((s) => s.select);
  const projects = useStore((s) => s.projects);
  const setImportOpen = useStore((s) => s.setImportOpen);
  // A chat that belongs to no project is carried out in one the user picks.
  const free = discussion.project_id === null;
  // None is picked for them: built in the wrong one, a plan would write into a project it has nothing to do with.
  const chosen = useStore((s) => s.planProjects[discussion.id]);
  const setPlanProject = useStore((s) => s.setPlanProject);
  const target = projects.some((p) => p.id === chosen) ? chosen : undefined;
  const [busy, setBusy] = useState<"implement" | "save" | null>(null);
  const [error, setError] = useState<unknown>(null);
  // The plan as it was last kept in Artifacts. Carrying a plan out keeps it
  // too, so a plan found already carried out counts as kept as it stands.
  const kept = useStore((s) => s.savedPlans[discussion.id]);
  const [carried] = useState(() => (discussion.task_id ? planKey(plan) : null));
  const saved = (kept ?? carried) === planKey(plan);
  // Where the task would run: a git repository gets a branch of its own, a plain folder is written to directly.
  const where = projects.find((p) => p.id === (free ? target : discussion.project_id));
  const plain = where ? !where.is_repo : false;

  const run = async (kind: "implement" | "save", act: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await act();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-4">
      <header>
        <h2 className="font-semibold">{t("discussion.plan.title")}</h2>
        <p className="text-small text-ink-soft">{t("discussion.plan.hint")}</p>
      </header>
      {plan.title && <p className="font-medium [overflow-wrap:anywhere]">{plan.title}</p>}
      {plan.steps.length > 0 && (
        <ol className="list-decimal pl-5 marker:text-ink-faint">
          {plan.steps.map((step, i) => (
            <li key={i} className="my-0.5 [overflow-wrap:anywhere]"><RuleText text={step} /></li>
          ))}
        </ol>
      )}
      {plan.steps.length === 0 && plan.markdown && <Prose plain text={plan.markdown} />}
      {plan.files.length > 0 && (
        <section>
          <h3 className="mb-1 text-small font-semibold text-ink-soft">{t("discussion.plan.files")}</h3>
          <ul className="font-mono text-small">
            {plan.files.map((file) => (
              <li key={file} className="break-all">{file}</li>
            ))}
          </ul>
        </section>
      )}
      {discussion.conventions.length > 0 && (
        <section className="rounded-md border border-line bg-surface px-3 py-2">
          <h3 className="text-small font-semibold">{t("discussion.plan.conventions", { count: discussion.conventions.length })}</h3>
          <ul className="mt-1 list-disc pl-5">
            {discussion.conventions.map((line, i) => (
              <li key={i} className="[overflow-wrap:anywhere]"><RuleText text={line} /></li>
            ))}
          </ul>
          <p className="mt-1 text-small text-ink-soft">{t("discussion.plan.conventionsHint")}</p>
        </section>
      )}
      {error != null && <Problem error={error} />}
      {free && !discussion.task_id && (
        <div data-need-project={target ? undefined : true} className="flex flex-col items-start gap-2">
          {projects.length > 0 ? (
            <label className="flex w-full flex-col gap-1">
              <span className="text-small font-medium">{t("chat.plan.where")}</span>
              <select
                value={target ?? ""}
                onChange={(e) => setPlanProject(discussion.id, e.target.value)}
                className={`${selectClass} h-8 py-0`}
              >
                {!target && <option value="" disabled>{t("chat.plan.pick")}</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{projectLabel(p, projects)}</option>
                ))}
              </select>
            </label>
          ) : (
            <p className="text-ink-soft">{t("chat.plan.needProject")}</p>
          )}
          <Button onClick={() => setImportOpen(true, discussion.id)}>{t("chat.plan.newProject")}</Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {discussion.task_id ? (
          // Carried out once: the way on is to the task, not to a second one.
          <Button variant="primary" onClick={() => select(discussion.task_id)}>{t("discussion.plan.openTask")}</Button>
        ) : free && projects.length === 0 ? null : (
          <Button
            variant="primary"
            disabled={busy !== null || discussion.pending || (free && !target)}
            onClick={() =>
              void run("implement", () => (free ? implementPlan(discussion.id, target) : implementPlan(discussion.id)))
            }
          >
            {t(busy === "implement" ? "discussion.plan.implementing" : "discussion.plan.implement")}
          </Button>
        )}
        {/*
          A chat that belongs to no project has no Artifacts to keep its plan in.
          A plan already kept is not offered again until the talk changes it.
        */}
        {discussion.project_id !== null && !saved && (
          <Button disabled={busy !== null} onClick={() => void run("save", () => savePlan(discussion.id))}>
            {t("discussion.plan.save")}
          </Button>
        )}
      </div>
      {discussion.project_id !== null && saved && (
        <p role="status" data-saved className="text-small text-done">{t("discussion.plan.saved")}</p>
      )}
      {!discussion.task_id && (!free || target) && (
        <p className="text-small text-ink-soft">
          {t(`${free ? "chat" : "discussion"}.plan.${plain ? "implementHintPlain" : "implementHint"}`)}
        </p>
      )}
    </div>
  );
}

/**
 * A discussion: talk about a project without writing code. One agent
 * answers; the whole team can be asked in when that is worth the wait.
 * With no `id` it is one not started yet, which begins with its first message.
 *
 * A chat is the same page for a conversation that belongs to no project:
 * nothing is read, and a plan is carried out in a project chosen then.
 * `free` starts one; an existing one says so itself.
 */
export function DiscussionPage({ id, project: wanted, free: startFree = false }: { id?: string; project?: string | null; free?: boolean }) {
  const { t, i18n } = useTranslation();
  const thread = useStore((s) => (id ? s.threads[id] : undefined));
  const summary = useStore((s) => (id ? s.discussions.find((d) => d.id === id) : undefined));
  const projects = useStore((s) => s.projects);
  const loadDiscussion = useStore((s) => s.loadDiscussion);
  const startDiscussion = useStore((s) => s.startDiscussion);
  const startChat = useStore((s) => s.startChat);
  const sendMessage = useStore((s) => s.sendMessage);
  const setImportOpen = useStore((s) => s.setImportOpen);
  // What is typed and not yet sent is kept by the store, so it is still there after a look at another tab.
  const draftKey = id ?? (startFree ? "new:chat" : `new:${wanted ?? ""}`);
  const draft = useStore((s) => s.drafts[draftKey] ?? "");
  const keepDraft = useStore((s) => s.setDraft);
  const setDraft = (text: string) => keepDraft(draftKey, text);
  const reconnects = useStore((s) => s.reconnects);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [chosen, setChosen] = useState(wanted ?? "");
  const scroller = useRef<HTMLDivElement>(null);

  const known = thread ?? summary;
  const free = known ? known.project_id === null : !id && startFree;
  const projectId = free
    ? undefined
    : (known?.project_id ?? (projects.some((p) => p.id === chosen) ? chosen : projects[0]?.id));
  const project = projects.find((p) => p.id === projectId);
  const pending = Boolean(thread?.pending);
  const count = thread?.messages.length ?? 0;

  // The address, or a link from a task, can name a discussion that has since been deleted.
  const gone = loadError instanceof ApiError && loadError.status === 404;
  const load = () => {
    if (!id) return;
    setLoadError(null);
    loadDiscussion(id).catch(setLoadError);
  };
  // The store reads a discussion when it is opened; a page shown some other way reads it itself.
  useEffect(() => {
    if (id && !thread) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  // What could not be read while the backend was away is read again when it is back.
  useEffect(() => {
    if (loadError != null && !gone) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reconnects]);

  // A new message, or the wait for one, is shown: the page follows the conversation down.
  // A reply taller than the page is shown from its first line, not from its last.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const reply = pending ? null : el.querySelector("ol > li:last-child[data-role=assistant]");
    if (!reply) return;
    const above = el.getBoundingClientRect().top + REPLY_MARGIN - reply.getBoundingClientRect().top;
    if (above > 0) el.scrollTop -= above;
  }, [count, pending]);

  const send = async (content: string, team = false) => {
    if (sending || pending || (!content && !team)) return;
    setSending(true);
    setError(null);
    try {
      if (id) await sendMessage(id, content, team);
      else if (free) await startChat(content);
      else if (projectId) await startDiscussion(projectId, content);
      setDraft("");
    } catch (failure) {
      setError(failure);
    } finally {
      setSending(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(draft.trim());
  };
  const lastSaid = thread?.messages.findLast((m) => m.role === "user")?.content;
  // A message that never got its reply is asked about again as it stands;
  // sending nothing new is how the backend is told that.
  const unanswered = thread?.messages.at(-1)?.role === "user";
  const retry = async () => {
    if (!id || sending || pending) return;
    if (!unanswered) return void send(lastSaid ?? "");
    setSending(true);
    setError(null);
    try {
      await sendMessage(id, "");
    } catch (failure) {
      setError(failure);
    } finally {
      setSending(false);
    }
  };

  if (gone && !thread) {
    // Nothing to say it to, and no project to name: only that it is not there.
    return (
      <div data-gone className={`${COLUMN} py-8`}>
        <h1 className="text-title font-semibold">{t("discussion.gone")}</h1>
        <p className="mt-2 text-ink-soft">{t("discussion.goneHint")}</p>
      </div>
    );
  }

  // Only a project's discussion needs a project to be there; a chat does not.
  if (!id && !free && projects.length === 0) {
    return (
      <div className={`${COLUMN} py-8`}>
        <h1 className="text-title font-semibold">{t("nav.newDiscussion")}</h1>
        <p className="mt-2 text-ink-soft">{t("discussion.needProject")}</p>
        <Button variant="primary" className="mt-3" onClick={() => setImportOpen(true)}>{t("nav.importProject")}</Button>
      </div>
    );
  }

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b border-line">
        <div className="flex min-h-8 flex-wrap items-center gap-x-3 px-5 py-1 text-small">
          <span className="shrink-0 font-medium">{t(free ? "chat.kind" : "discussion.kind")}</span>
          <span className="min-w-0 flex-1 basis-40 truncate text-ink-soft">
            {free ? t("chat.hint") : t("discussion.hint", { project: project?.name ?? "" })}
          </span>
        </div>
      </header>

      {/* The plan sits beside the conversation when there is room, and between it and the composer when not. */}
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)_auto_auto] @4xl:grid-cols-[minmax(0,1fr)_22rem] @4xl:grid-rows-[minmax(0,1fr)_auto]">
        <div ref={scroller} data-scroll className="min-h-0 overflow-y-auto @4xl:col-start-1 @4xl:row-start-1">
          <div className={`${COLUMN} selectable py-5`}>
            {!id && (
              <div className="mb-4">
                <h1 className="text-title font-semibold">{t(free ? "chat.new" : "discussion.newTitle")}</h1>
                <p className="mt-1 text-ink-soft">{t(free ? "chat.newHint" : "discussion.newHint")}</p>
                {/* Asked only when the discussion was not started from inside a project; a chat has none to ask about. */}
                {!free && !projects.some((p) => p.id === wanted) ? (
                  <label className="mt-3 flex max-w-xs flex-col gap-1">
                    <span className="text-small font-medium">{t("discussion.project")}</span>
                    <select value={projectId ?? ""} onChange={(e) => setChosen(e.target.value)} className={`${selectClass} h-8 py-0`}>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>{projectLabel(p, projects)}</option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
            )}
            {id && !thread && loadError == null && <p role="status" className="text-ink-soft">{t("model.loading")}</p>}
            {loadError != null && <Problem error={loadError} onRetry={load} />}
            {thread && (
              <ol aria-label={thread.title} className="flex flex-col gap-4">
                {thread.messages.map((message) => (
                  <Message key={message.id} message={message} free={free} />
                ))}
              </ol>
            )}
            {pending && (
              <p role="status" className="mt-4 flex items-center gap-2 text-ink-soft">
                <span aria-hidden className="breathe inline-block size-2 shrink-0 rounded-full bg-run" />
                {/* In a round of the whole team the note is the name of the agent now at work. */}
                {!thread?.pending_note
                  ? t("discussion.replying")
                  : /\s/.test(thread.pending_note)
                    ? thread.pending_note
                    : t("discussion.agentThinking", { name: agentName(thread.pending_note) })}
              </p>
            )}
            {thread?.error && !pending && (
              <div className="mt-4">
                <Problem
                  error={t("discussion.failed", { reason: explainFailure(thread.error, t, i18n.language).text })}
                  onRetry={lastSaid ? () => void retry() : undefined}
                />
              </div>
            )}
          </div>
        </div>

        {thread?.plan && (
          <aside
            aria-label={t("discussion.plan.title")}
            className="max-h-[40vh] overflow-y-auto border-t border-line bg-canvas @4xl:col-start-2 @4xl:row-span-2 @4xl:row-start-1 @4xl:max-h-none @4xl:border-l @4xl:border-t-0"
          >
            <PlanPanel discussion={thread} plan={thread.plan} />
          </aside>
        )}

        <form onSubmit={submit} className="border-t border-line @4xl:col-start-1 @4xl:row-start-2">
          <div className={`${COLUMN} py-3`}>
            {error != null && <div className="mb-2"><Problem error={error} /></div>}
            <div className="rounded-lg border border-line-strong bg-raised focus-within:border-accent">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  // Enter sends, Shift+Enter breaks the line; Enter that picks a candidate while typing Chinese does neither.
                  if (e.key === "Enter" && !e.shiftKey && !composingKey(e)) {
                    e.preventDefault();
                    void send(draft.trim());
                  }
                }}
                rows={2}
                aria-label={t("discussion.say")}
                placeholder={t(id ? "discussion.placeholder" : free ? "chat.firstPlaceholder" : "discussion.firstPlaceholder")}
                className="block w-full resize-none bg-transparent px-3 py-2 placeholder:text-ink-faint focus-visible:outline-none"
              />
              <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
                <span className="min-w-0 flex-1 basis-32 truncate pl-1 text-small text-ink-faint">{t(free ? "chat.safe" : "discussion.safe")}</span>
                {id && (
                  <Button
                    disabled={sending || pending}
                    title={t("discussion.askTeamHint")}
                    onClick={() => void send(draft.trim(), true)}
                  >
                    {t("discussion.askTeam")}
                  </Button>
                )}
                <Button type="submit" variant="primary" disabled={sending || pending || !draft.trim() || (!id && !free && !projectId)}>
                  {t("discussion.send")}
                </Button>
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

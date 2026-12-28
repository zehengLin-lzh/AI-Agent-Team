import { Pencil } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { MeetingItemPatch } from "../api/client";
import { useOnboarding } from "../state/onboarding";
import { useStore } from "../state/store";
import type { Meeting, MeetingItem, MeetingKind, Project } from "../types";
import { COLUMN, PageHead, Problem, relativeTime, useLoaded } from "./pageParts";
import { Button, FailureReason, IconButton, chipClass, fieldClass } from "./ui";

const KINDS: readonly MeetingKind[] = ["decision", "action", "question"];
/** How often notes that are being read are asked after. */
const POLL_MS = 1500;

/** Where the notes are pasted. What is typed stays when the page is left, as a message's draft does. */
function NotesForm({ project, onAdded, onCancel }: { project: Project; onAdded: (meeting: Meeting) => void; onCancel?: () => void }) {
  const { t } = useTranslation();
  const api = useStore((s) => s.api);
  const key = `meeting:${project.id}`;
  const notes = useStore((s) => s.drafts[key] ?? "");
  const setDraft = useStore((s) => s.setDraft);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!notes.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const meeting = await api!.addMeeting(project.id, notes, title);
      setDraft(key, "");
      onAdded(meeting);
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-lg border border-line-strong bg-surface p-3">
      <label className="flex flex-col gap-1">
        <span className="text-small font-medium">{t("meetings.form.notes")}</span>
        <textarea
          rows={10}
          value={notes}
          onChange={(e) => setDraft(key, e.target.value)}
          placeholder={t("meetings.form.placeholder")}
          className={`${fieldClass} resize-y`}
        />
        <span className="text-small text-ink-soft">{t("meetings.form.hint")}</span>
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-small font-medium">{t("meetings.form.title")}</span>
        <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} className={fieldClass} />
      </label>
      {error != null && <Problem error={error} />}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!notes.trim() || busy}>{t("meetings.form.read")}</Button>
        {onCancel && <Button onClick={onCancel} disabled={busy}>{t("rules.form.cancel")}</Button>}
      </div>
    </form>
  );
}

/** One thing picked out of the notes: what it says, what it rests on, and the user's answer to it. */
function Item({
  item,
  open,
  busy,
  onPatch,
  onStart,
}: {
  item: MeetingItem;
  /** The meeting can still be changed. */
  open: boolean;
  busy: boolean;
  onPatch: (patch: MeetingItemPatch) => Promise<boolean>;
  onStart: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState<string | null>(null);
  const decision = item.kind === "decision";
  const out = item.status === "rejected";
  const about = [item.who, item.due].filter(Boolean).join(" · ");

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (text?.trim() && (await onPatch({ text }))) setText(null);
  };

  return (
    <li data-item={item.id} data-status={item.status} className="border-t border-line px-3 py-2.5 first:border-t-0">
      {text !== null ? (
        <form onSubmit={save} className="flex flex-wrap gap-2">
          <input
            autoFocus
            aria-label={t("meetings.edit")}
            value={text}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            className={`${fieldClass} min-w-0 flex-1 basis-64`}
          />
          <Button type="submit" variant="primary" disabled={!text.trim() || busy}>{t("rules.save")}</Button>
          <Button onClick={() => setText(null)}>{t("rules.form.cancel")}</Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <p className={`min-w-0 flex-1 basis-64 [overflow-wrap:anywhere] ${out ? "text-ink-faint line-through" : ""}`}>{item.text}</p>
          {open ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {!out && <IconButton label={t("meetings.edit")} className="size-6" onClick={() => setText(item.text)}><Pencil size={13} aria-hidden /></IconButton>}
              {decision ? (
                <>
                  <Button aria-pressed={item.status === "accepted"} variant={item.status === "accepted" ? "primary" : "quiet"} disabled={busy} onClick={() => void onPatch({ status: "accepted" })}>
                    {t("meetings.yes")}
                  </Button>
                  <Button aria-pressed={out} variant={out ? "danger" : "quiet"} disabled={busy} onClick={() => void onPatch({ status: "rejected" })}>
                    {t("meetings.no")}
                  </Button>
                </>
              ) : (
                <Button disabled={busy} onClick={() => void onPatch({ status: out ? "accepted" : "rejected" })}>
                  {t(out ? "meetings.putBack" : "meetings.leaveOut")}
                </Button>
              )}
            </div>
          ) : item.kind === "action" ? (
            <Button onClick={onStart}>{t("meetings.startTask")}</Button>
          ) : item.rule_id ? (
            <span className={chipClass}>{t("meetings.isRule")}</span>
          ) : null}
        </div>
      )}
      {about && <p className="mt-0.5 text-small text-ink-soft">{about}</p>}
      {item.quoted ? (
        <blockquote className="mt-1 border-l-2 border-line-strong pl-2 text-small text-ink-soft [overflow-wrap:anywhere]">{item.quote}</blockquote>
      ) : (
        <p className="mt-1 text-small text-warn">{t("meetings.notQuoted")}</p>
      )}
      {open && decision && !out && (
        <label className="mt-1.5 flex w-fit cursor-pointer items-center gap-2 text-small">
          <input
            type="checkbox"
            checked={item.standing}
            disabled={busy}
            onChange={(e) => void onPatch({ standing: e.target.checked })}
            className="accent-[var(--accent-solid)]"
          />
          {t("meetings.standing")}
        </label>
      )}
    </li>
  );
}

/** One meeting: its notes being read, what was found in them to go through, or what was approved. */
function Review({ project, id, onChanged, onDeleted }: { project: Project; id: string; onChanged: () => void; onDeleted: () => void }) {
  const { t } = useTranslation();
  const api = useStore((s) => s.api);
  const openProject = useStore((s) => s.openProject);
  const newTask = useStore((s) => s.newTask);
  const setStarter = useOnboarding((s) => s.setStarter);
  const loaded = useLoaded(`${project.id}:${id}`, () => api!.meeting(project.id, id));
  const meeting = loaded.value;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const reading = meeting?.status === "reading";
  useEffect(() => {
    if (!reading) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = () => {
      timer = setTimeout(async () => {
        const fresh = await api!.meeting(project.id, id).catch(() => null);
        if (!live) return;
        if (!fresh || fresh.status === "reading") return ask();
        loaded.set(fresh);
        onChanged();
      }, POLL_MS);
    };
    ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // Followed for as long as it is being read; the callbacks are fresh closures each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, api, project.id, id]);

  /** Do one thing at a time, and show the meeting as the backend has it afterwards. */
  const act = async (work: () => Promise<Meeting>, listed = false): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      loaded.set(await work());
      if (listed) onChanged();
      return true;
    } catch (failure) {
      setError(failure);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    try {
      await api!.deleteMeeting(project.id, id);
      onDeleted();
    } catch (failure) {
      setError(failure);
      setAsking(false);
    }
  };

  if (loaded.error != null && !meeting) return <Problem error={loaded.error} onRetry={loaded.reload} />;
  if (!meeting) return <p role="status" className="text-ink-soft">{t("model.loading")}</p>;

  const open = meeting.status === "ready";
  const approved = meeting.status === "approved";
  const shown = approved ? meeting.items.filter((i) => i.status === "accepted") : meeting.items;
  const unanswered = meeting.items.filter((i) => i.status === "proposed").length;
  const kept = meeting.items.filter((i) => i.status === "accepted");
  const rules = kept.filter((i) => i.standing).length;

  return (
    <article aria-label={meeting.title || t("meetings.untitled")} className="min-w-0">
      <header className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-line pb-2">
        <h2 className="min-w-0 flex-1 basis-48 font-semibold [overflow-wrap:anywhere]">{meeting.title || t("meetings.untitled")}</h2>
        <div className="flex shrink-0 gap-2">
          {approved && <Button onClick={() => openProject(project.id, "artifacts")}>{t("meetings.openArtifacts")}</Button>}
          <Button onClick={() => setAsking(true)}>{t("meetings.delete")}</Button>
        </div>
      </header>

      {asking && (
        <div role="alertdialog" aria-label={t("meetings.delete")} className="mt-3 rounded-md border border-line-strong bg-surface px-3 py-2">
          <p>{t(approved ? "meetings.deleteApproved" : "meetings.deleteAsk")}</p>
          <div className="mt-2 flex gap-2">
            <Button variant="danger" onClick={() => void remove()}>{t("meetings.delete")}</Button>
            <Button onClick={() => setAsking(false)}>{t("rules.form.cancel")}</Button>
          </div>
        </div>
      )}

      {reading && (
        <p role="status" className="mt-3 flex items-center gap-2 text-ink-soft">
          <span aria-hidden className="breathe inline-block size-2 shrink-0 rounded-full bg-run" />
          {t("meetings.reading")}
        </p>
      )}
      {meeting.status === "failed" && (
        <div role="alert" className="mt-3 rounded-md border border-fail/40 bg-fail-wash px-3 py-2">
          <div className="text-fail"><FailureReason text={meeting.error ?? ""} /></div>
          <Button className="mt-2" disabled={busy} onClick={() => void act(() => api!.retryMeeting(project.id, id), true)}>{t("conn.retry")}</Button>
        </div>
      )}

      {meeting.summary && <p className="selectable mt-3 max-w-[78ch] [overflow-wrap:anywhere]">{meeting.summary}</p>}

      {KINDS.map((kind) => {
        const items = shown.filter((i) => i.kind === kind);
        return items.length > 0 && (
          <section key={kind} data-kind={kind} className="mt-4">
            <h3 className="mb-1.5 font-semibold">
              {t(`meetings.kind.${kind}`)} <span className="text-small font-normal text-ink-soft">{items.length}</span>
            </h3>
            <ul className="rounded-lg border border-line">
              {items.map((item) => (
                <Item
                  key={item.id}
                  item={item}
                  open={open}
                  busy={busy}
                  onPatch={(patch) => act(() => api!.patchMeetingItem(project.id, id, item.id, patch))}
                  onStart={() => {
                    // Written into the new-task form, for the user to add to and start.
                    setStarter(t("meetings.taskPrompt", { text: item.text, title: meeting.title, interpolation: { escapeValue: false } }));
                    newTask(project.id);
                  }}
                />
              ))}
            </ul>
          </section>
        );
      })}

      {open && meeting.items.length === 0 && (
        <div className="mt-4 text-ink-soft">
          <p>{t("meetings.nothing")}</p>
          <Button className="mt-2" disabled={busy} onClick={() => void act(() => api!.retryMeeting(project.id, id), true)}>{t("meetings.readAgain")}</Button>
        </div>
      )}
      {error != null && <div className="mt-3"><Problem error={error} /></div>}
      {open && meeting.items.length > 0 && (
        <footer className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="primary" disabled={busy || unanswered > 0 || kept.length === 0} onClick={() => void act(() => api!.approveMeeting(project.id, id), true)}>
            {t("meetings.approve")}
          </Button>
          <p data-outcome className="min-w-0 flex-1 basis-56 text-small text-ink-soft">
            {unanswered > 0
              ? t("meetings.unanswered", { count: unanswered })
              : kept.length === 0
                ? t("meetings.nothingKept")
                : rules > 0 ? t("meetings.willRule", { count: rules }) : t("meetings.willKeep")}
          </p>
        </footer>
      )}
      {approved && <p role="status" className="mt-4 text-small text-ink-soft">{t("meetings.approved")}</p>}

      <details className="mt-4 text-small">
        <summary className="w-fit cursor-pointer select-none text-ink-soft hover:text-ink">{t("meetings.notes")}</summary>
        <p className="selectable mt-1 max-h-96 overflow-y-auto whitespace-pre-wrap rounded-md border border-line bg-code p-3 [overflow-wrap:anywhere]">{meeting.notes}</p>
      </details>
    </article>
  );
}

/** A project's meetings: paste the notes, say yes or no to what was decided, and agents keep to it. */
export function MeetingsPage({ project }: { project: Project }) {
  const { t, i18n } = useTranslation();
  const api = useStore((s) => s.api);
  const refreshProject = useStore((s) => s.refreshProject);
  const loaded = useLoaded(project.id, () => api!.meetings(project.id));
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const all = loaded.value ?? [];
  const current = all.find((m) => m.id === picked) ?? all[0];
  const changed = () => {
    loaded.reload();
    void refreshProject(project.id);
  };
  const empty = loaded.value !== undefined && all.length === 0;

  return (
    <div className={`${COLUMN} @container pb-8`}>
      <PageHead title={t("meetings.title", { project: project.name })} hint={t("meetings.hint")}>
        {!adding && !empty && <Button onClick={() => setAdding(true)}>{t("meetings.add")}</Button>}
      </PageHead>

      {(adding || empty) && (
        <NotesForm
          project={project}
          onAdded={(meeting) => {
            setAdding(false);
            setPicked(meeting.id);
            loaded.set([meeting, ...all]);
            void refreshProject(project.id);
          }}
          onCancel={empty ? undefined : () => setAdding(false)}
        />
      )}
      {loaded.error != null && <div className="mt-3"><Problem error={loaded.error} onRetry={loaded.reload} /></div>}
      {loaded.value === undefined && loaded.error == null && <p role="status" className="mt-4 text-ink-soft">{t("model.loading")}</p>}

      {current && (
        <div className="mt-3 flex flex-col gap-4 @2xl:flex-row">
          <ul aria-label={t("meetings.list")} className="max-h-56 shrink-0 overflow-y-auto rounded-lg border border-line @2xl:max-h-none @2xl:w-56 @2xl:self-start">
            {all.map((m) => (
              <li key={m.id} className="border-t border-line first:border-t-0">
                <button
                  type="button"
                  aria-current={m.id === current.id ? "true" : undefined}
                  onClick={() => setPicked(m.id)}
                  className={`block w-full cursor-pointer px-3 py-2 text-left ${
                    m.id === current.id ? "bg-accent-wash shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-hover"
                  }`}
                >
                  <span className={`block truncate ${m.id === current.id ? "font-medium" : ""}`}>{m.title || t("meetings.untitled")}</span>
                  <span className="mt-0.5 flex justify-between gap-2 text-small text-ink-soft">
                    <span className={`truncate ${m.status === "ready" ? "text-wait" : m.status === "failed" ? "text-fail" : ""}`}>{t(`meetings.status.${m.status}`)}</span>
                    <span className="shrink-0 text-ink-faint">{relativeTime(m.created_at, i18n.language)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="min-w-0 flex-1">
            <Review
              key={current.id}
              project={project}
              id={current.id}
              onChanged={changed}
              onDeleted={() => {
                setPicked(null);
                loaded.set(all.filter((m) => m.id !== current.id));
                void refreshProject(project.id);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

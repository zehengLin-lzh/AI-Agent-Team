import {
  BookOpen, ChevronDown, ChevronRight, ClipboardList, Folder, FolderOpen, FolderPlus, MessageCircle, MessagesSquare, Package, Plus, ScrollText,
  SquarePen, Trash2,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api/client";
import { sectionKey, useStore, type ProjectSection } from "../state/store";
import { groupProjects, groupSignal, projectHint, projectName, taskLine, waitingInside, type ProjectGroup } from "../state/tasks";
import { pageProject } from "../state/views";
import { activeAgent } from "../state/timeline";
import type { ProjectPage } from "../state/views";
import type { DiscussionSummary, Project, Task } from "../types";
import { analysisRunning, isActive } from "../types";
import { relativeTime } from "./pageParts";
import { Button, errorMessage, IconButton, PanelHeader, StatusLabel } from "./ui";

/** Re-render on a slow clock so running times stay roughly current. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** Where a task stands, in a few words: the same line wherever tasks are listed. */
export function TaskStateLine({ task }: { task: Task }) {
  const { t } = useTranslation();
  // Selecting the name (not the timeline) keeps this from re-rendering on every token.
  const agent = useStore((s) => activeAgent(s.timelines[task.id]));
  const line = taskLine(task, agent);
  const dot = (extra = "") => (
    <span aria-hidden className={`inline-block size-[0.4375rem] shrink-0 rounded-full bg-current ${extra}`} />
  );
  switch (line.kind) {
    case "waiting":
      return (
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-wait">
          {dot()}
          <span className="truncate">{t(line.plan ? "status.waiting_plan" : "status.waiting_for_user")}</span>
        </span>
      );
    case "running":
      return (
        <span className="inline-flex min-w-0 items-center gap-1.5 text-run">
          {dot("breathe")}
          <span className="truncate">
            {line.agent ? t("list.agentRunning", { agent: line.agent }) : t("status.running")}
          </span>
        </span>
      );
    case "review":
      return (
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-accent">
          {dot()}
          <span className="truncate">{t("list.toReview", { count: line.files })}</span>
        </span>
      );
    case "reviewed":
      return (
        <span className={`truncate ${line.review === "merged" ? "text-done" : "text-ink-faint"}`}>
          {t(`review.state.${line.review}`)}
        </span>
      );
    default:
      return <StatusLabel status={task.status} />;
  }
}

function Row({ task, current, indent, onOpen }: { task: Task; current: boolean; indent: string; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const now = useNow(15_000);
  const waiting = task.status === "waiting_for_user";
  const minutes = Math.max(0, Math.floor((now - new Date(task.created_at).getTime()) / 60_000));
  const time = isActive(task.status)
    ? minutes < 1
      ? t("time.justNow")
      : minutes < 60
        ? t("time.minutes", { n: minutes })
        : t("time.hours", { h: Math.floor(minutes / 60), m: minutes % 60 })
    : relativeTime(task.created_at, i18n.language);

  return (
    <li>
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        title={task.branch ?? undefined}
        onClick={onOpen}
        className={`mb-px block w-full cursor-pointer rounded-md py-1.5 pr-2 text-left ${indent} ${
          current ? "bg-accent-wash shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-hover"
        }`}
      >
        <span className={`block truncate leading-snug ${current || waiting ? "font-medium" : ""}`}>{task.title}</span>
        <span className="mt-0.5 flex items-center justify-between gap-2 text-small">
          <TaskStateLine task={task} />
          <span className="shrink-0 text-ink-faint">{time}</span>
        </span>
      </button>
    </li>
  );
}

const SIGNAL_TONE = { waiting: "text-wait", review: "text-accent", running: "text-run" } as const;

/**
 * A project's heading in the list. Clicking it folds everything under it
 * away or brings it back; folded, it still shows a dot when a task inside
 * waits for an answer, has changes to review, or is running.
 */
function ProjectHeading({
  path,
  name,
  hint,
  tasks,
  open,
  current,
  onToggle,
  onMenu,
}: {
  path: string;
  name?: string;
  /** The folder the project is in, said when another project has the same name. */
  hint?: string;
  tasks: Task[];
  open: boolean;
  /** The new-task form is in view and this is the project it is for. */
  current: boolean;
  onToggle: () => void;
  /** A right click, or the keyboard's menu key: what can be done with the project. */
  onMenu?: (at: { x: number; y: number }) => void;
}) {
  const { t } = useTranslation();
  const label = name ?? (path ? projectName(path) : t("list.noFolder"));
  const signal = open ? null : groupSignal(tasks);
  const Chevron = open ? ChevronDown : ChevronRight;
  const Icon = open ? FolderOpen : Folder;
  return (
    <h3 className="px-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-current={current ? "true" : undefined}
        title={[path, t(open ? "list.collapse" : "list.expand")].filter(Boolean).join("\n")}
        onClick={onToggle}
        onContextMenu={onMenu && ((e) => {
          e.preventDefault();
          // The keyboard has no pointer: then the menu hangs off the name.
          const box = e.currentTarget.getBoundingClientRect();
          onMenu(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left + 24, y: box.bottom });
        })}
        className={`flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left ${
          current ? "bg-accent-wash" : "hover:bg-hover"
        }`}
      >
        <Icon size={15} aria-hidden className={`shrink-0 ${path ? "text-accent" : "text-ink-faint"}`} />
        <span className={`truncate font-semibold ${path ? "text-ink" : "text-ink-soft"}`}>{label}</span>
        {hint && <span data-hint className="min-w-0 shrink-[2] truncate text-small text-ink-faint">{hint}</span>}
        {signal && (
          <span className={`ml-auto inline-flex shrink-0 items-center ${SIGNAL_TONE[signal]}`} title={t(`list.inside.${signal}`)}>
            <span aria-hidden className={`inline-block size-[0.4375rem] rounded-full bg-current ${signal === "running" ? "breathe" : ""}`} />
            <span className="sr-only">{t(`list.inside.${signal}`)}</span>
          </span>
        )}
        <span className={`shrink-0 text-small text-ink-faint ${signal ? "" : "ml-auto"}`}>{tasks.length}</span>
        <Chevron size={13} aria-hidden className="shrink-0 text-ink-faint" />
      </button>
    </h3>
  );
}

/** The menu a right click on a project opens, at the pointer. */
function ProjectMenu({ name, at, onRemove, onClose }: {
  name: string;
  at: { x: number; y: number };
  onRemove: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const away = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) close.current();
    };
    const leave = () => close.current();
    document.addEventListener("mousedown", away);
    // The user's own scrolling, not any "scroll": a running task scrolls its page by itself.
    document.addEventListener("wheel", away);
    window.addEventListener("resize", leave);
    window.addEventListener("blur", leave);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("wheel", away);
      window.removeEventListener("resize", leave);
      window.removeEventListener("blur", leave);
      if (opener?.isConnected && document.activeElement === document.body) opener.focus();
    };
  }, []);
  // Outside the side panel, which would otherwise be what "fixed" is measured from.
  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={name}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== "Escape" && e.key !== "Tab") return;
        e.preventDefault();
        onClose();
      }}
      style={{ left: Math.max(4, Math.min(at.x, window.innerWidth - 216)), top: Math.max(4, Math.min(at.y, window.innerHeight - 44)) }}
      className="fixed z-40 w-52 rounded-lg border border-line-strong bg-raised p-1 shadow-pop"
    >
      <button
        type="button"
        role="menuitem"
        onClick={onRemove}
        className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-fail hover:bg-hover focus-visible:bg-hover"
      >
        <Trash2 size={14} aria-hidden className="shrink-0" />
        {t("project.remove")}
      </button>
    </div>,
    document.body,
  );
}

/** Asked once, under the project's name, before it is removed: what goes, and what stays. */
function RemoveProject({ group, project, onClose }: { group: ProjectGroup; project: Project; onClose: () => void }) {
  const { t } = useTranslation();
  const removeProject = useStore((s) => s.removeProject);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const box = useRef<HTMLDivElement>(null);
  // In braces: newer browsers answer with a promise, which React would take for the effect's clean-up.
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const running = group.tasks.some((task) => isActive(task.status));
  const unmerged = group.tasks.filter((task) => task.review === "pending").length;
  // Some changes could not be saved in the repository: only a second yes lets them go.
  const unsaved = error instanceof ApiError && error.code === "unsaved_changes" ? error.files : null;

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await removeProject(project.id, unsaved !== null);
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };

  return (
    <div
      ref={box}
      role="group"
      aria-label={t("project.removeAsk", { project: project.name })}
      data-confirm
      className="mx-1.5 my-1 rounded-md bg-hover px-2.5 py-2 text-small"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) onClose();
      }}
    >
      <p className="break-words font-medium">{t("project.removeAsk", { project: project.name })}</p>
      {running ? (
        <p className="mt-1 text-wait">{t("project.removeRunning")}</p>
      ) : (
        <>
          <p className="mt-1">{t("project.removeGone", { tasks: group.tasks.length, discussions: group.discussions.length })}</p>
          <p className="mt-1 [overflow-wrap:anywhere]">{t("project.removeStays", { path: project.root })}</p>
          {unmerged > 0 && !unsaved && <p className="mt-1">{t("project.removeUnmerged", { count: unmerged })}</p>}
        </>
      )}
      {error != null && (
        <div role="alert" className="mt-1.5 break-words text-fail">
          <p>{errorMessage(error)}</p>
          {unsaved && <ul className="ml-4 list-disc">{unsaved.map((title, i) => <li key={i}>{title}</li>)}</ul>}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {!running && (
          <Button variant="danger" disabled={busy} onClick={() => void remove()}>
            {t(busy ? "project.removing" : unsaved ? "project.removeAnyway" : "project.removeYes")}
          </Button>
        )}
        {/* Focus lands on the way out, so a second Enter does not remove. */}
        <Button autoFocus disabled={busy} onClick={onClose}>{t(running ? "project.removeOk" : "project.removeNo")}</Button>
      </div>
    </div>
  );
}

/**
 * What belongs to a project hangs off a line dropped from its folder icon,
 * one step in; what is in a list under it (a discussion, a task) is a step
 * further, level with the list's name. The icons are sized in pixels, the
 * gaps with the text.
 */
const UNDER_PROJECT = "ml-[calc(0.75rem+7px)] border-l border-line-strong pl-1 pr-1.5";
const IN_LIST = "pl-[calc(1rem+13px)]";

const rowClass = (current: boolean) =>
  `mb-px flex w-full cursor-pointer items-center gap-2 rounded-md pr-2 text-left ${
    current ? "bg-accent-wash shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-hover"
  }`;

/** One of a project's four fixed pages: its rules, its docs, its meetings, what its tasks produced. */
function PageEntry({
  page,
  icon,
  current,
  onOpen,
  children,
}: {
  page: ProjectPage;
  icon: ReactNode;
  current: boolean;
  onOpen: () => void;
  /** What stands at the right: a count, or what the page is waiting on. */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-page={page}
      aria-current={current ? "page" : undefined}
      onClick={onOpen}
      className={`${rowClass(current)} h-7 pl-2`}
    >
      <span className="shrink-0 text-ink-faint">{icon}</span>
      <span className={`min-w-0 flex-1 truncate ${current ? "font-medium" : ""}`}>{t(`project.${page}`)}</span>
      {children}
    </button>
  );
}

/** What stands beside "Docs": that nothing is written yet, how far the writing has got, or who wrote it. */
function DocsState({ project }: { project: Project }) {
  const { t } = useTranslation();
  const { analysis } = project;
  if (analysisRunning(analysis)) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-small text-run">
        <span aria-hidden className="breathe inline-block size-[0.4375rem] rounded-full bg-current" />
        {analysis.status === "running" && analysis.total > 0
          ? t("project.docsProgress", { step: analysis.step, total: analysis.total })
          : t("project.docsQueued")}
      </span>
    );
  }
  if (analysis.status === "failed" || analysis.status === "interrupted") {
    return <span className="shrink-0 text-small text-fail">{t("project.docsFailed")}</span>;
  }
  return (
    <span className="shrink-0 text-small text-ink-faint">
      {analysis.status === "none" ? t("project.docsNone") : project.stale ? t("project.docsStale") : "Carma Doc"}
    </span>
  );
}

/**
 * The heading of one of the two lists under a project. Each folds by itself,
 * so a project with many discussions does not push its tasks off the screen.
 */
function SectionHeading({
  label,
  count,
  open,
  controls,
  onToggle,
  addLabel,
  onAdd,
  children,
}: {
  label: string;
  count: number;
  open: boolean;
  controls: string;
  onToggle: () => void;
  /** What the plus beside the name does, for a tooltip and a screen reader. */
  addLabel: string;
  onAdd: () => void;
  /** Said only while folded: what inside still needs the user. */
  children?: ReactNode;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="flex items-center gap-0.5 pt-1.5">
      <h4 className="min-w-0 flex-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? controls : undefined}
          onClick={onToggle}
          className="flex h-6 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-small font-medium text-ink-soft hover:bg-hover hover:text-ink"
        >
          <Chevron size={13} aria-hidden className="shrink-0 text-ink-faint" />
          <span className="truncate">{label}</span>
          <span className="shrink-0 font-normal">{count}</span>
          {!open && children && <span className="ml-auto shrink-0">{children}</span>}
        </button>
      </h4>
      <IconButton label={addLabel} data-add onClick={onAdd} className="size-6 shrink-0">
        <Plus size={14} aria-hidden />
      </IconButton>
    </div>
  );
}

/**
 * A discussion in a list: a project's, or a chat that belongs to no project.
 * It can be deleted from here; that is asked about once, in the row's place.
 */
export function DiscussionRow({
  discussion,
  current,
  indent = "pl-2",
  onOpen,
}: {
  discussion: DiscussionSummary;
  current: boolean;
  indent?: string;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const deleteDiscussion = useStore((s) => s.deleteDiscussion);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const row = useRef<HTMLLIElement>(null);
  useNow(60_000);
  // The words differ, the row does not: a project has discussions, the chats panel has chats.
  const words = discussion.project_id === null ? "chat" : "discussion";

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteDiscussion(discussion.id);
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };
  const back = () => {
    setAsking(false);
    setError(null);
    // The question took the row's place; give the keyboard back to the row.
    requestAnimationFrame(() => row.current?.querySelector<HTMLElement>("button")?.focus());
  };

  if (asking) {
    return (
      <li
        ref={row}
        data-confirm
        className={`mb-px rounded-md bg-hover py-1.5 pr-2 ${indent}`}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) back();
        }}
      >
        <p className="break-words text-small">{t(`${words}.deleteAsk`, { title: discussion.title })}</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          <Button variant="danger" disabled={busy} onClick={() => void remove()}>
            {t(busy ? "discussion.deleting" : "discussion.delete")}
          </Button>
          {/* Focus lands on the way out, so a second Enter does not delete. */}
          <Button autoFocus disabled={busy} onClick={back}>{t("discussion.keep")}</Button>
        </div>
        {error != null && <p role="alert" className="mt-1 break-words text-small text-fail">{errorMessage(error)}</p>}
      </li>
    );
  }

  return (
    <li ref={row} className="group relative">
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        onClick={onOpen}
        className={`${rowClass(current)} ${indent} py-1`}
      >
        <span className={`min-w-0 flex-1 truncate leading-snug ${current ? "font-medium" : ""}`}>{discussion.title}</span>
        {discussion.pending ? (
          <span className="inline-flex shrink-0 items-center text-run" title={t("discussion.replying")}>
            <span aria-hidden className="breathe inline-block size-[0.4375rem] rounded-full bg-current" />
            <span className="sr-only">{t("discussion.replying")}</span>
          </span>
        ) : (
          <span className="shrink-0 text-small text-ink-faint">{relativeTime(discussion.updated_at, i18n.language)}</span>
        )}
      </button>
      {/*
        Out of sight until the row is pointed at or the keyboard reaches it; then it covers the time.
        A screen that cannot hover (touch) has no way to point, so there it is always shown.
      */}
      <IconButton
        label={t(`${words}.deleteLabel`, { title: discussion.title })}
        data-delete
        onClick={() => setAsking(true)}
        className="absolute right-1 top-1/2 size-6 -translate-y-1/2 bg-surface opacity-0 hover:text-fail focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
      >
        <Trash2 size={13} aria-hidden />
      </IconButton>
    </li>
  );
}

/** How many discussions a project shows before "show all". */
const DISCUSSIONS_SHOWN = 5;

/** Everything under a project's heading: its four pages, then its discussions, then its tasks. */
function ProjectBody({ group, project, go }: { group: ProjectGroup; project: Project; go: (act: () => void) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const selected = useStore((s) => s.selected);
  const page = useStore((s) => s.page);
  const show = useStore((s) => s.show);
  const select = useStore((s) => s.select);
  const collapsed = useStore((s) => s.collapsedSections);
  const toggleSection = useStore((s) => s.toggleSection);
  const newTask = useStore((s) => s.newTask);
  const [all, setAll] = useState(false);

  const isOpen = (section: ProjectSection) => !collapsed.includes(sectionKey(group.path, section));
  const onPage = (name: ProjectPage) => page?.kind === "project" && page.id === project.id && page.page === name;
  const openPage = (name: ProjectPage) => go(() => show({ kind: "project", id: project.id, page: name }));
  const { counts } = project;
  const discussions = all ? group.discussions : group.discussions.slice(0, DISCUSSIONS_SHOWN);
  const inside = waitingInside(group.tasks);

  return (
    <div className={UNDER_PROJECT}>
      <div data-pages>
        <PageEntry page="rules" icon={<ScrollText size={13} aria-hidden />} current={onPage("rules")} onOpen={() => openPage("rules")}>
          {counts.rules_proposed > 0 ? (
            <span className="shrink-0 rounded-full border border-wait-line bg-wait-wash px-1.5 text-mini font-medium text-wait">
              {t("project.toAccept", { count: counts.rules_proposed })}
            </span>
          ) : (
            <span className="shrink-0 text-small text-ink-faint">{counts.rules_active}</span>
          )}
        </PageEntry>
        <PageEntry page="docs" icon={<BookOpen size={13} aria-hidden />} current={onPage("docs")} onOpen={() => openPage("docs")}>
          <DocsState project={project} />
        </PageEntry>
        <PageEntry page="meetings" icon={<ClipboardList size={13} aria-hidden />} current={onPage("meetings")} onOpen={() => openPage("meetings")}>
          {(counts.meetings_ready ?? 0) > 0 ? (
            <span className="shrink-0 rounded-full border border-wait-line bg-wait-wash px-1.5 text-mini font-medium text-wait">
              {t("project.toApprove", { count: counts.meetings_ready })}
            </span>
          ) : (
            <span className="shrink-0 text-small text-ink-faint">{counts.meetings ?? 0}</span>
          )}
        </PageEntry>
        <PageEntry page="artifacts" icon={<Package size={13} aria-hidden />} current={onPage("artifacts")} onOpen={() => openPage("artifacts")}>
          <span className="shrink-0 text-small text-ink-faint">{counts.artifacts}</span>
        </PageEntry>
      </div>

      <div data-section="discussions">
        <SectionHeading
          label={t("project.discussions")}
          count={group.discussions.length}
          open={isOpen("discussions")}
          controls={`${id}-d`}
          onToggle={() => toggleSection(group.path, "discussions")}
          addLabel={t("project.addDiscussion", { project: project.name })}
          onAdd={() => go(() => show({ kind: "newDiscussion", project: project.id }))}
        />
        {isOpen("discussions") && (
          <div id={`${id}-d`}>
            <ul>
              {discussions.map((d) => (
                <DiscussionRow
                  key={d.id}
                  discussion={d}
                  indent={IN_LIST}
                  current={page?.kind === "discussion" && page.id === d.id}
                  onOpen={() => go(() => show({ kind: "discussion", id: d.id }))}
                />
              ))}
            </ul>
            {group.discussions.length > DISCUSSIONS_SHOWN && (
              <button
                type="button"
                aria-expanded={all}
                onClick={() => setAll(!all)}
                className={`h-6 w-full cursor-pointer rounded-md pr-2 text-left text-small text-accent hover:bg-hover ${IN_LIST}`}
              >
                {all ? t("project.showFewer") : t("project.showAll", { count: group.discussions.length })}
              </button>
            )}
          </div>
        )}
      </div>

      <div data-section="tasks">
        <SectionHeading
          label={t("project.tasks")}
          count={group.tasks.length}
          open={isOpen("tasks")}
          controls={`${id}-t`}
          onToggle={() => toggleSection(group.path, "tasks")}
          addLabel={t("project.addTask", { project: project.name })}
          onAdd={() => go(() => newTask(project.id))}
        >
          {inside.waiting > 0 ? (
            <span className="font-medium text-wait">{t("project.waitingInside", { count: inside.waiting })}</span>
          ) : inside.review > 0 ? (
            <span className="font-medium text-accent">{t("project.reviewInside", { count: inside.review })}</span>
          ) : null}
        </SectionHeading>
        {isOpen("tasks") && (
          <ul id={`${id}-t`}>
            {group.tasks.map((task) => (
              <Row key={task.id} task={task} current={task.id === selected} indent={IN_LIST} onOpen={() => go(() => select(task.id))} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** The plus at the top of the list: start a task, start a discussion, or bring a project in. */
function NewMenu({ onTask, onDiscussion, onImport }: { onTask: () => void; onDiscussion: () => void; onImport: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const items: [string, ReactNode, () => void][] = [
    ["nav.newTask", <SquarePen size={14} aria-hidden />, onTask],
    ["nav.newDiscussion", <MessagesSquare size={14} aria-hidden />, onDiscussion],
    ["nav.importProject", <FolderPlus size={14} aria-hidden />, onImport],
  ];
  const move = (by: number) => {
    const all = [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    all[(at + by + all.length) % all.length]?.focus();
  };

  return (
    <div ref={box} className="relative">
      <IconButton ref={button} label={t("nav.new")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Plus size={15} aria-hidden />
      </IconButton>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={t("nav.new")}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            else if (e.key === "ArrowDown") move(1);
            else if (e.key === "ArrowUp") move(-1);
            else return;
            e.preventDefault();
          }}
          className="absolute right-0 top-full z-30 mt-1 w-44 rounded-lg border border-line-strong bg-raised p-1 shadow-pop"
        >
          {items.map(([key, icon, act]) => (
            <button
              key={key}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                // The item is about to go: the keyboard is handed to the button that opened the menu,
                // which is also where a dialog opened from here gives it back.
                button.current?.focus();
                act();
              }}
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left hover:bg-hover focus-visible:bg-hover"
            >
              <span className="shrink-0 text-ink-faint">{icon}</span>
              {t(key)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Sidebar({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const tasks = useStore((s) => s.tasks);
  const projects = useStore((s) => s.projects);
  const discussions = useStore((s) => s.discussions);
  const selected = useStore((s) => s.selected);
  const show = useStore((s) => s.show);
  const select = useStore((s) => s.select);
  const newTask = useStore((s) => s.newTask);
  const setImportOpen = useStore((s) => s.setImportOpen);
  const collapsed = useStore((s) => s.collapsedProjects);
  const toggleProject = useStore((s) => s.toggleProject);
  const setLayout = useStore((s) => s.setLayout);
  // The project the window is on: a discussion started from the menu belongs to it.
  const here = useStore((s) => pageProject(s) ?? s.tasks.find((task) => task.id === s.selected)?.project_id ?? null);
  // While the new-task form is in view, the project it is for is marked in the list.
  const composeIn = useStore((s) => (s.page || s.selected ? null : s.composeFolder.trim()));
  const go = (act: () => void) => {
    act();
    onNavigate();
  };
  const groups = groupProjects(tasks, projects, discussions);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const menuFor = menu && projects.find((p) => p.id === menu.id);

  return (
    <nav aria-label={t("nav.tasks")} className="flex h-full flex-col bg-surface">
      <PanelHeader title={t("nav.tasks")}>
        {/* A narrow window has no rail: the way to the chats is here. */}
        <IconButton label={t("rail.chats")} onClick={() => setLayout({ panel: "chats" })} className="md:hidden">
          <MessageCircle size={15} aria-hidden />
        </IconButton>
        <NewMenu
          onTask={() => go(() => newTask())}
          onDiscussion={() => go(() => show({ kind: "newDiscussion", project: here }))}
          onImport={() => go(() => setImportOpen(true))}
        />
      </PanelHeader>
      {menu && menuFor && (
        <ProjectMenu
          key={`${menu.id}:${menu.x}:${menu.y}`}
          name={menuFor.name}
          at={menu}
          onClose={() => setMenu(null)}
          onRemove={() => {
            setMenu(null);
            setRemoving(menu.id);
          }}
        />
      )}
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto pb-2">
        {groups.length === 0 && <p className="px-3 py-3 text-ink-soft">{t("list.empty")}</p>}
        {groups.map((group) => {
          const open = !collapsed.includes(group.path);
          return (
            <section
              key={group.path}
              aria-label={group.project?.name ?? (group.path || t("list.noFolder"))}
              data-project={group.project?.id}
              className="border-line py-1.5 not-first:border-t"
            >
              <ProjectHeading
                path={group.path}
                name={group.project?.name}
                hint={group.project ? projectHint(group.project, projects) : undefined}
                tasks={group.tasks}
                open={open}
                current={composeIn !== null && group.path !== "" && group.path === composeIn}
                onToggle={() => toggleProject(group.path)}
                onMenu={group.project && ((at) => setMenu({ id: group.project!.id, ...at }))}
              />
              {group.project && removing === group.project.id && (
                <RemoveProject
                  group={group}
                  project={group.project}
                  onClose={() => {
                    setRemoving(null);
                    // The question goes away: the keyboard is given back to the project's name.
                    list.current?.querySelector<HTMLElement>(`[data-project="${removing}"] h3 button`)?.focus();
                  }}
                />
              )}
              {open &&
                (group.project ? (
                  <ProjectBody group={group} project={group.project} go={go} />
                ) : (
                  // Tasks with no folder, and every task on a backend from before projects: just the tasks.
                  <ul className={UNDER_PROJECT}>
                    {group.tasks.map((task) => (
                      <Row key={task.id} task={task} current={task.id === selected} indent="pl-2" onOpen={() => go(() => select(task.id))} />
                    ))}
                  </ul>
                ))}
            </section>
          );
        })}
      </div>
    </nav>
  );
}

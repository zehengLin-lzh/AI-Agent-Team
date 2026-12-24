import { ChevronDown, ChevronRight, Folder, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { groupSignal, groupTasks, projectName, taskLine } from "../state/tasks";
import { activeAgent } from "../state/timeline";
import type { Task } from "../types";
import { isActive } from "../types";
import { IconButton, PanelHeader, StatusLabel } from "./ui";

function relativeTime(iso: string, lang: string): string {
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86400], ["hour", 3600], ["minute", 60],
  ];
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(Math.min(seconds, 0), "second");
}

/** Re-render on a slow clock so running times stay roughly current. */
function useNow(everyMs: number): number {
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
          <span className="truncate">{t("status.waiting_for_user")}</span>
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

function Row({ task, current, onOpen }: { task: Task; current: boolean; onOpen: () => void }) {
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
        className={`mb-px block w-full cursor-pointer rounded-md px-2 py-1.5 text-left ${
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
 * A project's heading in the list. Clicking it folds the project's tasks
 * away or brings them back; folded, it still shows a dot when a task inside
 * waits for an answer, has changes to review, or is running.
 */
function ProjectHeading({ path, tasks, open, onToggle }: { path: string; tasks: Task[]; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const name = path ? projectName(path) : t("list.noFolder");
  const signal = open ? null : groupSignal(tasks);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <h3 className="px-1.5 pt-2">
      <button
        type="button"
        aria-expanded={open}
        title={[path, t(open ? "list.collapse" : "list.expand")].filter(Boolean).join("\n")}
        onClick={onToggle}
        className="group flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-small text-ink-faint hover:bg-hover hover:text-ink-soft"
      >
        <Chevron size={12} aria-hidden className="shrink-0" />
        <Folder size={12} aria-hidden className="shrink-0" />
        <span className="truncate font-medium">{name}</span>
        {signal && (
          <span className={`ml-auto inline-flex shrink-0 items-center ${SIGNAL_TONE[signal]}`} title={t(`list.inside.${signal}`)}>
            <span aria-hidden className={`inline-block size-[0.4375rem] rounded-full bg-current ${signal === "running" ? "breathe" : ""}`} />
            <span className="sr-only">{t(`list.inside.${signal}`)}</span>
          </span>
        )}
        <span className={`shrink-0 ${signal ? "" : "ml-auto"}`}>{tasks.length}</span>
      </button>
    </h3>
  );
}

export function Sidebar({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const tasks = useStore((s) => s.tasks);
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.select);
  const collapsed = useStore((s) => s.collapsedProjects);
  const toggleProject = useStore((s) => s.toggleProject);
  const go = (id: string | null) => {
    select(id);
    onNavigate();
  };

  return (
    <nav aria-label={t("nav.tasks")} className="flex h-full flex-col bg-surface">
      <PanelHeader title={t("nav.tasks")}>
        <IconButton label={t("nav.newTask")} aria-pressed={selected === null} onClick={() => go(null)}>
          <Plus size={15} aria-hidden />
        </IconButton>
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {tasks.length === 0 && <p className="px-3 py-3 text-ink-soft">{t("list.empty")}</p>}
        {groupTasks(tasks).map((group) => {
          const open = !collapsed.includes(group.path);
          return (
            <section key={group.path} aria-label={group.path || t("list.noFolder")}>
              <ProjectHeading path={group.path} tasks={group.tasks} open={open} onToggle={() => toggleProject(group.path)} />
              {open && (
                <ul className="px-1.5 pt-0.5">
                  {group.tasks.map((task) => (
                    <Row key={task.id} task={task} current={task.id === selected} onOpen={() => go(task.id)} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </nav>
  );
}

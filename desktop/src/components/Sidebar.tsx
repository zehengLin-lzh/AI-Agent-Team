import { FolderOpen, GitBranch, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { groupTasks, projectName, taskLine } from "../state/tasks";
import { activeAgent } from "../state/timeline";
import type { Task } from "../types";
import { isActive } from "../types";
import { Button, StatusLabel } from "./ui";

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

function Line({ task }: { task: Task }) {
  const { t } = useTranslation();
  // Selecting the name (not the timeline) keeps this from re-rendering on every token.
  const agent = useStore((s) => activeAgent(s.timelines[task.id]));
  const line = taskLine(task, agent);
  const dot = (extra = "") => (
    <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full bg-current ${extra}`} />
  );
  switch (line.kind) {
    case "waiting":
      return (
        <span className="inline-flex min-w-0 items-center gap-1.5 font-bold text-wait">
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
        <span className="inline-flex min-w-0 items-center gap-1.5 font-bold text-accent">
          {dot()}
          <span className="truncate">{t("list.toReview", { count: line.files })}</span>
        </span>
      );
    case "reviewed":
      return (
        <span className={`truncate ${line.review === "merged" ? "text-done" : "text-ink-soft"}`}>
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
        onClick={onOpen}
        className={`mb-0.5 block w-full cursor-pointer rounded-md border-l-[3px] px-2.5 py-1.5 text-left ${
          waiting ? "border-wait bg-wait-wash" : current ? "border-accent" : "border-transparent"
        } ${current ? "bg-raised shadow-[inset_0_0_0_1px_var(--line)]" : waiting ? "" : "hover:bg-raised/60"}`}
      >
        <span className="block truncate font-bold leading-snug">{task.title}</span>
        {task.branch && (
          <span className="flex items-center gap-1 text-ink-soft">
            <GitBranch size={12} aria-hidden className="shrink-0" />
            <span className="truncate font-mono text-[12px]">{task.branch}</span>
          </span>
        )}
        <span className="mt-0.5 flex items-center justify-between gap-2 text-[13px]">
          <Line task={task} />
          <span className="shrink-0 text-ink-soft">{time}</span>
        </span>
      </button>
    </li>
  );
}

export function Sidebar({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const tasks = useStore((s) => s.tasks);
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.select);
  const go = (id: string | null) => {
    select(id);
    onNavigate();
  };

  return (
    <nav aria-label={t("nav.tasks")} className="flex h-full flex-col bg-surface">
      <div className="p-2">
        <Button
          variant={selected === null ? "primary" : "quiet"}
          className="w-full"
          onClick={() => go(null)}
        >
          <Plus size={16} aria-hidden />
          {t("nav.newTask")}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {tasks.length === 0 && <p className="px-3 py-3 text-ink-soft">{t("list.empty")}</p>}
        {groupTasks(tasks).map((group) => (
          <section key={group.path} aria-label={group.path || t("list.noFolder")}>
            <h2
              className="flex items-center gap-1.5 px-3 pb-1 pt-3 text-[13px] font-bold text-ink-soft"
              title={group.path || undefined}
            >
              <FolderOpen size={14} aria-hidden className="shrink-0" />
              <span className="truncate">{group.path ? projectName(group.path) : t("list.noFolder")}</span>
            </h2>
            <ul className="px-1.5">
              {group.tasks.map((task) => (
                <Row key={task.id} task={task} current={task.id === selected} onOpen={() => go(task.id)} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </nav>
  );
}

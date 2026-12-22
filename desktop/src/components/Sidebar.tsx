import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import type { Task } from "../types";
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

/** Tasks that need an answer come first; the rest stay newest-first. */
export function orderTasks(tasks: Task[]): Task[] {
  const waiting = tasks.filter((t) => t.status === "waiting_for_user");
  return [...waiting, ...tasks.filter((t) => t.status !== "waiting_for_user")];
}

export function Sidebar({ onNavigate }: { onNavigate: () => void }) {
  const { t, i18n } = useTranslation();
  const tasks = useStore((s) => s.tasks);
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.select);
  const go = (id: string | null) => {
    select(id);
    onNavigate();
  };

  return (
    <nav aria-label={t("nav.tasks")} className="flex h-full flex-col bg-surface">
      <div className="p-3">
        <Button
          variant={selected === null ? "primary" : "quiet"}
          className="w-full"
          onClick={() => go(null)}
        >
          {t("nav.newTask")}
        </Button>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {tasks.length === 0 && (
          <li className="px-2 py-3 text-ink-soft">{t("list.empty")}</li>
        )}
        {orderTasks(tasks).map((task) => {
          const current = task.id === selected;
          const waiting = task.status === "waiting_for_user";
          return (
            <li key={task.id}>
              <button
                type="button"
                aria-current={current ? "true" : undefined}
                onClick={() => go(task.id)}
                className={`mb-1 block w-full cursor-pointer rounded-md border-l-[3px] px-3 py-2 text-left ${
                  waiting ? "border-wait bg-wait-wash" : "border-transparent"
                } ${current ? "bg-raised shadow-[inset_0_0_0_1px_var(--line)]" : "hover:bg-raised/60"}`}
              >
                <span className="line-clamp-2 font-bold leading-snug">{task.title}</span>
                <span className="mt-1 flex items-center justify-between gap-2 text-sm">
                  <StatusLabel status={task.status} />
                  <span className="shrink-0 text-ink-soft">
                    {relativeTime(task.created_at, i18n.language)}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

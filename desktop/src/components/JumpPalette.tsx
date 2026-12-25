import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { matchesQuery, orderTasks, projectName, projectPath } from "../state/tasks";
import { TaskStateLine } from "./Sidebar";
import { composingKey } from "./ui";

/** Type a few letters of a task's name and press Enter to go to it. */
export function JumpPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const tasks = useStore((s) => s.tasks);
  const select = useStore((s) => s.select);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const results = useMemo(
    () => orderTasks(tasks).filter((task) => matchesQuery(task, query)).slice(0, 50),
    [tasks, query],
  );

  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
    }
  }, [open]);

  if (!open) return null;
  const active = Math.min(index, results.length - 1);
  const go = (id: string) => {
    select(id);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center bg-black/45 px-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("jump.label")}
        className="w-full max-w-[34rem] overflow-hidden rounded-xl border border-line-strong bg-surface shadow-pop"
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search size={14} aria-hidden className="shrink-0 text-ink-soft" />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="jump-results"
            aria-activedescendant={results[active] ? `jump-${results[active].id}` : undefined}
            aria-label={t("jump.label")}
            placeholder={t("jump.placeholder")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex(Math.min(active + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex(Math.max(active - 1, 0));
              } else if (e.key === "Enter" && !composingKey(e) && results[active]) go(results[active].id);
            }}
            className="h-10 min-w-0 flex-1 bg-transparent text-read placeholder:text-ink-faint focus-visible:outline-none"
          />
        </div>
        <ul id="jump-results" role="listbox" className="max-h-[50vh] overflow-y-auto p-1">
          {results.length === 0 && <li className="px-3 py-4 text-ink-soft">{t("jump.none")}</li>}
          {results.map((task, i) => (
            <li
              key={task.id}
              id={`jump-${task.id}`}
              role="option"
              aria-selected={i === active}
              onMouseMove={() => setIndex(i)}
              onClick={() => go(task.id)}
              className={`flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-1.5 ${
                i === active ? "bg-accent-wash" : ""
              }`}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{task.title}</span>
                {projectPath(task) && (
                  <span className="block truncate text-small text-ink-soft">
                    {projectName(projectPath(task))}
                  </span>
                )}
              </span>
              <span className="max-w-[45%] shrink-0 text-small">
                <TaskStateLine task={task} />
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

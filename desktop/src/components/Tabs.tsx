import { Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { IconButton, StatusDot } from "./ui";

/** Open tasks, side by side like editor tabs; the plus at the end starts a new task. */
export function Tabs() {
  const { t } = useTranslation();
  const tabs = useStore((s) => s.tabs);
  const tasks = useStore((s) => s.tasks);
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.select);
  const closeTab = useStore((s) => s.closeTab);
  const open = tabs.flatMap((id) => tasks.find((task) => task.id === id) ?? []);

  const tabClass = (current: boolean) =>
    current
      ? "bg-canvas text-ink shadow-[inset_0_-2px_0_var(--accent)]"
      : "text-ink-soft hover:bg-hover hover:text-ink";

  return (
    <div
      role="tablist"
      aria-label={t("tabs.label")}
      className="flex h-9 shrink-0 items-stretch border-b border-line bg-surface text-small"
    >
      {/* Open tasks scroll sideways when they do not fit; starting a new one stays in reach. */}
      <div className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none]">
        {open.map((task) => {
          const current = task.id === selected;
          return (
            <div
              key={task.id}
              className={`group flex max-w-[14rem] min-w-[6.5rem] shrink-0 items-center border-r border-line ${tabClass(current)}`}
              onAuxClick={(e) => {
                if (e.button === 1) closeTab(task.id);
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={current}
                title={`${task.title} — ${t(`status.${task.status}`)}`}
                ref={current ? (el) => el?.scrollIntoView?.({ block: "nearest", inline: "nearest" }) : undefined}
                onClick={() => select(task.id)}
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 pl-3 pr-1"
              >
                <StatusDot status={task.status} />
                <span className={`truncate ${current ? "font-medium" : ""}`}>{task.title}</span>
              </button>
              <IconButton
                label={t("tabs.close", { title: task.title })}
                onClick={() => closeTab(task.id)}
                className={`mr-1 size-5 focus-visible:opacity-100 group-hover:opacity-100 ${current ? "" : "opacity-0"}`}
              >
                <X size={13} aria-hidden />
              </IconButton>
            </div>
          );
        })}
      </div>
      {selected === null ? (
        <button
          type="button"
          role="tab"
          aria-selected
          className={`flex shrink-0 items-center gap-1.5 border-r border-line px-3 font-medium ${tabClass(true)}`}
        >
          <Plus size={13} aria-hidden />
          {t("nav.newTask")}
        </button>
      ) : (
        <span className="flex shrink-0 items-center px-1">
          <IconButton label={t("nav.newTask")} role="tab" aria-selected={false} onClick={() => select(null)}>
            <Plus size={15} aria-hidden />
          </IconButton>
        </span>
      )}
    </div>
  );
}

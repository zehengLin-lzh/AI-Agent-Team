import { Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { IconButton, StatusDot } from "./ui";

/** Open tasks, side by side like browser tabs; the last tab starts a new task. */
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
      ? "bg-canvas text-ink shadow-[inset_0_2px_0_var(--accent)]"
      : "text-ink-soft hover:bg-raised/60 hover:text-ink";

  return (
    <div
      role="tablist"
      aria-label={t("tabs.label")}
      className="flex h-10 shrink-0 items-stretch border-b border-line bg-surface"
    >
      {/* Open tasks scroll sideways when they do not fit; starting a new one stays in reach. */}
      <div className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none]">
      {open.map((task) => {
        const current = task.id === selected;
        return (
          <div
            key={task.id}
            className={`flex max-w-[15rem] min-w-[7rem] shrink-0 items-center border-r border-line ${tabClass(current)}`}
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
              <span className={`truncate ${current ? "font-bold" : ""}`}>{task.title}</span>
            </button>
            <IconButton
              label={t("tabs.close", { title: task.title })}
              onClick={() => closeTab(task.id)}
              className="mr-1 size-6"
            >
              <X size={14} aria-hidden />
            </IconButton>
          </div>
        );
      })}
      </div>
      <button
        type="button"
        role="tab"
        aria-selected={selected === null}
        onClick={() => select(null)}
        className={`flex shrink-0 cursor-pointer items-center gap-1.5 px-3 ${tabClass(selected === null)}`}
      >
        <Plus size={15} aria-hidden />
        {t("nav.newTask")}
      </button>
    </div>
  );
}

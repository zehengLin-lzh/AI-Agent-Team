import { BookOpen, ClipboardList, MessageCircle, MessagesSquare, Package, Plus, ScrollText, X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { parseTab, tabKey, viewOf, type View } from "../state/views";
import { IconButton, StatusDot } from "./ui";

const PAGE_ICON = { rules: ScrollText, docs: BookOpen, meetings: ClipboardList, artifacts: Package } as const;

interface OpenTab {
  key: string;
  view: View;
  title: string;
  /** Said on hover: the title, and for a task where it stands. */
  hint: string;
  mark: ReactNode;
}

/**
 * What is open, side by side like editor tabs: tasks, a project's pages,
 * discussions, chats. The plus at the end starts a new task.
 */
export function Tabs() {
  const { t } = useTranslation();
  const tabs = useStore((s) => s.tabs);
  const tasks = useStore((s) => s.tasks);
  const projects = useStore((s) => s.projects);
  const discussions = useStore((s) => s.discussions);
  // Read as two fields and put together here: a selector must not make a new object on every reading.
  const selected = useStore((s) => s.selected);
  const page = useStore((s) => s.page);
  const view = viewOf({ selected, page });
  const show = useStore((s) => s.show);
  const select = useStore((s) => s.select);
  const newTask = useStore((s) => s.newTask);
  const closeTab = useStore((s) => s.closeTab);
  const here = tabKey(view);

  // A tab whose task, project or discussion is not known (yet) is left out, not shown empty.
  const open = tabs.flatMap((key): OpenTab[] => {
    const target = parseTab(key);
    if (target.kind === "task") {
      const task = tasks.find((x) => x.id === target.id);
      if (!task) return [];
      return [{ key, view: target, title: task.title, hint: `${task.title} — ${t(`status.${task.status}`)}`, mark: <StatusDot status={task.status} /> }];
    }
    if (target.kind === "project") {
      const project = projects.find((p) => p.id === target.id);
      if (!project) return [];
      const Icon = PAGE_ICON[target.page];
      const title = `${t(`project.${target.page}`)} · ${project.name}`;
      return [{ key, view: target, title, hint: title, mark: <Icon size={13} aria-hidden className="shrink-0 text-ink-faint" /> }];
    }
    if (target.kind === "discussion") {
      const discussion = discussions.find((d) => d.id === target.id);
      if (!discussion) return [];
      // A chat that belongs to no project is told apart from a project's discussion.
      const free = discussion.project_id === null;
      const Icon = free ? MessageCircle : MessagesSquare;
      return [{
        key, view: target, title: discussion.title, hint: `${discussion.title} — ${t(free ? "chat.kind" : "discussion.kind")}`,
        mark: <Icon size={13} aria-hidden className="shrink-0 text-ink-faint" />,
      }];
    }
    return [];
  });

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
      {/* Open tabs scroll sideways when they do not fit; starting a new task stays in reach. */}
      <div className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none]">
        {open.map((tab) => {
          const current = tab.key === here;
          return (
            <div
              key={tab.key}
              className={`group flex max-w-[14rem] min-w-[6.5rem] shrink-0 items-center border-r border-line ${tabClass(current)}`}
              onAuxClick={(e) => {
                if (e.button === 1) closeTab(tab.key);
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={current}
                title={tab.hint}
                ref={current ? (el) => el?.scrollIntoView?.({ block: "nearest", inline: "nearest" }) : undefined}
                onClick={() => (tab.view.kind === "task" ? select(tab.view.id) : show(tab.view))}
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 pl-3 pr-1"
              >
                {tab.mark}
                <span className={`truncate ${current ? "font-medium" : ""}`}>{tab.title}</span>
              </button>
              <IconButton
                label={t("tabs.close", { title: tab.title })}
                onClick={() => closeTab(tab.key)}
                className={`mr-1 size-5 focus-visible:opacity-100 group-hover:opacity-100 ${current ? "" : "opacity-0"}`}
              >
                <X size={13} aria-hidden />
              </IconButton>
            </div>
          );
        })}
      </div>
      {/* The forms that start something are tabs only while they are in view. */}
      {here === null && (
        <button
          type="button"
          role="tab"
          aria-selected
          className={`flex shrink-0 items-center gap-1.5 border-r border-line px-3 font-medium ${tabClass(true)}`}
        >
          {view.kind === "newChat" ? (
            <MessageCircle size={13} aria-hidden />
          ) : view.kind === "newDiscussion" ? (
            <MessagesSquare size={13} aria-hidden />
          ) : (
            <Plus size={13} aria-hidden />
          )}
          {t(view.kind === "newChat" ? "chat.new" : view.kind === "newDiscussion" ? "nav.newDiscussion" : "nav.newTask")}
        </button>
      )}
      {view.kind !== "compose" && (
        <span className="flex shrink-0 items-center px-1">
          <IconButton label={t("nav.newTask")} role="tab" aria-selected={false} onClick={() => newTask()}>
            <Plus size={15} aria-hidden />
          </IconButton>
        </span>
      )}
    </div>
  );
}

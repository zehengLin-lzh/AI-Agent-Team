import { ListTodo, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { DiscussionRow } from "./Sidebar";
import { IconButton, PanelHeader } from "./ui";

/**
 * The chats that belong to no project, in the task list's place: a question
 * to ask or an idea to talk through, with no folder behind it.
 */
export function ChatsPanel({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const discussions = useStore((s) => s.discussions);
  const page = useStore((s) => s.page);
  const show = useStore((s) => s.show);
  const setLayout = useStore((s) => s.setLayout);
  const go = (act: () => void) => {
    act();
    onNavigate();
  };
  // The store keeps them most recent first; a project's discussions are listed under the project.
  const chats = discussions
    .filter((d) => d.project_id === null)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  return (
    <nav aria-label={t("nav.chats")} className="flex h-full flex-col bg-surface">
      <PanelHeader title={t("nav.chats")}>
        {/* A narrow window has no rail: the way back to the tasks is here. */}
        <IconButton label={t("rail.tasks")} onClick={() => setLayout({ panel: "tasks" })} className="md:hidden">
          <ListTodo size={15} aria-hidden />
        </IconButton>
        <IconButton label={t("chat.new")} onClick={() => go(() => show({ kind: "newChat" }))}>
          <Plus size={15} aria-hidden />
        </IconButton>
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {chats.length === 0 ? (
          <div className="px-3 py-3 text-ink-soft">
            <p>{t("chat.empty")}</p>
            <button
              type="button"
              onClick={() => go(() => show({ kind: "newChat" }))}
              className="mt-2 cursor-pointer text-accent hover:underline"
            >
              {t("chat.start")}
            </button>
          </div>
        ) : (
          <ul className="px-1.5 pt-1.5">
            {chats.map((chat) => (
              <DiscussionRow
                key={chat.id}
                discussion={chat}
                current={page?.kind === "discussion" && page.id === chat.id}
                onOpen={() => go(() => show({ kind: "discussion", id: chat.id }))}
              />
            ))}
          </ul>
        )}
      </div>
    </nav>
  );
}

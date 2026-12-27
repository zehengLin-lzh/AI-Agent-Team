import { CircleHelp, FileDiff, ListTodo, MessageCircle, Search, Settings } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useOnboarding } from "../state/onboarding";
import type { SidePanel } from "../state/store";
import type { ReviewToggle } from "./TopBar";

function RailButton({
  label,
  pressed,
  disabled,
  onClick,
  tour,
  children,
}: {
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  /** What the tour calls this button. */
  tour?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      data-tour={tour}
      onClick={onClick}
      className="relative flex size-8 cursor-pointer items-center justify-center rounded-md text-ink-soft hover:bg-hover hover:text-ink aria-pressed:bg-accent-wash aria-pressed:text-accent"
    >
      {children}
    </button>
  );
}

/** The narrow strip at the far left: what is shown beside the conversation, and the way to settings. */
export function Rail({
  panel,
  waiting,
  review,
  onPanel,
  onSearch,
  onSettings,
}: {
  /** The list the side panel shows; null while the panel is hidden. */
  panel: SidePanel | null;
  waiting: number;
  review?: ReviewToggle;
  /** A list's button was pressed: show that list, or hide the panel when it is the one shown. */
  onPanel: (panel: SidePanel) => void;
  onSearch: () => void;
  onSettings: () => void;
}) {
  const { t } = useTranslation();
  const replay = useOnboarding((s) => s.replay);
  return (
    <nav
      aria-label={t("rail.label")}
      className="hidden w-11 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-1.5 md:flex"
    >
      <RailButton label={t("rail.tasks")} pressed={panel === "tasks"} onClick={() => onPanel("tasks")}>
        <ListTodo size={17} aria-hidden />
        {waiting > 0 && panel !== "tasks" && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-wait" />}
      </RailButton>
      <RailButton label={t("rail.chats")} pressed={panel === "chats"} onClick={() => onPanel("chats")} tour="chats">
        <MessageCircle size={17} aria-hidden />
      </RailButton>
      <RailButton
        label={review ? t("rail.changes") : t("rail.noChanges")}
        pressed={review?.shown ?? false}
        disabled={!review}
        onClick={() => review?.toggle()}
      >
        <FileDiff size={17} aria-hidden />
      </RailButton>
      <RailButton label={t("jump.open")} onClick={onSearch}>
        <Search size={17} aria-hidden />
      </RailButton>
      <span className="flex-1" />
      <RailButton label={t("tour.again")} onClick={replay} tour="help">
        <CircleHelp size={17} aria-hidden />
      </RailButton>
      <RailButton label={t("nav.settings")} onClick={onSettings} tour="settings">
        <Settings size={17} aria-hidden />
      </RailButton>
    </nav>
  );
}

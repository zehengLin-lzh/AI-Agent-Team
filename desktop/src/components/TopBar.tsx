import { ArrowRight, FolderGit2, GitBranch, Menu, Search, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isDesktopApp } from "../platform";
import { useChangeStats, useProjectPath, useRepoStatus } from "../state/git";
import { useStore } from "../state/store";
import { projectName } from "../state/tasks";
import { IconButton, chipClass } from "./ui";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
/** The desktop window has no title bar of its own: this bar is it, and macOS draws its buttons at the left. */
const underWindowButtons = isDesktopApp && isMac;

// A chip is "inline-flex", and beside it a bare "hidden" loses: both set
// `display` and the stylesheet lists "inline-flex" later. Chips that only
// show from some width up are hidden with a max-* variant instead.
//
// The branches are the part of the bar that gives way. They are clipped, so
// that a name which does not shrink is cut off instead of being drawn under
// the chip after it; and the search box narrows before the chips are cut.

export interface ReviewToggle {
  shown: boolean;
  toggle: () => void;
}

/**
 * Where the work in view lives in git: the project, the branch the task is
 * on and the one it came from, how much it has changed, and the state of
 * the user's own checkout (which is what a merge lands in).
 */
function GitBar({ review }: { review?: ReviewToggle }) {
  const { t } = useTranslation();
  const task = useStore((s) => s.tasks.find((x) => x.id === s.selected));
  const path = useProjectPath();
  const repo = useRepoStatus(path);
  const stats = useChangeStats(task);

  if (!path) {
    return (
      <span data-tauri-drag-region className="truncate px-1 font-semibold">
        {t("app.name")}
      </span>
    );
  }

  const taskBranch = task?.isolated ? task.branch : null;
  const base = task?.isolated ? task.base_branch : null;
  // With no task branch to show, the branch is the one the checkout is on.
  const standing = taskBranch ? null : (repo?.branch ?? null);
  const mono = "truncate font-mono text-small";

  return (
    // Clipped, so a bar too full for a narrow window never draws over the search button.
    <div data-tauri-drag-region className="flex min-w-0 items-center gap-2 overflow-hidden" aria-label={t("git.label")}>
      <span className="flex min-w-0 shrink-0 items-center gap-1.5 px-1" title={path}>
        <FolderGit2 size={14} aria-hidden className="shrink-0 text-ink-soft" />
        <span className="max-w-[14rem] truncate font-semibold">{projectName(path)}</span>
      </span>

      {taskBranch && (
        <span
          className="hidden min-w-0 items-center gap-1.5 overflow-hidden text-ink-soft sm:flex"
          title={base ? t("git.flowHint", { branch: taskBranch, base }) : taskBranch}
        >
          <GitBranch size={13} aria-hidden className="shrink-0" />
          {base && (
            <>
              <span className={`${mono} max-w-[9rem] shrink-0`}>{base}</span>
              <ArrowRight size={12} aria-hidden className="shrink-0 text-ink-faint" />
            </>
          )}
          <span className={`${mono} text-ink`}>{taskBranch}</span>
        </span>
      )}
      {standing && (
        <span className="hidden min-w-0 items-center gap-1.5 overflow-hidden text-ink-soft sm:flex">
          <GitBranch size={13} aria-hidden className="shrink-0" />
          <span className={mono}>{standing}</span>
        </span>
      )}
      {repo?.git_problem && (
        <span className={`${chipClass} text-fail! max-sm:hidden`} title={repo.git_problem === "missing" ? t("compose.repo.noGit") : repo.git_detail}>
          {t(repo.git_problem === "missing" ? "git.noGit" : "git.refused")}
        </span>
      )}
      {repo && repo.exists && !repo.is_repo && !repo.git_problem && !taskBranch && (
        <span className={`${chipClass} max-sm:hidden`} title={t("task.notIsolatedHint")}>
          {t("git.notRepo")}
        </span>
      )}
      {repo && !repo.exists && <span className={`${chipClass} text-fail!`}>{t("compose.repo.missing")}</span>}

      {review && stats && (
        <button
          type="button"
          aria-pressed={review.shown}
          onClick={review.toggle}
          title={t("git.changesHint")}
          className={`${chipClass} shrink-0 cursor-pointer hover:bg-hover aria-pressed:border-accent aria-pressed:text-ink`}
        >
          {stats.files > 0 ? (
            <>
              <span>{t("review.fileCount", { count: stats.files })}</span>
              <span className="font-mono">
                <span className="text-done">+{stats.additions}</span>{" "}
                <span className="text-fail">−{stats.deletions}</span>
              </span>
            </>
          ) : (
            <span>{t("git.noChanges")}</span>
          )}
        </button>
      )}

      {repo?.is_repo && (
        <span
          className={`${chipClass} shrink-0 max-lg:hidden`}
          title={repo.dirty_files > 0 ? t("git.dirtyHint") : t("git.cleanHint")}
        >
          <span>{t("git.yours")}</span>
          {/* Named only when it is not the branch the task came from, which is already shown. */}
          {taskBranch && repo.branch !== base && (
            <span className="max-w-[9rem] truncate font-mono text-ink">{repo.branch ?? t("git.detached")}</span>
          )}
          {repo.dirty_files > 0 ? (
            <span className="text-warn">{t("git.dirty", { count: repo.dirty_files })}</span>
          ) : (
            <span>{t("git.clean")}</span>
          )}
        </span>
      )}
    </div>
  );
}

export function TopBar({
  review,
  waiting,
  onMenu,
  onSearch,
  onSettings,
}: {
  review?: ReviewToggle;
  /** Tasks waiting for an answer, flagged on the menu button of a narrow window. */
  waiting: number;
  onMenu: () => void;
  onSearch: () => void;
  onSettings: () => void;
}) {
  const { t } = useTranslation();
  // The drawer holds whichever list was last shown: the button says which.
  const chats = useStore((s) => s.layout.panel === "chats");
  return (
    <header
      data-tauri-drag-region
      className={`flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface pr-2 ${
        underWindowButtons ? "pl-[78px]" : "pl-2"
      }`}
    >
      <IconButton label={t(chats ? "nav.openChats" : "nav.openMenu")} className="relative md:hidden" onClick={onMenu}>
        <Menu size={16} aria-hidden />
        {waiting > 0 && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-wait" />}
      </IconButton>
      <GitBar review={review} />
      <span data-tauri-drag-region className="h-full min-w-2 flex-1" />
      <button
        type="button"
        onClick={onSearch}
        className={`${chipClass} w-9 shrink-0 cursor-pointer justify-center hover:bg-hover sm:w-56 sm:min-w-9 sm:shrink-[4] sm:justify-start`}
        aria-label={t("jump.open")}
      >
        <Search size={13} aria-hidden className="shrink-0" />
        <span className="hidden truncate sm:block">{t("jump.open")}</span>
        <kbd className="ml-auto hidden shrink-0 font-sans text-mini text-ink-faint sm:block">
          {isMac ? "⌘K" : "Ctrl K"}
        </kbd>
      </button>
      <IconButton label={t("nav.settings")} className="md:hidden" data-tour="settings" onClick={onSettings}>
        <Settings size={16} aria-hidden />
      </IconButton>
    </header>
  );
}

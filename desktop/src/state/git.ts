import { useEffect, useState } from "react";
import type { ChangeStats, DiscussionSummary, RepoStatus, Task } from "../types";
import { isActive } from "../types";
import { useStore } from "./store";
import { projectPath } from "./tasks";
import type { Page } from "./views";

const REPO_POLL_MS = 5000;
const STATS_POLL_MS = 4000;

/**
 * The state of the user's own checkout of a project: which branch it is on
 * and how many files are uncommitted. Asked again every few seconds while
 * the window is in front, because the user changes it from outside the app.
 */
export function useRepoStatus(path: string): RepoStatus | null {
  const api = useStore((s) => s.api);
  const connected = useStore((s) => s.connection === "ok");
  const [found, setFound] = useState<{ path: string; status: RepoStatus } | null>(null);

  useEffect(() => {
    if (!api || !connected || !path) return;
    let stale = false;
    const ask = () => {
      if (document.hidden) return;
      api.repoStatus(path).then(
        (status) => !stale && setFound({ path, status }),
        () => !stale && setFound(null),
      );
    };
    ask();
    const timer = setInterval(ask, REPO_POLL_MS);
    window.addEventListener("focus", ask);
    return () => {
      stale = true;
      clearInterval(timer);
      window.removeEventListener("focus", ask);
    };
  }, [api, connected, path]);

  return found?.path === path ? found.status : null;
}

/** Files and lines an isolated task has changed so far; null when it has no worktree. */
export function useChangeStats(task: Task | undefined): ChangeStats | null {
  const api = useStore((s) => s.api);
  const [found, setFound] = useState<{ id: string; stats: ChangeStats } | null>(null);
  const id = task?.id;
  const has = Boolean(task?.isolated && task.worktree_path);
  const active = task ? isActive(task.status) : false;
  const review = task?.review;

  useEffect(() => {
    if (!api || !id || !has) return;
    let stale = false;
    const ask = () =>
      api.changeStats(id).then(
        (stats) => !stale && setFound({ id, stats }),
        () => undefined,
      );
    void ask();
    // While agents are still writing, the numbers keep up with them.
    const timer = active ? setInterval(ask, STATS_POLL_MS) : null;
    return () => {
      stale = true;
      if (timer) clearInterval(timer);
    };
  }, [api, id, has, active, review]);

  return has && found && found.id === id ? found.stats : null;
}

/** The id of the project a page belongs to, when the centre shows one. */
export function pageProject(s: {
  page: Page | null;
  discussions: DiscussionSummary[];
}): string | null {
  const page = s.page;
  if (!page) return null;
  if (page.kind === "project") return page.id;
  if (page.kind === "newDiscussion") return page.project;
  if (page.kind === "newChat") return null;
  return s.discussions.find((d) => d.id === page.id)?.project_id ?? null;
}

/** The project the window is about: the task in view, or the folder being typed for a new one. */
export function useProjectPath(): string {
  return useStore((s) => {
    // A project's page, or a discussion, is about that project.
    if (s.page) return s.projects.find((p) => p.id === pageProject(s))?.root ?? "";
    const task = s.selected ? s.tasks.find((t) => t.id === s.selected) : undefined;
    return task ? projectPath(task) : s.selected ? "" : s.composeFolder.trim();
  });
}

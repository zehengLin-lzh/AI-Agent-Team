/** Fixtures shared by tests. Not part of the app. */
import type { Task } from "./types";

export function makeTask(patch: Partial<Task> = {}): Task {
  return {
    id: "t1", title: "Add login", prompt: "Add login", mode: "coding", status: "completed",
    created_at: "2026-01-01T00:00:00", updated_at: "2026-01-01T00:00:00",
    execution_path: "/work/shop", plan_only: false, pending_question: null, error: null,
    finished_at: null, isolated: true, repo_path: "/work/shop", worktree_path: null,
    branch: null, base_branch: "main", review: "none", review_files: 0,
    ...patch,
  };
}

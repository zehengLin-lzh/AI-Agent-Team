/** Fixtures and small helpers shared by tests. Not part of the app. */
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { AnalysisState, Discussion, Project, Rule, Task } from "./types";

/** Put something on the page; `unmount` takes it off again. */
export async function mount(element: ReactElement) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(element));
  return {
    host,
    rerender: (next: ReactElement) => act(async () => root.render(next)),
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

/** Click, and let what the click started (a request that answers at once) finish. */
export const click = (el: Element | null | undefined) =>
  act(async () => {
    if (!el) throw new Error("nothing to click");
    (el as HTMLElement).click();
  });

/** Let promises that are already settled be heard. */
export const flush = () => act(async () => {});

/** Type into a field the way React hears it. */
export const typeInto = (el: Element | null | undefined, text: string) =>
  act(async () => {
    if (!el) throw new Error("nothing to type into");
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** The first element matching `selector` whose text contains `text`. */
export function withText<T extends Element = HTMLElement>(host: ParentNode, selector: string, text: string): T | undefined {
  return [...host.querySelectorAll<T>(selector)].find((el) => el.textContent?.includes(text));
}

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

const NO_ANALYSIS: AnalysisState = {
  status: "none", step: 0, total: 0, message: "", commit: null, finished_at: null, error: null,
};

export function makeProject(patch: Partial<Project> = {}): Project {
  return {
    id: "p1", name: "shop", root: "/work/shop", is_repo: true, source: "local", git_url: null,
    created_at: "2026-01-01T00:00:00", head: "30a7aba", stale: false, languages: ["Python"], files: 12,
    analysis: NO_ANALYSIS,
    counts: { rules_active: 0, rules_proposed: 0, artifacts: 0, discussions: 0 },
    ...patch,
  };
}

export function makeRule(patch: Partial<Rule> = {}): Rule {
  return {
    id: "r1", project_id: "p1", origin: "extracted", status: "active", text: "Run tests with uv run pytest",
    detail: "", paths: [], stages: [], evidence: ["pyproject.toml"], check: "", used_by: 0,
    discussion_id: null, editable: true, created_at: "2026-01-01T00:00:00",
    ...patch,
  };
}

export function makeDiscussion(patch: Partial<Discussion> = {}): Discussion {
  return {
    id: "d1", project_id: "p1", title: "How to find tasks", created_at: "2026-01-01T00:00:00",
    updated_at: "2026-01-01T00:00:00", pending: false, task_id: null, messages: [], plan: null,
    conventions: [], pending_note: "", error: null,
    ...patch,
  };
}

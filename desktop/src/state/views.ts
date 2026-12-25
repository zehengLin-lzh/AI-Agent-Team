/** A page of a project: its rules, what Carma Doc wrote about it, or what its tasks produced. */
export type ProjectPage = "rules" | "docs" | "artifacts";
export const PROJECT_PAGES: readonly ProjectPage[] = ["rules", "docs", "artifacts"];

/** What the centre shows when it is neither a task nor the new-task form. */
export type Page =
  | { kind: "project"; id: string; page: ProjectPage }
  | { kind: "discussion"; id: string }
  /** A discussion not yet started: it exists once its first message is sent. */
  | { kind: "newDiscussion"; project: string | null }
  /** A chat that belongs to no project, not yet started. */
  | { kind: "newChat" };

export type View = { kind: "compose" } | { kind: "task"; id: string } | Page;

/** The view the store's two fields stand for: a page wins, else the selected task, else the form. */
export function viewOf(state: { selected: string | null; page: Page | null }): View {
  if (state.page) return state.page;
  return state.selected ? { kind: "task", id: state.selected } : { kind: "compose" };
}

/**
 * The name a view is kept under in the tab strip. A task's is its bare id,
 * as it always was, so tabs saved by an earlier version still open. The
 * forms that start something (a task, a discussion, a chat) are not tabs to keep.
 */
export function tabKey(view: View): string | null {
  switch (view.kind) {
    case "task":
      return view.id;
    case "project":
      return `project:${view.id}:${view.page}`;
    case "discussion":
      return `discussion:${view.id}`;
    default:
      return null;
  }
}

export function parseTab(key: string): View {
  const project = key.match(/^project:([\w-]+):(rules|docs|artifacts)$/);
  if (project) return { kind: "project", id: project[1], page: project[2] as ProjectPage };
  const discussion = key.match(/^discussion:([\w-]+)$/);
  if (discussion) return { kind: "discussion", id: discussion[1] };
  return { kind: "task", id: key };
}

/** The address a view is given, so a reload comes back to it. */
export function viewHash(view: View): string {
  switch (view.kind) {
    case "task":
      return `#/task/${view.id}`;
    case "project":
      return `#/project/${view.id}/${view.page}`;
    case "discussion":
      return `#/discussion/${view.id}`;
    case "newChat":
      return "#/chat/new";
    default:
      return "#/";
  }
}

/** The view an address names; null for anything else, the new-task form included. */
export function parseHash(hash: string): View | null {
  const task = hash.match(/^#\/task\/([\w-]+)$/);
  if (task) return { kind: "task", id: task[1] };
  const project = hash.match(/^#\/project\/([\w-]+)(?:\/(rules|docs|artifacts))?$/);
  if (project) return { kind: "project", id: project[1], page: (project[2] as ProjectPage) ?? "rules" };
  const discussion = hash.match(/^#\/discussion\/([\w-]+)$/);
  if (discussion) return { kind: "discussion", id: discussion[1] };
  if (hash === "#/chat/new") return { kind: "newChat" };
  return null;
}

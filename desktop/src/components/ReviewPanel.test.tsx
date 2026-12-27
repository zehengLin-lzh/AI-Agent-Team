// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { ApiClient, ApiError } from "../api/client";
import { useStore } from "../state/store";
import { makeTask } from "../testing";
import type { ChangedFile, Task } from "../types";
import { ReviewPanel } from "./ReviewPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FILES: ChangedFile[] = [
  {
    path: "app.py", status: "modified", additions: 1, deletions: 1, binary: false, truncated: false,
    diff: "--- a/app.py\n+++ b/app.py\n@@ -1,2 +1,2 @@\n def greet():\n-    return 'hello'\n+    return 'hi there'",
  },
  {
    path: "new/util.py", status: "added", additions: 1, deletions: 0, binary: false, truncated: false,
    diff: "--- /dev/null\n+++ b/new/util.py\n@@ -0,0 +1 @@\n+X = 1",
  },
];

const pending = (patch: Partial<Task> = {}) =>
  makeTask({
    review: "pending", review_files: 2, worktree_path: "/data/worktrees/t1",
    branch: "task/add-login-abc123", ...patch,
  });

describe("changes panel", () => {
  let host: HTMLDivElement;
  let root: Root;
  const api = {
    changes: vi.fn(),
    accept: vi.fn(),
    discard: vi.fn(),
  };

  const show = async (task: Task) => {
    useStore.setState({ api: api as unknown as ApiClient, tasks: [task], changes: {} });
    await act(async () => {
      root.render(<ReviewPanel task={task} onClose={() => {}} />);
    });
  };
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) as HTMLButtonElement;
  const click = (el: Element) => act(async () => (el as HTMLElement).click());

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    api.changes.mockReset().mockResolvedValue(FILES);
    api.accept.mockReset();
    api.discard.mockReset();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("lists the changed files and shows the first one's diff", async () => {
    await show(pending());
    expect(host.textContent).toContain("2 files");
    expect(host.textContent).toContain("task/add-login-abc123");
    expect(host.textContent).toContain("from main");
    expect(host.textContent).toContain("return 'hi there'");
    expect(host.textContent).not.toContain("X = 1");

    await click([...host.querySelectorAll("li button")][1]);
    expect(host.textContent).toContain("X = 1");
  });

  it("accepts by merging into the branch the task started from", async () => {
    const task = pending();
    api.accept.mockResolvedValue({ ...task, review: "merged", worktree_path: null, branch: null });
    await show(task);
    await click(button("Use these changes (merge into main)"));
    expect(api.accept).toHaveBeenCalledExactlyOnceWith("t1", "merge");
    expect(useStore.getState().tasks[0].review).toBe("merged");
  });

  it("explains a refused merge and names the files, leaving the choice open", async () => {
    api.accept.mockRejectedValue(new ApiError(409, "conflict", "conflict", ["app.py"]));
    await show(pending());
    await click(button("Use these changes (merge into main)"));
    const alert = host.querySelector("[role=alert]")!;
    expect(alert.textContent).toContain("these changes conflict with main");
    expect(alert.textContent).toContain("app.py");
    expect(button("Keep branch only").disabled).toBe(false);
  });

  it("asks before discarding", async () => {
    const task = pending();
    api.discard.mockResolvedValue({ ...task, review: "discarded", worktree_path: null, branch: null });
    await show(task);
    await click(button("Discard"));
    expect(api.discard).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Discarded changes cannot be recovered.");
    await click(button("Discard changes"));
    expect(api.discard).toHaveBeenCalledExactlyOnceWith("t1");
  });

  it("offers only to keep the branch when there is none to merge into", async () => {
    await show(pending({ base_branch: null }));
    expect(button("Use these changes (merge into main)")).toBeUndefined();
    expect(button("Keep branch only")).toBeDefined();
  });

  it("shows changes but no decisions while the task is still running", async () => {
    await show(pending({ status: "running", review: "none" }));
    expect(host.textContent).toContain("return 'hi there'");
    expect(host.textContent).toContain("once the task finishes");
    expect(button("Discard")).toBeUndefined();
  });

  it("says what became of the changes once they are dealt with", async () => {
    await show(pending({ review: "merged", worktree_path: null, branch: null }));
    expect(host.textContent).toContain("Merged into main.");
    expect(api.changes).not.toHaveBeenCalled();
  });
});

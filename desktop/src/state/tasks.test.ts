import { describe, expect, it } from "vitest";
import { makeDiscussion, makeProject, makeTask } from "../testing";
import {
  currentStatus, groupProjects, groupSignal, groupTasks, isCatchingUp, matchesQuery, projectName, taskLine, waitingInside,
} from "./tasks";
import { activeAgent, applyEvents, emptyTimeline } from "./timeline";

describe("groupTasks", () => {
  it("groups by repository and lifts a project with a waiting task to the top", () => {
    const groups = groupTasks([
      makeTask({ id: "a", repo_path: "/work/shop" }),
      makeTask({ id: "b", repo_path: "/work/blog", execution_path: "/work/blog/docs" }),
      makeTask({ id: "c", repo_path: "/work/shop" }),
      makeTask({ id: "d", repo_path: "/work/blog", status: "waiting_for_user" }),
      makeTask({ id: "e", repo_path: null, execution_path: null, isolated: false }),
    ]);
    expect(groups.map((g) => [g.path, g.tasks.map((t) => t.id)])).toEqual([
      ["/work/blog", ["d", "b"]],
      ["/work/shop", ["a", "c"]],
      ["", ["e"]],
    ]);
  });

  it("names a project by its last folder", () => {
    expect(projectName("/work/shop/")).toBe("shop");
    expect(projectName("C:\\work\\shop")).toBe("shop");
  });
});

describe("groupProjects", () => {
  const shop = makeProject({ id: "p1", name: "shop", root: "/work/shop", created_at: "2026-01-01T00:00:00" });
  const api = makeProject({ id: "p2", name: "api", root: "/work/api", created_at: "2026-01-05T00:00:00" });

  it("groups by folder exactly as before when the backend knows no projects", () => {
    const tasks = [
      makeTask({ id: "a", repo_path: "/work/shop" }),
      makeTask({ id: "b", repo_path: "/work/blog" }),
      makeTask({ id: "c", repo_path: null, execution_path: null }),
    ];
    const groups = groupProjects(tasks, [], []);
    expect(groups.map((g) => [g.path, g.project, g.tasks.map((t) => t.id)])).toEqual(
      groupTasks(tasks).map((g) => [g.path, undefined, g.tasks.map((t) => t.id)]),
    );
  });

  it("puts a task under its project by id, whatever folder inside it the task named", () => {
    const groups = groupProjects(
      [makeTask({ id: "a", project_id: "p1", repo_path: null, execution_path: "/work/shop/docs", isolated: false })],
      [shop], [],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ path: "/work/shop", project: shop });
  });

  it("lists a project that has no tasks yet, with its discussions", () => {
    const groups = groupProjects(
      [makeTask({ id: "a", project_id: "p1" })],
      [shop, api],
      [makeDiscussion({ id: "d1", project_id: "p2" }), makeDiscussion({ id: "d2", project_id: "gone" })],
    );
    // Just imported, so it comes before a project whose last task is older.
    expect(groups.map((g) => g.project?.id)).toEqual(["p2", "p1"]);
    expect(groups[0].tasks).toEqual([]);
    expect(groups[0].discussions.map((d) => d.id)).toEqual(["d1"]);
  });

  it("lists a chat that belongs to no project under no project, and makes no group for it", () => {
    const groups = groupProjects(
      [makeTask({ id: "e", project_id: null, repo_path: null, execution_path: null })],
      [shop],
      [makeDiscussion({ id: "c1", project_id: null }), makeDiscussion({ id: "d1", project_id: "p1" })],
    );
    expect(Object.fromEntries(groups.map((g) => [g.path, g.discussions.map((d) => d.id)]))).toEqual({ "/work/shop": ["d1"], "": [] });
  });

  it("still lifts a project with a question waiting above a newer one", () => {
    const groups = groupProjects(
      [makeTask({ id: "a", project_id: "p1", status: "waiting_for_user" }), makeTask({ id: "e", project_id: null, repo_path: null, execution_path: null })],
      [shop, api], [],
    );
    expect(groups.map((g) => g.path)).toEqual(["/work/shop", "/work/api", ""]);
  });

  it("attaches a project to tasks from before projects, by their folder", () => {
    const groups = groupProjects([makeTask({ id: "a", repo_path: "/work/shop" })], [shop], []);
    expect(groups).toHaveLength(1);
    expect(groups[0].project).toBe(shop);
  });
});

describe("waitingInside", () => {
  it("counts the tasks that wait for an answer and those that wait for a review", () => {
    expect(waitingInside([
      makeTask({ status: "waiting_for_user" }),
      makeTask({ status: "completed", review: "pending", review_files: 2 }),
      makeTask({ status: "completed", review: "pending", review_files: 1 }),
      makeTask({ status: "running" }),
      makeTask({ status: "completed", review: "merged" }),
    ])).toEqual({ waiting: 1, review: 2 });
  });
});

describe("groupSignal", () => {
  it("says the most pressing thing a folded project hides", () => {
    const done = makeTask({ id: "a", status: "completed", review: "merged" });
    const running = makeTask({ id: "b", status: "running" });
    const toReview = makeTask({ id: "c", status: "completed", review: "pending", review_files: 2 });
    const waiting = makeTask({ id: "d", status: "waiting_for_user" });
    expect(groupSignal([done])).toBeNull();
    expect(groupSignal([])).toBeNull();
    expect(groupSignal([done, running])).toBe("running");
    expect(groupSignal([done, makeTask({ id: "q", status: "queued" })])).toBe("running");
    expect(groupSignal([running, toReview])).toBe("review");
    expect(groupSignal([running, toReview, waiting])).toBe("waiting");
  });
});

describe("taskLine", () => {
  it("says what the task needs first", () => {
    expect(taskLine(makeTask({ status: "waiting_for_user" }), "Kai")).toEqual({ kind: "waiting" });
    expect(taskLine(makeTask({ status: "waiting_for_user", pending_question: { about: "plan" } }), "Atlas")).toEqual({ kind: "waiting", plan: true });
    expect(taskLine(makeTask({ status: "running" }), "Kai")).toEqual({ kind: "running", agent: "Kai" });
    expect(taskLine(makeTask({ status: "queued" }), null)).toEqual({ kind: "status" });
    expect(taskLine(makeTask({ review: "pending", review_files: 3 }), null)).toEqual({ kind: "review", files: 3 });
    expect(taskLine(makeTask({ review: "merged" }), null)).toEqual({ kind: "reviewed", review: "merged" });
    expect(taskLine(makeTask(), null)).toEqual({ kind: "status" });
  });

  it("puts leftovers of a cancelled task up for review, then says what became of them", () => {
    expect(taskLine(makeTask({ status: "cancelled", review: "pending", review_files: 1 }), null).kind).toBe("review");
    expect(taskLine(makeTask({ status: "cancelled", review: "merged" }), null)).toEqual({
      kind: "reviewed", review: "merged",
    });
  });
});

describe("activeAgent", () => {
  it("names the agent that is writing, and nobody once it is done", () => {
    const start = { seq: 1, type: "agent_start", data: { agent: "KAI", display_name: "Kai" } };
    const running = applyEvents(emptyTimeline(), [start]);
    expect(activeAgent(running)).toBe("Kai");
    expect(activeAgent(applyEvents(running, [{ seq: 2, type: "agent_done", data: { agent: "KAI" } }]))).toBeNull();
    expect(activeAgent(undefined)).toBeNull();
  });
});

describe("matchesQuery", () => {
  it("matches title, branch or project, ignoring case", () => {
    const task = makeTask({ branch: "task/add-login-abc123" });
    expect(matchesQuery(task, "LOGIN")).toBe(true);
    expect(matchesQuery(task, "abc123")).toBe(true);
    expect(matchesQuery(task, "shop")).toBe(true);
    expect(matchesQuery(task, "  ")).toBe(true);
    expect(matchesQuery(task, "billing")).toBe(false);
  });
});

describe("a task's status from the list and from its stream", () => {
  it("follows the stream while the task runs", () => {
    expect(currentStatus("running", "waiting_for_user")).toBe("waiting_for_user");
    expect(currentStatus("running", "completed")).toBe("completed");
    expect(currentStatus("running", null)).toBe("running");
    expect(currentStatus(undefined, null)).toBeUndefined();
  });

  it("does not bring an ended task back to life while its past is replayed", () => {
    expect(currentStatus("completed", "running")).toBe("completed");
    expect(currentStatus("failed", "waiting_for_user")).toBe("failed");
    expect(currentStatus("interrupted", "running")).toBe("interrupted");
    // Both ended: the stream's word is the later one.
    expect(currentStatus("completed", "failed")).toBe("failed");
  });

  it("is catching up only while an ended task's record is still arriving", () => {
    expect(isCatchingUp("completed", null, "connecting")).toBe(true);
    expect(isCatchingUp("completed", "running", "live")).toBe(true);
    expect(isCatchingUp("completed", "running", "reconnecting")).toBe(true);
    // The last event came.
    expect(isCatchingUp("completed", "completed", "live")).toBe(false);
    // A record with no ending in it: the stream closing is the end of the wait.
    expect(isCatchingUp("interrupted", "running", "ended")).toBe(false);
    expect(isCatchingUp("completed", null, undefined)).toBe(false);
    // A task still going is never held back.
    expect(isCatchingUp("running", "running", "live")).toBe(false);
    expect(isCatchingUp("running", null, "connecting")).toBe(false);
  });
});

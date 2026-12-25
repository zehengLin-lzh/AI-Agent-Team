import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, TaskEvent } from "../types";

// What the fake backend holds, and the streams the store opened on it.
const backend = vi.hoisted(() => ({
  tasks: [] as unknown[],
  lists: 0,
  streams: new Map<string, { onEvent: (event: unknown) => void; onState: (state: string) => void }>(),
}));

vi.mock("../api/client", () => ({
  ApiError: class extends Error {},
  OfflineError: class extends Error {},
  ApiClient: class {
    meta = async () => ({ version: "test" });
    listTasks = async () => {
      backend.lists += 1;
      return backend.tasks.map((task) => ({ ...(task as object) }));
    };
    createTask = async (task: { prompt: string }) => {
      const created = { ...task, id: "new", title: task.prompt, status: "queued" };
      // The backend gives the task its run slot a moment after it answers.
      backend.tasks = [{ ...created, status: "running" }, ...backend.tasks];
      return created;
    };
    model = async () => null;
    setupStatus = async () => null;
  },
}));
vi.mock("../api/stream", () => ({
  TaskStream: class {
    constructor(private opts: { taskId: string; onEvent: (event: unknown) => void; onState: (state: string) => void }) {}
    start() {
      backend.streams.set(this.opts.taskId, this.opts);
    }
    close() {}
  },
}));
vi.mock("../platform", () => ({
  isDesktopApp: false,
  resolveBackend: async () => ({ url: "http://test", token: "" }),
  restartBackend: async () => ({ url: "http://test", token: "" }),
  saveBackend: () => {},
  backendProgress: async () => null,
}));
vi.mock("./announce", () => ({ announce: vi.fn() }));

import { announce } from "./announce";
import { useStore } from "./store";

const task = (id: string, status: string): Task => ({ id, title: id, status } as Task);
const event = (seq: number, type: string, data: Record<string, unknown>): TaskEvent => ({ seq, type, ts: "2026-01-01T00:00:00Z", data });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const statusOf = (id: string) => useStore.getState().tasks.find((t) => t.id === id)?.status;

describe("the task list between two polls", () => {
  beforeEach(async () => {
    backend.tasks = [task("a", "running")];
    backend.streams.clear();
    await useStore.getState().setBackend({ url: "http://test", token: "" } as never);
    await settle();
    backend.lists = 0;
    vi.mocked(announce).mockClear();
  });

  it("reads the list again as soon as a task's stream reports another status", async () => {
    expect(statusOf("a")).toBe("running");
    backend.tasks = [task("a", "waiting_for_user")];
    backend.streams.get("a")!.onEvent(event(1, "task_status", { status: "waiting_for_user" }));
    await settle();
    expect(backend.lists).toBe(1);
    expect(statusOf("a")).toBe("waiting_for_user");
    // The notice for "waiting on you" compares two readings of the list, so it is sent now too.
    expect(vi.mocked(announce).mock.calls.at(-1)![0]![0].status).toBe("running");
    expect(vi.mocked(announce).mock.calls.at(-1)![1][0].status).toBe("waiting_for_user");
  });

  it("does not read the list for events that change no status", async () => {
    backend.streams.get("a")!.onEvent(event(1, "task_status", { status: "running" }));
    backend.streams.get("a")!.onEvent(event(2, "agent_start", { agent: "PLAN_ATLAS", display_name: "Atlas", model: "m" }));
    await settle();
    expect(backend.lists).toBe(0);
  });

  it("does not call a new task queued once the backend has it running", async () => {
    await useStore.getState().createTask({ prompt: "x", mode: "coding", plan_only: true } as never);
    await settle();
    expect(statusOf("new")).toBe("running");
  });
});

import { create } from "zustand";
import { ApiClient, ApiError, OfflineError, type NewTask } from "../api/client";
import { TaskStream, type StreamState } from "../api/stream";
import { resolveBackend, saveBackend } from "../platform";
import type { Backend, Meta, ModelInfo, Task } from "../types";
import { applyEvent, emptyTimeline, type Timeline } from "./timeline";

export type Connection = "connecting" | "ok" | "offline" | "unauthorized";

const POLL_MS = 2000;
const RECENT_KEY = "matAgent.recentFolders";

interface State {
  backend: Backend | null;
  api: ApiClient | null;
  connection: Connection;
  meta: Meta | null;
  model: ModelInfo | null;
  tasks: Task[];
  /** Task being viewed; null shows the new-task screen. */
  selected: string | null;
  timelines: Record<string, Timeline>;
  streamStates: Record<string, StreamState>;
  recentFolders: string[];

  init: () => Promise<void>;
  setBackend: (backend: Backend) => Promise<void>;
  refresh: () => Promise<void>;
  refreshModel: () => Promise<void>;
  select: (id: string | null) => void;
  createTask: (task: NewTask) => Promise<void>;
  reply: (id: string, content: string) => Promise<void>;
  cancel: (id: string) => Promise<void>;
}

// Streams live outside the store: they are connections, not state to render.
const streams = new Map<string, TaskStream>();
let poller: ReturnType<typeof setInterval> | null = null;

function loadRecent(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

export const useStore = create<State>((set, get) => {
  const follow = (id: string) => {
    if (streams.has(id)) return;
    const { backend, timelines } = get();
    if (!backend) return;
    const timeline = timelines[id] ?? emptyTimeline();
    if (!timelines[id]) set((s) => ({ timelines: { ...s.timelines, [id]: timeline } }));
    const stream = new TaskStream({
      backend,
      taskId: id,
      after: timeline.lastSeq,
      onEvent: (event) =>
        set((s) => ({
          timelines: { ...s.timelines, [id]: applyEvent(s.timelines[id] ?? emptyTimeline(), event) },
        })),
      onState: (state) => {
        set((s) => ({ streamStates: { ...s.streamStates, [id]: state } }));
        if (state === "ended") {
          streams.delete(id);
          void get().refresh();
        }
        if (state === "unauthorized") set({ connection: "unauthorized" });
      },
    });
    streams.set(id, stream);
    stream.start();
  };

  const connect = async (backend: Backend) => {
    for (const stream of streams.values()) stream.close();
    streams.clear();
    set({
      backend, api: new ApiClient(backend), connection: "connecting",
      meta: null, model: null, tasks: [], selected: null, timelines: {}, streamStates: {},
    });
    try {
      set({ meta: await get().api!.meta() });
    } catch {
      /* refresh() below reports the connection state */
    }
    await get().refresh();
    void get().refreshModel();
    // Return to the task named in the address, e.g. after a reload.
    const fromHash = location.hash.match(/^#\/task\/([\w-]+)$/)?.[1];
    if (fromHash && get().tasks.some((t) => t.id === fromHash)) get().select(fromHash);
  };

  return {
    backend: null,
    api: null,
    connection: "connecting",
    meta: null,
    model: null,
    tasks: [],
    selected: null,
    timelines: {},
    streamStates: {},
    recentFolders: loadRecent(),

    init: async () => {
      await connect(await resolveBackend());
      if (poller) clearInterval(poller);
      poller = setInterval(() => void get().refresh(), POLL_MS);
    },

    setBackend: async (backend) => {
      saveBackend(backend);
      await connect(await resolveBackend());
    },

    refresh: async () => {
      const { api } = get();
      if (!api) return;
      try {
        const tasks = await api.listTasks();
        const wasDown = get().connection !== "ok";
        set({ tasks, connection: "ok" });
        if (wasDown) {
          if (!get().meta) set({ meta: await api.meta() });
          void get().refreshModel();
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) set({ connection: "unauthorized" });
        else if (error instanceof OfflineError) set({ connection: "offline" });
      }
    },

    refreshModel: async () => {
      try {
        set({ model: await get().api!.models() });
      } catch {
        /* the picker simply stays empty */
      }
    },

    select: (id) => {
      set({ selected: id });
      const hash = id ? `#/task/${id}` : "#/";
      if (location.hash !== hash) history.replaceState(null, "", hash);
      if (id) follow(id);
    },

    createTask: async (task) => {
      const created = await get().api!.createTask(task);
      if (task.execution_path) {
        const recentFolders = [
          task.execution_path,
          ...get().recentFolders.filter((p) => p !== task.execution_path),
        ].slice(0, 6);
        localStorage.setItem(RECENT_KEY, JSON.stringify(recentFolders));
        set({ recentFolders });
      }
      set((s) => ({ tasks: [created, ...s.tasks] }));
      get().select(created.id);
    },

    reply: async (id, content) => {
      await get().api!.reply(id, content);
      await get().refresh();
    },

    cancel: async (id) => {
      await get().api!.cancel(id);
      await get().refresh();
    },
  };
});

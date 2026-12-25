import { create } from "zustand";
import { ApiClient, ApiError, OfflineError, type NewTask } from "../api/client";
import { TaskStream, type StreamState } from "../api/stream";
import { backendProgress, isDesktopApp, resolveBackend, restartBackend, saveBackend } from "../platform";
import { announce } from "./announce";
import { batch, type Batch } from "./batch";
import type {
  Backend, ChangedFile, Meta, ModelInfo, ReplyAnswer, SetupStatus, StartupProgress, Task, TaskEvent,
} from "../types";
import { isActive } from "../types";
import { applyEvents, emptyTimeline, type Timeline } from "./timeline";

/** "failed": the desktop shell could not start the backend at all. */
export type Connection = "connecting" | "ok" | "offline" | "unauthorized" | "failed";

const POLL_MS = 2000;
const RECENT_KEY = "matAgent.recentFolders";
const TABS_KEY = "matAgent.tabs";
const LAYOUT_KEY = "matAgent.layout";
const COLLAPSED_KEY = "matAgent.collapsedProjects";

export interface Layout {
  /** Width of the task list, in pixels. */
  sidebar: number;
  /** Width of the changes panel, in pixels. */
  review: number;
  reviewOpen: boolean;
  /** Whether the task list is shown beside the conversation (wide windows). */
  sidebarOpen: boolean;
}
export const LAYOUT_LIMITS = { sidebar: [200, 420], review: [320, 760] } as const;
const DEFAULT_LAYOUT: Layout = { sidebar: 248, review: 460, reviewOpen: true, sidebarOpen: true };

function clamp(value: number, [min, max]: readonly [number, number]): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function loadJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

/** The projects folded shut in the task list, by folder path ("" is the group with no folder). */
function loadCollapsed(): string[] {
  const saved = loadJson(COLLAPSED_KEY);
  return Array.isArray(saved) ? saved.filter((path): path is string => typeof path === "string") : [];
}

function loadLayout(): Layout {
  const saved = loadJson(LAYOUT_KEY) as Partial<Layout> | null;
  return {
    sidebar: clamp(Number(saved?.sidebar) || DEFAULT_LAYOUT.sidebar, LAYOUT_LIMITS.sidebar),
    review: clamp(Number(saved?.review) || DEFAULT_LAYOUT.review, LAYOUT_LIMITS.review),
    reviewOpen: saved?.reviewOpen ?? DEFAULT_LAYOUT.reviewOpen,
    sidebarOpen: saved?.sidebarOpen ?? DEFAULT_LAYOUT.sidebarOpen,
  };
}

function loadTabs(): string[] {
  const saved = loadJson(TABS_KEY);
  return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
}

interface State {
  backend: Backend | null;
  api: ApiClient | null;
  connection: Connection;
  /** Why the desktop shell could not start the backend. */
  startupError: string;
  /** Desktop app: how far starting the backend has got. */
  startup: StartupProgress | null;
  /** Whether a model is available to run tasks; null until known. */
  setup: SetupStatus | null;
  meta: Meta | null;
  model: ModelInfo | null;
  tasks: Task[];
  /** Task being viewed; null shows the new-task screen. */
  selected: string | null;
  /** Tasks open as tabs, in tab order. */
  tabs: string[];
  layout: Layout;
  /** Projects whose tasks are hidden in the list, by folder path. */
  collapsedProjects: string[];
  toggleProject: (path: string) => void;
  /** Changed files per isolated task, as last fetched. */
  changes: Record<string, ChangedFile[]>;
  /** A changed file the task page asked the changes panel to show. */
  pickedFile: { task: string; path: string } | null;
  timelines: Record<string, Timeline>;
  streamStates: Record<string, StreamState>;
  recentFolders: string[];
  /** The folder typed on the new-task screen, so the top bar can describe it. */
  composeFolder: string;

  init: () => Promise<void>;
  /** Desktop app: start the backend again after a failed start. */
  restart: () => Promise<void>;
  setBackend: (backend: Backend) => Promise<void>;
  refresh: () => Promise<void>;
  refreshModel: () => Promise<void>;
  refreshSetup: () => Promise<void>;
  select: (id: string | null) => void;
  closeTab: (id: string) => void;
  setLayout: (patch: Partial<Layout>) => void;
  setComposeFolder: (path: string) => void;
  loadChanges: (id: string) => Promise<void>;
  /** Open the changes panel on one file of a task. */
  openFile: (task: string, path: string) => void;
  /** Merge the task's changes back ("merge") or leave them on its branch ("keep"). */
  accept: (id: string, mode: "merge" | "keep") => Promise<void>;
  discard: (id: string) => Promise<void>;
  createTask: (task: NewTask) => Promise<void>;
  reply: (id: string, content: string, answers?: ReplyAnswer[]) => Promise<void>;
  cancel: (id: string) => Promise<void>;
}

// Streams live outside the store: they are connections, not state to render.
const streams = new Map<string, TaskStream>();
const batches = new Map<string, Batch<TaskEvent>>();
let poller: ReturnType<typeof setInterval> | null = null;

function loadRecent(): string[] {
  const saved = loadJson(RECENT_KEY);
  return Array.isArray(saved) ? saved.filter((p) => typeof p === "string") : [];
}

/** False until the task list has been read once from the current backend. */
let listed = false;

export const useStore = create<State>((set, get) => {
  const follow = (id: string) => {
    if (streams.has(id)) return;
    const { backend, timelines } = get();
    if (!backend) return;
    const timeline = timelines[id] ?? emptyTimeline();
    if (!timelines[id]) set((s) => ({ timelines: { ...s.timelines, [id]: timeline } }));
    // Text is applied a few times a second, everything else at once.
    const incoming = batch<TaskEvent>(
      (events) => {
        set((s) => ({
          timelines: { ...s.timelines, [id]: applyEvents(s.timelines[id] ?? emptyTimeline(), events) },
        }));
        // The stream has a change of status before the list does: read the
        // list now rather than at the next poll, or the list, the status bar
        // and the notice for "waiting on you" run up to two seconds behind.
        const status = get().timelines[id]?.status;
        const listed = get().tasks.find((task) => task.id === id)?.status;
        if (status && listed && status !== listed) void get().refresh();
      },
      (event) => event.type === "token",
    );
    batches.set(id, incoming);
    const stream = new TaskStream({
      backend,
      taskId: id,
      after: timeline.lastSeq,
      finished: timeline.status !== null && !isActive(timeline.status),
      onEvent: (event) => incoming.push(event),
      onState: (state) => {
        incoming.flush();
        set((s) => ({ streamStates: { ...s.streamStates, [id]: state } }));
        if (state === "ended") {
          streams.delete(id);
          batches.delete(id);
          void get().refresh();
        }
        if (state === "unauthorized") set({ connection: "unauthorized" });
      },
    });
    streams.set(id, stream);
    stream.start();
  };

  const setTabs = (tabs: string[]) => {
    localStorage.setItem(TABS_KEY, JSON.stringify(tabs));
    set({ tabs });
  };

  const replaceTask = (task: Task) =>
    set((s) => ({ tasks: s.tasks.map((t) => (t.id === task.id ? task : t)) }));

  /** Fetch events recorded after a task's stream ended, such as the outcome of a review. */
  const catchUp = async (id: string) => {
    const timeline = get().timelines[id];
    if (!timeline) return;
    try {
      const events = await get().api!.events(id, timeline.lastSeq);
      set((s) => ({
        timelines: { ...s.timelines, [id]: applyEvents(s.timelines[id] ?? timeline, events) },
      }));
    } catch {
      /* the note appears the next time the task is opened */
    }
  };

  const connect = async (backend: Backend) => {
    for (const stream of streams.values()) stream.close();
    streams.clear();
    for (const waiting of batches.values()) waiting.cancel();
    batches.clear();
    listed = false;
    set({
      backend, api: new ApiClient(backend), connection: "connecting",
      meta: null, model: null, tasks: [], selected: null, timelines: {}, streamStates: {},
      changes: {}, pickedFile: null, setup: null,
    });
    try {
      set({ meta: await get().api!.meta() });
    } catch {
      /* refresh() below reports the connection state */
    }
    await get().refresh();
    void get().refreshModel();
    void get().refreshSetup();
    if (get().connection === "ok") {
      // Tabs for tasks this backend no longer has are dropped.
      const known = new Set(get().tasks.map((t) => t.id));
      setTabs(get().tabs.filter((id) => known.has(id)));
    }
    // Return to the task named in the address, e.g. after a reload.
    const fromHash = location.hash.match(/^#\/task\/([\w-]+)$/)?.[1];
    if (fromHash && get().tasks.some((t) => t.id === fromHash)) get().select(fromHash);
  };

  const open = async (locate: () => Promise<Backend>) => {
    if (poller) clearInterval(poller);
    poller = null;
    set({ connection: "connecting", startupError: "", startup: null });
    // A first start installs Python and the libraries; say so while it runs.
    const watch = isDesktopApp
      ? setInterval(() => void backendProgress().then((startup) => startup && set({ startup })), 500)
      : null;
    let backend: Backend;
    try {
      backend = await locate();
    } catch (error) {
      set({ connection: "failed", startupError: error instanceof Error ? error.message : String(error) });
      return;
    } finally {
      if (watch) clearInterval(watch);
      set({ startup: null });
    }
    await connect(backend);
    poller = setInterval(() => void get().refresh(), POLL_MS);
  };

  return {
    backend: null,
    api: null,
    connection: "connecting",
    startupError: "",
    startup: null,
    setup: null,
    meta: null,
    model: null,
    tasks: [],
    selected: null,
    timelines: {},
    streamStates: {},
    recentFolders: loadRecent(),
    composeFolder: loadRecent()[0] ?? "",
    tabs: loadTabs(),
    layout: loadLayout(),
    collapsedProjects: loadCollapsed(),
    toggleProject: (path) => {
      const now = get().collapsedProjects;
      const collapsedProjects = now.includes(path) ? now.filter((p) => p !== path) : [...now, path];
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsedProjects));
      set({ collapsedProjects });
    },
    changes: {},
    pickedFile: null,

    init: async () => {
      await open(resolveBackend);
    },

    restart: async () => {
      await open(restartBackend);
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
        announce(listed ? get().tasks : null, tasks, get().selected);
        listed = true;
        set({ tasks, connection: "ok" });
        // Following every active task lets the list say which agent is at work.
        for (const task of tasks) if (isActive(task.status)) follow(task.id);
        if (wasDown) {
          if (!get().meta) set({ meta: await api.meta() });
          void get().refreshModel();
          void get().refreshSetup();
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) set({ connection: "unauthorized" });
        else if (error instanceof OfflineError) set({ connection: "offline" });
      }
    },

    refreshSetup: async () => {
      try {
        set({ setup: await get().api!.setupStatus() });
      } catch {
        /* an older backend has no such endpoint; say nothing */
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
      if (id) {
        if (!get().tabs.includes(id)) setTabs([...get().tabs, id]);
        follow(id);
      }
    },

    closeTab: (id) => {
      const { tabs, selected } = get();
      const index = tabs.indexOf(id);
      if (index < 0) return;
      const rest = tabs.filter((t) => t !== id);
      setTabs(rest);
      // Closing the tab in view moves to its neighbour, like a browser.
      if (selected === id) get().select(rest[Math.min(index, rest.length - 1)] ?? null);
    },

    setLayout: (patch) => {
      const next = { ...get().layout, ...patch };
      const layout: Layout = {
        sidebar: clamp(next.sidebar, LAYOUT_LIMITS.sidebar),
        review: clamp(next.review, LAYOUT_LIMITS.review),
        reviewOpen: next.reviewOpen,
        sidebarOpen: next.sidebarOpen,
      };
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
      set({ layout });
    },

    setComposeFolder: (composeFolder) => set({ composeFolder }),

    openFile: (task, path) => {
      set({ pickedFile: { task, path } });
      get().setLayout({ reviewOpen: true });
    },

    loadChanges: async (id) => {
      const files = await get().api!.changes(id);
      set((s) => ({ changes: { ...s.changes, [id]: files } }));
    },

    accept: async (id, mode) => {
      replaceTask(await get().api!.accept(id, mode));
      await catchUp(id);
    },

    discard: async (id) => {
      replaceTask(await get().api!.discard(id));
      await catchUp(id);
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
      // The answer was written before the task took its run slot, so it says
      // "queued". Read the list again now rather than at the next poll, or the
      // list and the status bar call a task that is at work queued for two seconds.
      void get().refresh();
    },

    reply: async (id, content, answers) => {
      await get().api!.reply(id, content, answers);
      await get().refresh();
    },

    cancel: async (id) => {
      await get().api!.cancel(id);
      await get().refresh();
    },
  };
});

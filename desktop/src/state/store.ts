import { create } from "zustand";
import { ApiClient, ApiError, OfflineError, type NewProject, type NewTask } from "../api/client";
import { TaskStream, type StreamState } from "../api/stream";
import { backendProgress, isDesktopApp, resolveBackend, restartBackend, saveBackend } from "../platform";
import { announce } from "./announce";
import { batch, type Batch } from "./batch";
import type {
  Backend, ChangedFile, Discussion, DiscussionSummary, Meta, ModelInfo, Project, ReplyAnswer, SetupStatus,
  StartupProgress, Task, TaskEvent,
  DiscussionPlan,
} from "../types";
import { analysisRunning, isActive } from "../types";
import { applyEvents, emptyTimeline, type Timeline } from "./timeline";
import { pageProject, parseHash, parseTab, tabKey, viewHash, viewOf, type Page, type ProjectPage, type View } from "./views";
import { setMentionedNames, type TeamChanges } from "./team";

/** "failed": the desktop shell could not start the backend at all. */
export type Connection = "connecting" | "ok" | "offline" | "unauthorized" | "failed";

const POLL_MS = 2000;
/** How often a project is asked how far its analysis has got, and a discussion whether its reply has come. */
const ANALYSIS_POLL_MS = 1500;
const REPLY_POLL_MS = 1000;
/** A question that keeps failing is asked less and less often, but never less often than this. */
const WATCH_MAX_MS = 8000;
/** Every this many readings of the task list, the projects are read again too (their counts move). */
const PROJECTS_EVERY = 5;
const RECENT_KEY = "matAgent.recentFolders";
const COMPOSE_KEY = "matAgent.composeFolder";
const TABS_KEY = "matAgent.tabs";
const LAYOUT_KEY = "matAgent.layout";
const COLLAPSED_KEY = "matAgent.collapsedProjects";
const SECTIONS_KEY = "matAgent.collapsedSections";

/** The two lists under a project that fold on their own. */
export type ProjectSection = "discussions" | "tasks";
export const sectionKey = (path: string, section: ProjectSection) => `${path}\n${section}`;

export interface Layout {
  /** Width of the task list, in pixels. */
  sidebar: number;
  /** Width of the changes panel, in pixels. */
  review: number;
  reviewOpen: boolean;
  /** Whether the task list is shown beside the conversation (wide windows). */
  sidebarOpen: boolean;
  /** Which list the side panel holds: the projects and their tasks, or the chats that belong to no project. */
  panel: SidePanel;
}
export type SidePanel = "tasks" | "chats";
export const LAYOUT_LIMITS = { sidebar: [200, 420], review: [320, 760] } as const;
const DEFAULT_LAYOUT: Layout = { sidebar: 248, review: 460, reviewOpen: false, sidebarOpen: true, panel: "tasks" };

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

function loadSections(): string[] {
  const saved = loadJson(SECTIONS_KEY);
  return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : [];
}

function loadLayout(): Layout {
  const saved = loadJson(LAYOUT_KEY) as (Partial<Layout> & { changesOpen?: boolean }) | null;
  return {
    sidebar: clamp(Number(saved?.sidebar) || DEFAULT_LAYOUT.sidebar, LAYOUT_LIMITS.sidebar),
    review: clamp(Number(saved?.review) || DEFAULT_LAYOUT.review, LAYOUT_LIMITS.review),
    // Under a new name: "reviewOpen" was saved as open for everyone, back when the page needed the code beside it.
    reviewOpen: saved?.changesOpen ?? DEFAULT_LAYOUT.reviewOpen,
    sidebarOpen: saved?.sidebarOpen ?? DEFAULT_LAYOUT.sidebarOpen,
    panel: saved?.panel === "chats" ? "chats" : DEFAULT_LAYOUT.panel,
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
  /** What the user changed about the agents; null until read, or when the backend cannot say. */
  team: TeamChanges | null;
  meta: Meta | null;
  model: ModelInfo | null;
  tasks: Task[];
  /** Projects the backend knows; empty on a backend from before projects. */
  projects: Project[];
  /** Every discussion, most recently updated first: the projects' and the chats that belong to none. */
  discussions: DiscussionSummary[];
  /** Discussions that have been opened, in full. */
  threads: Record<string, Discussion>;
  /** Task being viewed; null shows the new-task screen, or `page` when that is set. */
  selected: string | null;
  /** A project page or a discussion in view, in place of a task. */
  page: Page | null;
  /** What is open as tabs, in tab order: task ids, and the keys of pages (see views.ts). */
  tabs: string[];
  layout: Layout;
  /** Projects whose tasks are hidden in the list, by folder path. */
  collapsedProjects: string[];
  toggleProject: (path: string) => void;
  /** Lists folded inside a project (see sectionKey). */
  collapsedSections: string[];
  toggleSection: (path: string, section: ProjectSection) => void;
  /** Whether the dialog that adds a project is open. */
  importOpen: boolean;
  /** The chat a project is being added for, so that its plan can be built there; null otherwise. */
  importFor: string | null;
  setImportOpen: (open: boolean, forChat?: string) => void;
  /** The project picked for a chat's plan, by chat. */
  planProjects: Record<string, string>;
  setPlanProject: (chat: string, project: string) => void;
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
  refreshTeam: () => Promise<void>;
  setTeam: (team: TeamChanges) => void;
  select: (id: string | null) => void;
  /** Go to any view: a task, the new-task form, a project page, a discussion. */
  show: (view: View) => void;
  openProject: (id: string, page: ProjectPage) => void;
  openDiscussion: (id: string) => void;
  /** Read the projects and their discussions again. */
  refreshProjects: () => Promise<void>;
  /** Read one project again, e.g. after its rules changed. */
  refreshProject: (id: string) => Promise<void>;
  importProject: (project: NewProject) => Promise<Project>;
  /** Have Carma Doc read the project (again). */
  analyze: (id: string) => Promise<void>;
  loadDiscussion: (id: string) => Promise<void>;
  /** Start a discussion with its first message, and open it. */
  startDiscussion: (project: string, content: string) => Promise<void>;
  /** Say something in a discussion; with `team` the whole team answers instead of one agent. */
  sendMessage: (id: string, content: string, team?: boolean) => Promise<void>;
  /** Start a chat that belongs to no project with its first message, and open it. */
  startChat: (content: string) => Promise<void>;
  /**
   * Start the task that carries out a discussion's plan, and open it. A chat
   * that belongs to no project is carried out in the `project` named.
   */
  implementPlan: (id: string, project?: string) => Promise<void>;
  /** Build a plan kept among a project's artifacts, in a new task, and show that task. */
  buildPlan: (project: string, artifact: string) => Promise<void>;
  /** Delete a discussion or a chat, and close its tab. */
  deleteDiscussion: (id: string) => Promise<void>;
  /** Take a project off Carma's list with everything kept about it; its folder is untouched. */
  removeProject: (id: string, discard?: boolean) => Promise<void>;
  /** A rail button: show that list, or hide the side panel when it is the one already shown. */
  togglePanel: (panel: SidePanel) => void;
  closeTab: (id: string) => void;
  setLayout: (patch: Partial<Layout>) => void;
  setComposeFolder: (path: string) => void;
  /**
   * The new-task form. Started while a project is in view (one of its pages,
   * discussions or tasks), it is already in that project's folder.
   */
  /** Opens the new-task form, for one project or else for the one in view. */
  newTask: (project?: string) => void;
  /** Whether something is written in the new-task form: its folder is then left alone. */
  composing: boolean;
  setComposing: (composing: boolean) => void;
  /** Goes up each time the backend is reached again after being away: what failed meanwhile is read again. */
  reconnects: number;
  /** What has been typed and not sent, by where: a discussion's id, or the key of a form that starts one. */
  drafts: Record<string, string>;
  setDraft: (key: string, text: string) => void;
  /** The plan last kept in Artifacts, by discussion, as `planKey` gives it: a changed plan can be kept again. */
  savedPlans: Record<string, string>;
  /** Keep a discussion's plan in its project's Artifacts. */
  savePlan: (id: string) => Promise<void>;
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
/** What a plan says, as one string: two plans with the same one need not be kept twice. */
export function planKey(plan: DiscussionPlan): string {
  return plan.markdown || JSON.stringify([plan.title, plan.steps, plan.files]);
}

/** One watch per project being analysed ("p:<id>") or discussion awaiting its reply ("d:<id>"). */
const watches = new Map<string, { timer: ReturnType<typeof setTimeout> | null }>();
const unwatch = (key: string) => {
  const entry = watches.get(key);
  if (entry?.timer) clearTimeout(entry.timer);
  watches.delete(key);
};
/** False once the backend has said it has no projects (an older one): it is not asked again. */
let projectsSupported = true;
let readings = 0;

function loadRecent(): string[] {
  const saved = loadJson(RECENT_KEY);
  return Array.isArray(saved) ? saved.filter((p) => typeof p === "string") : [];
}

/** The folder a new task starts in: the project last worked in, over restarts too. */
function loadComposeFolder(): string {
  const saved = loadJson(COMPOSE_KEY);
  return typeof saved === "string" && saved ? saved : (loadRecent()[0] ?? "");
}

/** False until the task list has been read once from the current backend. */
let listed = false;

export const useStore = create<State>((set, get) => {
  /** The next new task belongs to this project, as the top bar says while the form is in view. */
  const composeIn = (root: string | undefined) => {
    if (!root) return;
    localStorage.setItem(COMPOSE_KEY, JSON.stringify(root));
    if (get().composeFolder !== root) set({ composeFolder: root });
  };
  /** The folder of the project the window is on, if it is on one. */
  const rootInView = () => {
    const s = get();
    const here = pageProject(s) ?? s.tasks.find((task) => task.id === s.selected)?.project_id ?? null;
    return s.projects.find((p) => p.id === here)?.root;
  };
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
          // A finished task may have left artifacts, and used rules.
          void get().refreshProjects();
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

  /**
   * Keep asking about something until `ask` says it is settled; one question
   * at a time per key. A question that fails (the backend restarting, one
   * dropped request) is asked again, a little later each time: giving up
   * would leave a page waiting for an answer nobody is fetching. Only a
   * thing that is gone (404) ends the watch.
   */
  const watch = (key: string, everyMs: number, ask: () => Promise<boolean>) => {
    if (watches.has(key)) return;
    const entry: { timer: ReturnType<typeof setTimeout> | null } = { timer: null };
    let failures = 0;
    const next = () => {
      entry.timer = setTimeout(async () => {
        let done: boolean;
        try {
          done = await ask();
          failures = 0;
        } catch (error) {
          failures += 1;
          done = error instanceof ApiError && error.status === 404;
        }
        if (watches.get(key) !== entry) return; // unwatched while the question was on its way
        if (done) unwatch(key);
        else next();
      }, Math.min(everyMs * 2 ** Math.min(failures, 3), WATCH_MAX_MS));
    };
    watches.set(key, entry);
    next();
  };

  const putProject = (project: Project) => {
    set((s) => ({
      projects: s.projects.some((p) => p.id === project.id)
        ? s.projects.map((p) => (p.id === project.id ? project : p))
        : [project, ...s.projects],
    }));
    if (analysisRunning(project.analysis)) {
      watch(`p:${project.id}`, ANALYSIS_POLL_MS, async () => {
        const fresh = await get().api!.getProject(project.id);
        putProject(fresh);
        return !analysisRunning(fresh.analysis);
      });
    }
  };

  const putThread = (thread: Discussion) => {
    const { messages: _m, plan: _p, conventions: _c, pending_note: _n, error: _e, ...summary } = thread;
    set((s) => ({
      threads: { ...s.threads, [thread.id]: thread },
      // The one just written in comes first, as the backend lists them.
      discussions: [summary, ...s.discussions.filter((d) => d.id !== thread.id)]
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    }));
    if (thread.pending) {
      watch(`d:${thread.id}`, REPLY_POLL_MS, async () => {
        const fresh = await get().api!.getDiscussion(thread.id);
        // Deleted while the question was on its way: the answer does not bring it back.
        if (!get().discussions.some((d) => d.id === thread.id)) return true;
        putThread(fresh);
        return !fresh.pending;
      });
    }
  };

  /** Whether a view still names something this backend has. */
  const exists = (view: View): boolean => {
    const s = get();
    if (view.kind === "task") return s.tasks.some((t) => t.id === view.id);
    if (view.kind === "project") return s.projects.some((p) => p.id === view.id);
    if (view.kind === "discussion") return s.discussions.some((d) => d.id === view.id);
    if (view.kind === "newDiscussion") return view.project === null || s.projects.some((p) => p.id === view.project);
    return true;
  };

  /** Whether a view is a chat that belongs to no project, started or not. */
  const isChat = (view: View): boolean =>
    view.kind === "newChat" ||
    (view.kind === "discussion" && get().discussions.some((d) => d.id === view.id && d.project_id === null));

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
    for (const key of [...watches.keys()]) unwatch(key);
    listed = false;
    projectsSupported = true;
    readings = 0;
    set({
      backend, api: new ApiClient(backend), connection: "connecting",
      meta: null, model: null, tasks: [], selected: null, page: null, timelines: {}, streamStates: {},
      changes: {}, pickedFile: null, setup: null, team: null, projects: [], discussions: [], threads: {},
    });
    try {
      set({ meta: await get().api!.meta() });
    } catch {
      /* refresh() below reports the connection state */
    }
    await get().refresh();
    await get().refreshProjects();
    void get().refreshModel();
    void get().refreshSetup();
    void get().refreshTeam();
    if (get().connection === "ok") {
      // Tabs for tasks, projects and discussions this backend no longer has are dropped.
      setTabs(get().tabs.filter((key) => exists(parseTab(key))));
    }
    // Return to what the address names, e.g. after a reload.
    const fromHash = parseHash(location.hash);
    if (fromHash && exists(fromHash)) {
      get().show(fromHash);
      // A chat is listed in the chats panel: the side panel shows where the window is.
      if (isChat(fromHash)) get().setLayout({ panel: "chats" });
    }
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
    team: null,
    meta: null,
    model: null,
    tasks: [],
    projects: [],
    discussions: [],
    threads: {},
    selected: null,
    page: null,
    timelines: {},
    streamStates: {},
    recentFolders: loadRecent(),
    composeFolder: loadComposeFolder(),
    composing: false,
    setComposing: (composing) => set({ composing }),
    tabs: loadTabs(),
    layout: loadLayout(),
    collapsedProjects: loadCollapsed(),
    toggleProject: (path) => {
      const now = get().collapsedProjects;
      const collapsedProjects = now.includes(path) ? now.filter((p) => p !== path) : [...now, path];
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsedProjects));
      set({ collapsedProjects });
      // Opening a project beside an empty form is choosing where to work.
      const s = get();
      const opened = now.includes(path);
      if (opened && !s.selected && !s.page && !s.composing) composeIn(s.projects.find((p) => p.root === path)?.root);
    },
    collapsedSections: loadSections(),
    toggleSection: (path, section) => {
      const key = sectionKey(path, section);
      const now = get().collapsedSections;
      const collapsedSections = now.includes(key) ? now.filter((k) => k !== key) : [...now, key];
      localStorage.setItem(SECTIONS_KEY, JSON.stringify(collapsedSections));
      set({ collapsedSections });
    },
    importOpen: false,
    importFor: null,
    setImportOpen: (importOpen, forChat) => set({ importOpen, importFor: importOpen ? (forChat ?? null) : null }),
    planProjects: {},
    setPlanProject: (chat, project) => set({ planProjects: { ...get().planProjects, [chat]: project } }),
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
        // A task in a folder not seen before has made a project; and now and
        // then the projects are read again anyway, since their counts move.
        const known = get().projects;
        const unknown = tasks.some((t) => t.project_id && !known.some((p) => p.id === t.project_id));
        readings += 1;
        if (unknown || readings % PROJECTS_EVERY === 0) void get().refreshProjects();
        if (wasDown) {
          set((s) => ({ reconnects: s.reconnects + 1 }));
          if (!get().meta) set({ meta: await api.meta() });
          void get().refreshModel();
          void get().refreshSetup();
          void get().refreshTeam();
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

    refreshTeam: async () => {
      try {
        get().setTeam(await get().api!.team());
      } catch {
        /* an older backend has no such endpoint; the settings say so */
      }
    },

    setTeam: (team) => {
      setMentionedNames(team);
      set({ team });
    },

    refreshModel: async () => {
      try {
        set({ model: await get().api!.models() });
      } catch {
        /* the picker simply stays empty */
      }
    },

    select: (id) => get().show(id ? { kind: "task", id } : { kind: "compose" }),

    show: (view) => {
      const task = view.kind === "task" ? view.id : null;
      set({ selected: task, page: view.kind === "task" || view.kind === "compose" ? null : view });
      const hash = viewHash(view);
      if (location.hash !== hash) history.replaceState(null, "", hash);
      const key = tabKey(view);
      if (key && !get().tabs.includes(key)) setTabs([...get().tabs, key]);
      if (task) follow(task);
      if (view.kind === "discussion") void get().loadDiscussion(view.id).catch(() => {});
      if (view.kind !== "compose") composeIn(rootInView());
    },

    openProject: (id, page) => get().show({ kind: "project", id, page }),
    openDiscussion: (id) => get().show({ kind: "discussion", id }),

    refreshProjects: async () => {
      const { api } = get();
      if (!api || !projectsSupported) return;
      try {
        const [projects, discussions] = await Promise.all([api.listProjects(), api.listDiscussions()]);
        set({ projects, discussions });
        for (const project of projects) if (analysisRunning(project.analysis)) putProject(project);
        // A reply that is still being written is followed only where it is read. One
        // the page still waits for, though the list says it has come, is read again too.
        for (const d of discussions) {
          const open = get().threads[d.id];
          if (open && (d.pending || open.pending)) void get().loadDiscussion(d.id).catch(() => {});
        }
      } catch (error) {
        // A backend from before projects: the list works as it did, by folder.
        if (error instanceof ApiError && (error.status === 404 || error.status === 405)) projectsSupported = false;
      }
    },

    refreshProject: async (id) => {
      try {
        putProject(await get().api!.getProject(id));
      } catch {
        /* the next reading of the list brings it */
      }
    },

    importProject: async (project) => {
      const created = await get().api!.createProject(project);
      putProject(created);
      return created;
    },

    analyze: async (id) => {
      putProject(await get().api!.analyzeProject(id));
    },

    loadDiscussion: async (id) => {
      putThread(await get().api!.getDiscussion(id));
    },

    startDiscussion: async (project, content) => {
      const thread = await get().api!.createDiscussion(project, content);
      putThread(thread);
      get().openDiscussion(thread.id);
      void get().refreshProject(project);
    },

    sendMessage: async (id, content, team = false) => {
      putThread(await get().api!.postMessage(id, content, team));
    },

    startChat: async (content) => {
      const thread = await get().api!.createChat(content);
      putThread(thread);
      get().openDiscussion(thread.id);
    },

    implementPlan: async (id, project) => {
      const api = get().api!;
      const { task, discussion } = await (project ? api.implementDiscussion(id, project) : api.implementDiscussion(id));
      putThread(discussion);
      // Carrying a plan out keeps it in Artifacts too.
      if (discussion.plan) set((s) => ({ savedPlans: { ...s.savedPlans, [id]: planKey(discussion.plan!) } }));
      set((s) => ({ tasks: [task, ...s.tasks.filter((t) => t.id !== task.id)] }));
      get().select(task.id);
      // Its conventions are now suggested rules, and its plan an artifact, in
      // its own project or in the one a free chat was carried out in.
      const where = discussion.project_id ?? project ?? task.project_id;
      if (where) void get().refreshProject(where);
    },

    buildPlan: async (project, artifact) => {
      const task = await get().api!.buildPlan(project, artifact);
      set((s) => ({ tasks: [task, ...s.tasks.filter((t) => t.id !== task.id)] }));
      get().select(task.id);
      void get().refreshProject(project);
    },

    deleteDiscussion: async (id) => {
      const project = get().discussions.find((d) => d.id === id)?.project_id;
      await get().api!.deleteDiscussion(id);
      unwatch(`d:${id}`);
      const key = tabKey({ kind: "discussion", id })!;
      const { page } = get();
      if (get().tabs.includes(key)) get().closeTab(key);
      else if (page?.kind === "discussion" && page.id === id) get().show({ kind: "compose" });
      set((s) => {
        const { [id]: _gone, ...threads } = s.threads;
        const { [id]: _draft, ...drafts } = s.drafts;
        return { threads, drafts, discussions: s.discussions.filter((d) => d.id !== id) };
      });
      // The project's count of discussions is one fewer.
      if (project) void get().refreshProject(project);
    },

    removeProject: async (id, discard = false) => {
      const s = get();
      const root = s.projects.find((p) => p.id === id)?.root;
      await s.api!.deleteProject(id, discard);
      const tasks = get().tasks.filter((task) => task.project_id === id).map((task) => task.id);
      const talks = get().discussions.filter((d) => d.project_id === id).map((d) => d.id);
      unwatch(`p:${id}`);
      for (const talk of talks) unwatch(`d:${talk}`);
      for (const task of tasks) {
        streams.get(task)?.close();
        streams.delete(task);
        batches.get(task)?.cancel();
        batches.delete(task);
      }
      const without = <T,>(all: Record<string, T>, gone: string[]) =>
        Object.fromEntries(Object.entries(all).filter(([key]) => !gone.includes(key)));
      const inView = tabKey(viewOf(get()));
      const viewed = viewOf(get());
      set((now) => ({
        projects: now.projects.filter((p) => p.id !== id),
        tasks: now.tasks.filter((task) => !tasks.includes(task.id)),
        discussions: now.discussions.filter((d) => !talks.includes(d.id)),
        timelines: without(now.timelines, tasks),
        streamStates: without(now.streamStates, tasks),
        changes: without(now.changes, tasks),
        threads: without(now.threads, talks),
        drafts: without(now.drafts, [...tasks, ...talks]),
      }));
      const { tabs } = get();
      const rest = tabs.filter((key) => exists(parseTab(key)));
      setTabs(rest);
      // The next new task is not for the folder just removed.
      if (root) {
        const inside = (path: string) => path === root || path.startsWith(`${root}/`);
        const recentFolders = get().recentFolders.filter((path) => !inside(path));
        localStorage.setItem(RECENT_KEY, JSON.stringify(recentFolders));
        set({ recentFolders });
        if (inside(get().composeFolder)) {
          localStorage.removeItem(COMPOSE_KEY);
          set({ composeFolder: recentFolders[0] ?? "" });
        }
      }
      if (!exists(viewed)) {
        const next = rest[Math.min(Math.max(inView ? tabs.indexOf(inView) : 0, 0), rest.length - 1)];
        get().show(next ? parseTab(next) : { kind: "compose" });
      }
      // An answer that was already on its way may still have named what is gone.
      void get().refresh();
      void get().refreshProjects();
    },

    togglePanel: (panel) => {
      const { layout } = get();
      get().setLayout(layout.sidebarOpen && layout.panel === panel ? { sidebarOpen: false } : { sidebarOpen: true, panel });
    },

    closeTab: (key) => {
      const { tabs } = get();
      const index = tabs.indexOf(key);
      if (index < 0) return;
      const rest = tabs.filter((t) => t !== key);
      setTabs(rest);
      // Closing the tab in view moves to its neighbour, like a browser.
      if (tabKey(viewOf(get())) === key) {
        const next = rest[Math.min(index, rest.length - 1)];
        get().show(next ? parseTab(next) : { kind: "compose" });
      }
    },

    setLayout: (patch) => {
      const next = { ...get().layout, ...patch };
      const layout: Layout = {
        sidebar: clamp(next.sidebar, LAYOUT_LIMITS.sidebar),
        review: clamp(next.review, LAYOUT_LIMITS.review),
        reviewOpen: next.reviewOpen,
        sidebarOpen: next.sidebarOpen,
        panel: next.panel === "chats" ? "chats" : "tasks",
      };
      const { reviewOpen: changesOpen, ...rest } = layout;
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...rest, changesOpen }));
      set({ layout });
    },

    setComposeFolder: (composeFolder) => set({ composeFolder }),

    newTask: (project) => {
      composeIn(project ? get().projects.find((p) => p.id === project)?.root : rootInView());
      get().show({ kind: "compose" });
    },

    reconnects: 0,
    drafts: {},
    setDraft: (key, text) =>
      set((s) => {
        if ((s.drafts[key] ?? "") === text) return s;
        const { [key]: _old, ...rest } = s.drafts;
        return { drafts: text ? { ...rest, [key]: text } : rest };
      }),

    savedPlans: {},
    savePlan: async (id) => {
      const thread = get().threads[id];
      await get().api!.savePlan(id);
      if (thread?.plan) set((s) => ({ savedPlans: { ...s.savedPlans, [id]: planKey(thread.plan!) } }));
      if (thread?.project_id) void get().refreshProject(thread.project_id);
    },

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

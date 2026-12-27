// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, OfflineError, type ApiClient } from "../api/client";
import { makeDiscussion, makeProject, makeTask } from "../testing";
import type { AnalysisState, Discussion, Project } from "../types";
import { useStore } from "./store";

const running: AnalysisState = { status: "running", step: 2, total: 10, message: "", commit: null, finished_at: null, error: null };
const done: AnalysisState = { ...running, status: "done", step: 10, finished_at: "2026-01-02T00:00:00" };

describe("where the window is", () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, "", "#/");
    useStore.setState({
      backend: null, api: { getDiscussion: vi.fn(async () => makeDiscussion()) } as unknown as ApiClient,
      tasks: [makeTask({ id: "t1" }), makeTask({ id: "t2" })],
      projects: [makeProject({ id: "p1" })], discussions: [makeDiscussion({ id: "d1" })], threads: {},
      selected: null, page: null, tabs: [],
    });
  });

  it("opens a project's page in place of a task, with an address and a tab of its own", () => {
    useStore.getState().select("t1");
    useStore.getState().openProject("p1", "docs");
    let state = useStore.getState();
    expect(state.page).toEqual({ kind: "project", id: "p1", page: "docs" });
    // No task is in view while a page is: the changes panel and the token count go with the task.
    expect(state.selected).toBeNull();
    expect(location.hash).toBe("#/project/p1/docs");
    expect(state.tabs).toEqual(["t1", "project:p1:docs"]);
    expect(JSON.parse(localStorage.getItem("matAgent.tabs")!)).toEqual(["t1", "project:p1:docs"]);

    useStore.getState().select("t1");
    state = useStore.getState();
    expect(state.selected).toBe("t1");
    expect(state.page).toBeNull();
    expect(location.hash).toBe("#/task/t1");
    expect(state.tabs).toEqual(["t1", "project:p1:docs"]);
  });

  it("opens a discussion, reading it in full", async () => {
    useStore.getState().openDiscussion("d1");
    expect(useStore.getState().page).toEqual({ kind: "discussion", id: "d1" });
    expect(location.hash).toBe("#/discussion/d1");
    expect(useStore.getState().tabs).toEqual(["discussion:d1"]);
    await vi.waitFor(() => expect(useStore.getState().threads.d1).toBeDefined());
  });

  it("keeps a discussion not yet started out of the tabs, but gives it an address to reload to", () => {
    useStore.getState().show({ kind: "newDiscussion", project: "p1" });
    expect(useStore.getState().page).toEqual({ kind: "newDiscussion", project: "p1" });
    expect(useStore.getState().tabs).toEqual([]);
    expect(location.hash).toBe("#/project/p1/discussion/new");
  });

  it("keeps the new-task form on the project last worked in, also after a restart", () => {
    useStore.setState({
      projects: [makeProject({ id: "p1", root: "/work/shop" }), makeProject({ id: "p2", root: "/work/blog" })],
      composeFolder: "/elsewhere",
      tasks: [makeTask({ id: "t2", project_id: null })],
    });
    const { openProject, show, select } = useStore.getState();
    openProject("p2", "rules");
    show({ kind: "compose" });
    expect(useStore.getState().composeFolder).toBe("/work/blog");
    expect(JSON.parse(localStorage.getItem("matAgent.composeFolder")!)).toBe("/work/blog");
    // A task that belongs to no project says nothing about where the next one goes.
    select("t2");
    expect(useStore.getState().composeFolder).toBe("/work/blog");
  });

  it("starts a new task in the project it is asked for, not the one in view", () => {
    useStore.setState({
      projects: [makeProject({ id: "p1", root: "/work/shop" }), makeProject({ id: "p2", root: "/work/blog" })],
    });
    useStore.getState().openProject("p1", "docs");
    useStore.getState().newTask("p2");
    expect(useStore.getState().page).toBeNull();
    expect(useStore.getState().composeFolder).toBe("/work/blog");
  });

  it("moves an empty new-task form to the project opened in the list, and leaves one being written alone", () => {
    useStore.setState({
      projects: [makeProject({ id: "p1", root: "/work/shop" }), makeProject({ id: "p2", root: "/work/blog" })],
      collapsedProjects: ["/work/shop", "/work/blog"], composeFolder: "/elsewhere",
      selected: null, page: null, composing: false,
    });
    const { toggleProject, setComposing } = useStore.getState();
    toggleProject("/work/shop");
    expect(useStore.getState().composeFolder).toBe("/work/shop");
    // Folding it away again is not choosing another one.
    toggleProject("/work/shop");
    expect(useStore.getState().composeFolder).toBe("/work/shop");
    setComposing(true);
    toggleProject("/work/blog");
    expect(useStore.getState().composeFolder).toBe("/work/shop");
    setComposing(false);
  });

  it("starts a new task in the folder of the project in view, whichever of its pages that is", () => {
    const rooted = [makeProject({ id: "p1", root: "/work/shop" }), makeProject({ id: "p2", root: "/work/blog" })];
    useStore.setState({
      projects: rooted, composeFolder: "/elsewhere",
      discussions: [makeDiscussion({ id: "d1", project_id: "p2" })],
      tasks: [makeTask({ id: "t1", project_id: "p1" }), makeTask({ id: "t2", project_id: null })],
    });
    const from = (go: () => void) => {
      useStore.setState({ composeFolder: "/elsewhere" });
      go();
      useStore.getState().newTask();
      expect(useStore.getState().page).toBeNull();
      expect(useStore.getState().selected).toBeNull();
      return useStore.getState().composeFolder;
    };
    expect(from(() => useStore.getState().openProject("p1", "docs"))).toBe("/work/shop");
    expect(from(() => useStore.getState().openDiscussion("d1"))).toBe("/work/blog");
    expect(from(() => useStore.getState().show({ kind: "newDiscussion", project: "p2" }))).toBe("/work/blog");
    expect(from(() => useStore.getState().select("t1"))).toBe("/work/shop");
    // With no project in view the folder is left as it was.
    expect(from(() => useStore.getState().select("t2"))).toBe("/elsewhere");
    expect(from(() => useStore.getState().show({ kind: "newChat" }))).toBe("/elsewhere");
  });

  it("keeps what is typed and not sent, by where it was typed, and forgets it with the discussion", async () => {
    const deleteDiscussion = vi.fn(async () => null);
    useStore.setState({ api: { deleteDiscussion } as unknown as ApiClient, drafts: {} });
    useStore.getState().setDraft("d1", "half a thought");
    useStore.getState().setDraft("new:chat", "an idea");
    useStore.getState().setDraft("new:chat", "");
    expect(useStore.getState().drafts).toEqual({ d1: "half a thought" });
    await useStore.getState().deleteDiscussion("d1");
    expect(useStore.getState().drafts).toEqual({});
  });

  it("goes back to the new-task form", () => {
    useStore.getState().openProject("p1", "rules");
    useStore.getState().select(null);
    expect(useStore.getState().page).toBeNull();
    expect(useStore.getState().selected).toBeNull();
    expect(location.hash).toBe("#/");
  });

  it("moves to the neighbour when the tab in view is closed, whatever kind it is", () => {
    const { select, openProject, openDiscussion, closeTab } = useStore.getState();
    select("t1");
    openProject("p1", "rules");
    openDiscussion("d1");
    expect(useStore.getState().tabs).toEqual(["t1", "project:p1:rules", "discussion:d1"]);

    closeTab("discussion:d1");
    expect(useStore.getState().page).toEqual({ kind: "project", id: "p1", page: "rules" });

    // Closing a tab that is not in view leaves the view alone.
    closeTab("t1");
    expect(useStore.getState().page).toEqual({ kind: "project", id: "p1", page: "rules" });
    expect(useStore.getState().tabs).toEqual(["project:p1:rules"]);

    closeTab("project:p1:rules");
    expect(useStore.getState().page).toBeNull();
    expect(useStore.getState().selected).toBeNull();
    expect(location.hash).toBe("#/");
  });

  it("opens the form that starts a chat, with an address but no tab", () => {
    useStore.getState().show({ kind: "newChat" });
    expect(useStore.getState().page).toEqual({ kind: "newChat" });
    expect(location.hash).toBe("#/chat/new");
    expect(useStore.getState().tabs).toEqual([]);
  });

  it("shows a list from the rail, hides the panel when that list is pressed again, and remembers both", () => {
    const { togglePanel, setLayout } = useStore.getState();
    setLayout({ sidebarOpen: true, panel: "tasks" });
    const layout = () => useStore.getState().layout;
    const saved = () => JSON.parse(localStorage.getItem("matAgent.layout")!);

    togglePanel("chats");
    expect(layout()).toMatchObject({ sidebarOpen: true, panel: "chats" });
    expect(saved()).toMatchObject({ sidebarOpen: true, panel: "chats" });
    togglePanel("chats");
    expect(layout()).toMatchObject({ sidebarOpen: false, panel: "chats" });
    togglePanel("tasks");
    expect(layout()).toMatchObject({ sidebarOpen: true, panel: "tasks" });
    togglePanel("tasks");
    expect(layout()).toMatchObject({ sidebarOpen: false, panel: "tasks" });
    expect(saved()).toMatchObject({ sidebarOpen: false, panel: "tasks" });
  });

  it("starts a chat that belongs to no project and opens it", async () => {
    const chat = makeDiscussion({ id: "c1", project_id: null, title: "Tabs or spaces", updated_at: "2026-02-01T00:00:00" });
    const createChat = vi.fn(async () => chat);
    const getProject = vi.fn();
    useStore.setState({ api: { createChat, getDiscussion: vi.fn(async () => chat), getProject } as unknown as ApiClient });
    await useStore.getState().startChat("Tabs or spaces?");
    expect(createChat).toHaveBeenCalledWith("Tabs or spaces?");
    const state = useStore.getState();
    expect(state.page).toEqual({ kind: "discussion", id: "c1" });
    expect(state.discussions.map((d) => [d.id, d.project_id])).toEqual([["c1", null], ["d1", "p1"]]);
    expect(state.tabs).toEqual(["discussion:c1"]);
    expect(getProject).not.toHaveBeenCalled();
  });

  it("carries a chat's plan out in the project named, and reads that project again", async () => {
    const chat = makeDiscussion({ id: "c1", project_id: null, task_id: "t9" });
    const task = makeTask({ id: "t9", project_id: "p1", discussion_id: "c1" });
    const implementDiscussion = vi.fn(async () => ({ task, discussion: chat }));
    const getProject = vi.fn(async () => makeProject({ id: "p1" }));
    useStore.setState({ api: { implementDiscussion, getProject } as unknown as ApiClient });
    await useStore.getState().implementPlan("c1", "p1");
    expect(implementDiscussion).toHaveBeenCalledWith("c1", "p1");
    expect(useStore.getState().selected).toBe("t9");
    expect(useStore.getState().threads.c1.project_id).toBeNull();
    expect(getProject).toHaveBeenCalledWith("p1");
  });

  it("builds a kept plan in a new task, and shows that task", async () => {
    const buildPlan = vi.fn(async () => makeTask({ id: "t8", project_id: "p1" }));
    const getProject = vi.fn(async () => makeProject({ id: "p1" }));
    useStore.setState({ api: { buildPlan, getProject } as unknown as ApiClient });
    await useStore.getState().buildPlan("p1", "a1");
    expect(buildPlan).toHaveBeenCalledWith("p1", "a1");
    expect(useStore.getState().selected).toBe("t8");
    expect(useStore.getState().tasks[0].id).toBe("t8");
  });

  it("deletes a discussion: it leaves the list, its tab closes, and the window moves on", async () => {
    const deleteDiscussion = vi.fn(async () => null);
    const getProject = vi.fn(async () => makeProject({ id: "p1" }));
    const chat = makeDiscussion({ id: "c1", project_id: null });
    useStore.setState({
      api: { deleteDiscussion, getProject, getDiscussion: vi.fn(async () => chat) } as unknown as ApiClient,
      discussions: [chat, makeDiscussion({ id: "d1" })], threads: { c1: chat },
    });
    useStore.getState().select("t1");
    useStore.getState().openDiscussion("c1");
    expect(useStore.getState().tabs).toEqual(["t1", "discussion:c1"]);

    await useStore.getState().deleteDiscussion("c1");
    let state = useStore.getState();
    expect(deleteDiscussion).toHaveBeenCalledWith("c1");
    expect(state.discussions.map((d) => d.id)).toEqual(["d1"]);
    expect(state.threads.c1).toBeUndefined();
    expect(state.tabs).toEqual(["t1"]);
    // The neighbour takes its place.
    expect(state.selected).toBe("t1");
    expect(state.page).toBeNull();
    expect(getProject).not.toHaveBeenCalled();

    // A project's discussion that is not open: nothing moves, and the project's counts are read again.
    await useStore.getState().deleteDiscussion("d1");
    state = useStore.getState();
    expect(state.discussions).toEqual([]);
    expect(state.selected).toBe("t1");
    expect(getProject).toHaveBeenCalledWith("p1");
  });

  it("keeps a discussion when the backend refuses to delete it", async () => {
    const deleteDiscussion = vi.fn(async () => {
      throw new Error("no");
    });
    useStore.setState({ api: { deleteDiscussion } as unknown as ApiClient, tabs: ["discussion:d1"] });
    await expect(useStore.getState().deleteDiscussion("d1")).rejects.toThrow("no");
    expect(useStore.getState().discussions.map((d) => d.id)).toEqual(["d1"]);
    expect(useStore.getState().tabs).toEqual(["discussion:d1"]);
  });

  it("remembers which lists are folded, per project", () => {
    const { toggleSection } = useStore.getState();
    toggleSection("/work/shop", "discussions");
    toggleSection("/work/api", "tasks");
    expect(JSON.parse(localStorage.getItem("matAgent.collapsedSections")!)).toEqual(["/work/shop\ndiscussions", "/work/api\ntasks"]);
    toggleSection("/work/shop", "discussions");
    expect(useStore.getState().collapsedSections).toEqual(["/work/api\ntasks"]);
  });
});

describe("following what is under way", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useStore.setState({ backend: null, tasks: [], projects: [], discussions: [], threads: {}, selected: null, page: null, tabs: [] });
  });
  afterEach(() => vi.useRealTimers());

  it("asks about a project while it is being read, and stops when it is done", async () => {
    const getProject = vi.fn(async () => makeProject({ id: "p1", analysis: { ...running, step: 5 } }));
    const createProject = vi.fn(async () => makeProject({ id: "p1", analysis: running }));
    useStore.setState({ api: { getProject, createProject } as unknown as ApiClient });

    const created = await useStore.getState().importProject({ source: "local", path: "/work/shop", analyze: true });
    expect(created.id).toBe("p1");
    expect(useStore.getState().projects.map((p) => p.id)).toEqual(["p1"]);

    await vi.advanceTimersByTimeAsync(1500);
    expect(getProject).toHaveBeenCalledTimes(1);
    expect(useStore.getState().projects[0].analysis.step).toBe(5);

    getProject.mockResolvedValue(makeProject({ id: "p1", analysis: done }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(useStore.getState().projects[0].analysis.status).toBe("done");

    await vi.advanceTimersByTimeAsync(6000);
    expect(getProject).toHaveBeenCalledTimes(2);
  });

  it("does not ask about a project that is not being read", async () => {
    const getProject = vi.fn();
    const createProject = vi.fn(async () => makeProject({ id: "p2" }));
    useStore.setState({ api: { getProject, createProject } as unknown as ApiClient });
    await useStore.getState().importProject({ source: "local", path: "/work/api", analyze: false });
    await vi.advanceTimersByTimeAsync(6000);
    expect(getProject).not.toHaveBeenCalled();
  });

  it("starts asking again when a reading is started later", async () => {
    const getProject = vi.fn(async () => makeProject({ id: "p3", analysis: done }));
    const analyzeProject = vi.fn(async () => makeProject({ id: "p3", analysis: { ...running, status: "queued" } }));
    useStore.setState({ api: { getProject, analyzeProject } as unknown as ApiClient, projects: [makeProject({ id: "p3" })] });
    await useStore.getState().analyze("p3");
    expect(useStore.getState().projects[0].analysis.status).toBe("queued");
    await vi.advanceTimersByTimeAsync(1500);
    expect(useStore.getState().projects[0].analysis.status).toBe("done");
  });

  it("keeps asking when the backend cannot be reached, less and less often, and carries on when it is back", async () => {
    const getProject = vi.fn(async (): Promise<Project> => {
      throw new Error("offline");
    });
    const createProject = vi.fn(async () => makeProject({ id: "p4", analysis: running }));
    useStore.setState({ api: { getProject, createProject } as unknown as ApiClient });
    await useStore.getState().importProject({ source: "local", path: "/work/x", analyze: true });
    // Asked at 1.5 s, then 3 s later, then 6 s later: three questions in the first 10.5 s, not seven.
    await vi.advanceTimersByTimeAsync(10_500);
    expect(getProject).toHaveBeenCalledTimes(3);

    getProject.mockImplementation(async () => makeProject({ id: "p4", analysis: done }));
    await vi.advanceTimersByTimeAsync(8000);
    expect(useStore.getState().projects[0].analysis.status).toBe("done");
    const asked = getProject.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(getProject).toHaveBeenCalledTimes(asked);
  });

  it("counts each return of the backend, which is what pages that failed meanwhile read again on", async () => {
    const listTasks = vi.fn(async (): Promise<never[]> => {
      throw new OfflineError("Cannot reach the backend");
    });
    const quiet = vi.fn(async () => null);
    useStore.setState({
      api: { listTasks, meta: quiet, models: quiet, setupStatus: quiet, modelStatus: quiet, getModel: quiet } as unknown as ApiClient,
      connection: "ok", reconnects: 0, meta: {} as never,
    });
    await useStore.getState().refresh();
    expect(useStore.getState().connection).toBe("offline");
    expect(useStore.getState().reconnects).toBe(0);

    listTasks.mockImplementation(async () => []);
    await useStore.getState().refresh();
    expect(useStore.getState().connection).toBe("ok");
    expect(useStore.getState().reconnects).toBe(1);
    // Still there on the next reading: nothing came back, so nothing is read again.
    await useStore.getState().refresh();
    expect(useStore.getState().reconnects).toBe(1);
  });

  it("stops asking about something that is gone", async () => {
    const getProject = vi.fn(async (): Promise<Project> => {
      throw new ApiError(404, "no such project");
    });
    const createProject = vi.fn(async () => makeProject({ id: "p5", analysis: running }));
    useStore.setState({ api: { getProject, createProject } as unknown as ApiClient });
    await useStore.getState().importProject({ source: "local", path: "/work/y", analyze: true });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(getProject).toHaveBeenCalledTimes(1);
  });

  it("goes on waiting for a reply after one question about it fails", async () => {
    const waiting = makeDiscussion({ id: "d7", pending: true });
    const answered = makeDiscussion({ id: "d7", pending: false, title: "Answered" });
    const getDiscussion = vi
      .fn<(id: string) => Promise<Discussion>>()
      .mockResolvedValueOnce(waiting) // opening it
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValue(answered);
    useStore.setState({ api: { getDiscussion } as unknown as ApiClient });
    await useStore.getState().loadDiscussion("d7");
    expect(useStore.getState().threads.d7.pending).toBe(true);

    await vi.advanceTimersByTimeAsync(1000);
    expect(getDiscussion).toHaveBeenCalledTimes(2);
    expect(useStore.getState().threads.d7.pending).toBe(true);

    await vi.advanceTimersByTimeAsync(2000);
    expect(useStore.getState().threads.d7.pending).toBe(false);
    const asked = getDiscussion.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(getDiscussion).toHaveBeenCalledTimes(asked);
  });

  it("lists a discussion first once something is said in it", async () => {
    const older = makeDiscussion({ id: "d1", updated_at: "2026-01-01T00:00:00" });
    const newer = makeDiscussion({ id: "d2", updated_at: "2026-01-02T00:00:00" });
    const postMessage = vi.fn(async () => ({ ...older, updated_at: "2026-01-03T00:00:00" }));
    useStore.setState({ api: { postMessage } as unknown as ApiClient, discussions: [newer, older] });
    await useStore.getState().sendMessage("d1", "hello");
    expect(postMessage).toHaveBeenCalledWith("d1", "hello", false);
    expect(useStore.getState().discussions.map((d) => d.id)).toEqual(["d1", "d2"]);
    expect(useStore.getState().threads.d1.updated_at).toBe("2026-01-03T00:00:00");
  });
});

describe("coming back after a reload", () => {
  const answers: Record<string, unknown> = {
    "/meta": { name: "x", version: "1", modes: ["coding"], token_required: false },
    "/tasks": { tasks: [] },
    "/projects": { projects: [makeProject({ id: "p1" })] },
    "/discussions": { discussions: [makeDiscussion({ id: "d1" }), makeDiscussion({ id: "c1", project_id: null })] },
    "/discussions/d1": makeDiscussion({ id: "d1" }),
    "/discussions/c1": makeDiscussion({ id: "c1", project_id: null }),
  };
  const fetched: string[] = [];
  const start = async (hash: string, tabs: string[] = []) => {
    localStorage.setItem("matAgent.backendUrl", "http://backend.test");
    history.replaceState(null, "", hash);
    useStore.setState({ tabs });
    await useStore.getState().init();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    fetched.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      fetched.push(path);
      const body = answers[path];
      return new Response(JSON.stringify(body ?? { detail: "Not Found" }), { status: body ? 200 : 404 });
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("returns to the project page the address names", async () => {
    await start("#/project/p1/artifacts");
    expect(fetched).toContain("/projects");
    expect(useStore.getState().page).toEqual({ kind: "project", id: "p1", page: "artifacts" });
    expect(useStore.getState().tabs).toEqual(["project:p1:artifacts"]);
  });

  it("returns to the discussion the address names", async () => {
    await start("#/discussion/d1");
    expect(useStore.getState().page).toEqual({ kind: "discussion", id: "d1" });
    await vi.waitFor(() => expect(fetched).toContain("/discussions/d1"));
  });

  it("returns to a chat the address names, with the chats as the list beside it", async () => {
    useStore.getState().setLayout({ panel: "tasks" });
    await start("#/discussion/c1");
    expect(useStore.getState().page).toEqual({ kind: "discussion", id: "c1" });
    expect(useStore.getState().layout.panel).toBe("chats");
    expect(JSON.parse(localStorage.getItem("matAgent.layout")!).panel).toBe("chats");
  });

  it("returns to the form that starts a chat, with the chats as the list beside it", async () => {
    useStore.getState().setLayout({ panel: "tasks" });
    await start("#/chat/new");
    expect(useStore.getState().page).toEqual({ kind: "newChat" });
    expect(useStore.getState().layout.panel).toBe("chats");
  });

  it("leaves the task list beside a project's discussion the address names", async () => {
    useStore.getState().setLayout({ panel: "tasks" });
    await start("#/discussion/d1");
    expect(useStore.getState().layout.panel).toBe("tasks");
  });

  it("stays on the new-task form when the address names something that is gone", async () => {
    await start("#/project/nope/rules");
    expect(useStore.getState().page).toBeNull();
    await start("#/discussion/nope");
    expect(useStore.getState().page).toBeNull();
  });

  it("works as before against a backend that has no projects, and stops asking it for them", async () => {
    const saved = answers["/projects"];
    delete answers["/projects"];
    try {
      await start("#/project/p1/rules");
      expect(useStore.getState().connection).toBe("ok");
      expect(useStore.getState().projects).toEqual([]);
      expect(useStore.getState().page).toBeNull();
      await useStore.getState().refreshProjects();
      expect(fetched.filter((path) => path === "/projects")).toHaveLength(1);
    } finally {
      answers["/projects"] = saved;
    }
  });

  it("drops saved tabs for tasks, projects and discussions that are gone, and keeps the rest", async () => {
    await start("#/", ["gone-task", "project:p1:rules", "project:nope:docs", "discussion:d1", "discussion:nope"]);
    expect(useStore.getState().tabs).toEqual(["project:p1:rules", "discussion:d1"]);
  });
});

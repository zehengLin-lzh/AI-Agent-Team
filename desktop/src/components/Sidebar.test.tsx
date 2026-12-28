// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import i18n from "../i18n";
import { ApiError, type ApiClient } from "../api/client";
import { useStore } from "../state/store";
import { click, makeProject, makeTask, mount, withText } from "../testing";
import { Sidebar } from "./Sidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("projects in the task list", () => {
  let host: HTMLDivElement;
  let root: Root;

  const heading = (name: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("h3 button")].find((b) => b.textContent?.includes(name))!;
  const titles = () => [...host.querySelectorAll("li button")].map((b) => b.querySelector("span")?.textContent);
  const click = (el: HTMLElement) =>
    act(async () => {
      el.click();
    });
  const show = () =>
    act(async () => {
      root.render(<Sidebar onNavigate={() => {}} />);
    });

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.clear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    useStore.setState({
      tasks: [
        makeTask({ id: "a", title: "Fix rounding", repo_path: "/work/shop", status: "completed", review: "merged" }),
        makeTask({ id: "b", title: "Add codes", repo_path: "/work/shop", status: "waiting_for_user" }),
        makeTask({ id: "c", title: "Write the post", repo_path: "/work/blog", status: "completed" }),
        makeTask({ id: "d", title: "Explain tuples", repo_path: null, execution_path: null, isolated: false, status: "running" }),
      ],
      timelines: {},
      selected: null,
      collapsedProjects: [],
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("folds a project away when its name is clicked and brings it back on the next click", async () => {
    await show();
    expect(titles()).toEqual(["Add codes", "Fix rounding", "Write the post", "Explain tuples"]);
    expect(heading("shop").getAttribute("aria-expanded")).toBe("true");

    await click(heading("shop"));
    expect(titles()).toEqual(["Write the post", "Explain tuples"]);
    expect(heading("shop").getAttribute("aria-expanded")).toBe("false");
    // The other projects stay as they were, and the count stays on the heading.
    expect(heading("blog").getAttribute("aria-expanded")).toBe("true");
    expect(heading("shop").textContent).toContain("2");

    await click(heading("shop"));
    expect(titles()).toEqual(["Add codes", "Fix rounding", "Write the post", "Explain tuples"]);
  });

  it("still says on a folded project that a task inside needs the user", async () => {
    await show();
    expect(heading("shop").textContent).not.toContain("waiting for your answer");

    await click(heading("shop"));
    expect(heading("shop").textContent).toContain("A task inside is waiting for your answer");
    await click(heading("No project folder"));
    expect(heading("No project folder").textContent).toContain("A task inside is running");
    await click(heading("blog"));
    expect(heading("blog").textContent).not.toContain("inside");
  });

  it("remembers which projects are folded", async () => {
    await show();
    await click(heading("blog"));
    expect(JSON.parse(localStorage.getItem("matAgent.collapsedProjects") ?? "[]")).toEqual(["/work/blog"]);
    await click(heading("No project folder"));
    expect(JSON.parse(localStorage.getItem("matAgent.collapsedProjects") ?? "[]")).toEqual(["/work/blog", ""]);
    await click(heading("blog"));
    expect(JSON.parse(localStorage.getItem("matAgent.collapsedProjects") ?? "[]")).toEqual([""]);
  });

  it("opens a task and leaves the folding alone", async () => {
    const select = vi.fn();
    useStore.setState({ select });
    await show();
    await click(heading("blog"));
    await click([...host.querySelectorAll<HTMLButtonElement>("li button")].find((b) => b.textContent?.includes("Add codes"))!);

    expect(select).toHaveBeenCalledWith("b");
    expect(heading("blog").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("a project in the list", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const show = vi.fn();
  const talk = (n: number) => ({
    id: `d${n}`, project_id: "p1", title: `Talk ${n}`, created_at: "2026-01-01T00:00:00",
    updated_at: `2026-01-0${n}T00:00:00`, pending: false, task_id: null,
  });
  const section = (name: string) => page.host.querySelector<HTMLElement>(`[data-section=${name}]`)!;
  const entry = (name: string) => page.host.querySelector<HTMLElement>(`[data-page=${name}]`)!;

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.clear();
    show.mockClear();
    useStore.setState({
      show,
      projects: [
        makeProject({ id: "p1", name: "shop", root: "/work/shop", counts: { rules_active: 5, rules_proposed: 3, artifacts: 8, discussions: 7 } }),
      ],
      discussions: [7, 6, 5, 4, 3, 2, 1].map(talk),
      tasks: [
        makeTask({ id: "a", title: "Fix rounding", project_id: "p1", status: "completed", review: "pending", review_files: 2 }),
        makeTask({ id: "b", title: "Add codes", project_id: "p1", status: "waiting_for_user" }),
        makeTask({ id: "d", title: "Explain tuples", repo_path: null, execution_path: null, isolated: false, project_id: null }),
      ],
      timelines: {}, selected: null, page: null, collapsedProjects: [], collapsedSections: [], importOpen: false,
    });
    page = await mount(<Sidebar onNavigate={() => {}} />);
  });
  afterEach(() => page.unmount());

  it("has its four pages first, each saying what waits there", async () => {
    expect([...page.host.querySelectorAll("[data-page]")].map((el) => el.getAttribute("data-page"))).toEqual(["rules", "docs", "meetings", "artifacts"]);
    expect(entry("rules").textContent).toContain("3 to accept");
    expect(entry("docs").textContent).toContain("Not written");
    expect(entry("artifacts").textContent).toContain("8");

    await click(entry("docs"));
    expect(show).toHaveBeenCalledWith({ kind: "project", id: "p1", page: "docs" });
  });

  it("says how far the docs have got while they are written, and counts rules when none wait", async () => {
    await act(async () => {
      useStore.setState({
        projects: [makeProject({
          id: "p1", root: "/work/shop",
          counts: { rules_active: 5, rules_proposed: 0, artifacts: 0, discussions: 0 },
          analysis: { status: "running", step: 4, total: 10, message: "", commit: null, finished_at: null, error: null },
        })],
      });
    });
    expect(entry("docs").textContent).toContain("4/10");
    expect(entry("rules").textContent).toBe("Rules5");
  });

  it("marks the page that is open", async () => {
    await act(async () => useStore.setState({ page: { kind: "project", id: "p1", page: "rules" } }));
    expect(entry("rules").getAttribute("aria-current")).toBe("page");
    expect(entry("docs").getAttribute("aria-current")).toBeNull();
  });

  it("shows the five latest discussions and the rest on request", async () => {
    const titles = () => [...section("discussions").querySelectorAll("li")].map((li) => li.querySelector("span")?.textContent);
    expect(titles()).toEqual(["Talk 7", "Talk 6", "Talk 5", "Talk 4", "Talk 3"]);

    await click(withText(section("discussions"), "button", "Show all 7"));
    expect(titles()).toHaveLength(7);

    await click(withText(section("discussions"), "li button", "Talk 1"));
    expect(show).toHaveBeenCalledWith({ kind: "discussion", id: "d1" });
  });

  it("leaves the chats that belong to no project out of every project", async () => {
    await act(async () => {
      useStore.setState({
        discussions: [
          { ...talk(9), project_id: null, title: "Tabs or spaces" },
          talk(2),
          { ...talk(8), project_id: null, title: "Name for the app" },
        ],
      });
    });
    const titles = [...section("discussions").querySelectorAll("li")].map((li) => li.querySelector("span")?.textContent);
    expect(titles).toEqual(["Talk 2"]);
    expect(section("discussions").querySelector("h4 button")?.textContent).toContain("1");
    expect(page.host.textContent).not.toContain("Tabs or spaces");
    expect(page.host.textContent).not.toContain("Name for the app");
  });

  it("deletes a project's discussion after asking once, and reads the project again", async () => {
    const api = { deleteDiscussion: vi.fn(async () => null), getProject: vi.fn(async () => makeProject({ id: "p1", root: "/work/shop" })) };
    useStore.setState({ api: api as unknown as ApiClient, threads: {}, tabs: [] });
    await click(section("discussions").querySelector("button[aria-label='Delete the discussion “Talk 6”']"));
    const asked = section("discussions").querySelector<HTMLElement>("li[data-confirm]")!;
    expect(asked.textContent).toContain("Delete the discussion “Talk 6”?");
    expect(api.deleteDiscussion).not.toHaveBeenCalled();

    await click(withText(asked, "button", "Delete"));
    expect(api.deleteDiscussion).toHaveBeenCalledWith("d6");
    expect(useStore.getState().discussions.map((d) => d.id)).not.toContain("d6");
    expect(api.getProject).toHaveBeenCalledWith("p1");
  });

  const name = () => page.host.querySelector<HTMLButtonElement>("h3 button")!;
  const rightClick = () =>
    act(async () => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 });
      name().dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true); // not the window's own menu, with its Reload
    });
  const ask = async () => {
    await rightClick();
    await click(withText(document.body, "[role=menuitem]", "Remove from Carma"));
    return page.host.querySelector<HTMLElement>("[data-project=p1] > [data-confirm]")!;
  };
  const settled = () => useStore.setState({
    tasks: useStore.getState().tasks.map((task) => (task.id === "b" ? { ...task, status: "completed" as const } : task)),
  });

  it("removes a project from Carma after a right click and one question", async () => {
    const api = {
      deleteProject: vi.fn(async () => null), listTasks: vi.fn(async () => useStore.getState().tasks),
      listProjects: vi.fn(async () => []), listDiscussions: vi.fn(async () => []),
    };
    useStore.setState({
      api: api as unknown as ApiClient, threads: {}, page: null, selected: "a",
      tabs: ["a", "project:p1:docs", "discussion:d6", "d"], composeFolder: "/work/shop/api", recentFolders: ["/work/shop", "/work/shop-two"],
    });
    await act(async () => settled());
    const asked = await ask();
    expect(document.querySelector("[role=menu]")).toBeNull();
    expect(asked.textContent).toContain("Remove “shop” from Carma?");
    expect(asked.textContent).toContain("tasks (2), discussions (7)");
    expect(asked.textContent).toContain("stays as it is: /work/shop");
    expect(asked.textContent).toContain("1 task has changes that are not merged");
    expect(document.activeElement?.textContent).toBe("Keep it");
    expect(api.deleteProject).not.toHaveBeenCalled();

    await click(withText(asked, "button", "Remove"));
    expect(api.deleteProject).toHaveBeenCalledWith("p1", false);
    const now = useStore.getState();
    expect(now.projects).toEqual([]);
    expect(now.tasks.map((task) => task.id)).toEqual(["d"]);
    expect(now.discussions).toEqual([]);
    expect(now.tabs).toEqual(["d"]);
    expect(show).toHaveBeenCalledWith({ kind: "task", id: "d" });
    // A folder that only begins with the same letters is another one.
    expect([now.composeFolder, now.recentFolders]).toEqual(["/work/shop-two", ["/work/shop-two"]]);
  });

  it("asks again before changes that cannot be saved are lost", async () => {
    const deleteProject = vi.fn().mockRejectedValueOnce(new ApiError(409, "Could not be saved.", "unsaved_changes", ["Fix rounding"]));
    useStore.setState({ api: { deleteProject } as unknown as ApiClient });
    await act(async () => settled());
    const asked = await ask();
    await click(withText(asked, "button", "Remove"));
    expect(asked.querySelector("[role=alert]")!.textContent).toBe("Could not be saved.Fix rounding");
    expect(useStore.getState().projects).toHaveLength(1);
    deleteProject.mockRejectedValueOnce(new Error("no"));
    await click(withText(asked, "button", "Remove and lose these changes"));
    expect(deleteProject).toHaveBeenLastCalledWith("p1", true);
  });

  it("does not offer to remove a project that is at work, and closes on Escape", async () => {
    // As newer browsers do.
    const scroll = vi.fn(() => Promise.resolve());
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll as unknown as typeof before;
    onTestFinished(() => void (Element.prototype.scrollIntoView = before));
    const asked = await ask();
    expect(asked.textContent).toContain("has not finished");
    expect([...asked.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["OK"]);
    await act(async () => {
      asked.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(page.host.querySelector("[data-confirm]")).toBeNull();
    expect(document.activeElement).toBe(name());

    await rightClick();
    // A running task scrolls its page as it writes; that does not take the menu away.
    await act(async () => page.host.dispatchEvent(new Event("scroll")));
    expect(document.querySelector<HTMLElement>("[role=menu]")!.style.left).toBe("40px");
    await act(async () => {
      document.querySelector("[role=menu]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector("[role=menu]")).toBeNull();
  });

  it("folds discussions and tasks each by itself, and remembers it for the project", async () => {
    const heading = (name: string) => section(name).querySelector<HTMLButtonElement>("h4 button")!;
    expect(heading("tasks").textContent).toContain("2");
    expect(heading("tasks").textContent).not.toContain("waiting");

    await click(heading("tasks"));
    expect(section("tasks").querySelectorAll("li")).toHaveLength(0);
    expect(heading("tasks").getAttribute("aria-expanded")).toBe("false");
    // Folded, it still says that a task inside waits for the user.
    expect(heading("tasks").textContent).toContain("1 waiting for you");
    expect(section("discussions").querySelectorAll("li")).toHaveLength(5);
    expect(JSON.parse(localStorage.getItem("matAgent.collapsedSections")!)).toEqual(["/work/shop\ntasks"]);

    await click(heading("discussions"));
    expect(section("discussions").querySelectorAll("li")).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem("matAgent.collapsedSections")!)).toEqual(["/work/shop\ntasks", "/work/shop\ndiscussions"]);

    await click(heading("tasks"));
    expect(section("tasks").querySelectorAll("li")).toHaveLength(2);
  });

  it("says on folded tasks that changes wait for review when no question does", async () => {
    await act(async () => {
      useStore.setState({ tasks: useStore.getState().tasks.filter((task) => task.id !== "b") });
    });
    await click(section("tasks").querySelector("h4 button"));
    expect(section("tasks").textContent).toContain("1 to review");
  });

  it("still folds the whole project from its heading", async () => {
    await click(withText(page.host, "h3 button", "shop"));
    expect(page.host.querySelector("[data-page]")).toBeNull();
    expect(page.host.querySelector("[data-section]")).toBeNull();
    // Tasks with no folder are a group of plain rows, as before.
    expect(withText(page.host, "li button", "Explain tuples")).toBeDefined();
  });

  it("tells two projects with the same name apart by the folder each is in", async () => {
    await act(async () =>
      useStore.setState({
        projects: [
          makeProject({ id: "p1", name: "api", root: "/work/api" }),
          makeProject({ id: "p2", name: "api", root: "/clients/api" }),
          makeProject({ id: "p3", name: "shop", root: "/work/shop" }),
        ],
        discussions: [], tasks: [],
      }),
    );
    const headings = [...page.host.querySelectorAll<HTMLElement>("h3 button")];
    expect(headings.map((b) => b.querySelector("[data-hint]")?.textContent ?? null)).toEqual(["work", "clients", null]);
  });

  it("shows the way to delete a discussion where nothing can hover", async () => {
    const control = section("discussions").querySelector<HTMLElement>("[data-delete]")!;
    expect(control.className).toContain("[@media(hover:none)]:opacity-100");
  });

  it("starts a discussion or a task in the project from the plus beside each heading", async () => {
    const newTask = vi.fn();
    await act(async () => useStore.setState({ newTask }));
    const plus = (name: string) => section(name).querySelector<HTMLButtonElement>("[data-add]")!;
    expect(plus("discussions").getAttribute("aria-label")).toMatch(/^Start a discussion in /);
    expect(plus("tasks").getAttribute("aria-label")).toMatch(/^New task in /);
    await click(plus("discussions"));
    expect(show).toHaveBeenLastCalledWith({ kind: "newDiscussion", project: "p1" });
    await click(plus("tasks"));
    expect(newTask).toHaveBeenCalledWith("p1");
  });

  it("marks the project the new-task form is for, only while the form is in view", async () => {
    const marked = () => page.host.querySelectorAll("h3 button[aria-current]").length;
    const root = useStore.getState().projects.find((p) => p.id === "p1")!.root;
    await act(async () => useStore.setState({ page: null, selected: null, composeFolder: root }));
    expect(marked()).toBe(1);
    await act(async () => useStore.setState({ page: { kind: "project", id: "p1", page: "rules" } }));
    expect(marked()).toBe(0);
  });

  it("starts a new task through the store, which knows the project in view", async () => {
    const newTask = vi.fn();
    await act(async () => useStore.setState({ newTask }));
    const plus = page.host.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!;
    await click(plus);
    await click(page.host.querySelector<HTMLElement>("[role=menuitem]")!);
    expect(newTask).toHaveBeenCalledTimes(1);
    // The keyboard is back on the plus: a dialog opened from the menu returns it there.
    expect(document.activeElement).toBe(plus);
  });

  it("offers a new task, a new discussion and an import from the plus", async () => {
    const plus = page.host.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!;
    await click(plus);
    const items = () => [...page.host.querySelectorAll<HTMLElement>("[role=menuitem]")];
    expect(items().map((el) => el.textContent)).toEqual(["New task", "New discussion", "Import project…"]);

    await click(items()[1]);
    expect(show).toHaveBeenCalledWith({ kind: "newDiscussion", project: null });
    expect(document.querySelector("[role=menu]")).toBeNull();

    // From inside a project, the discussion is that project's.
    await act(async () => useStore.setState({ page: { kind: "project", id: "p1", page: "rules" } }));
    await click(plus);
    await click(items()[1]);
    expect(show).toHaveBeenLastCalledWith({ kind: "newDiscussion", project: "p1" });

    await click(plus);
    await click(items()[2]);
    expect(useStore.getState().importOpen).toBe(true);
  });
});

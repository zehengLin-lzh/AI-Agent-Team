// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { ApiError, type ApiClient } from "../api/client";
import { useStore } from "../state/store";
import { click, flush, makeDiscussion, makeProject, makeTask, mount, typeInto, withText } from "../testing";
import type { Discussion, DiscussionMessage } from "../types";
import { DiscussionPage } from "./DiscussionPage";

const said = (id: string, content: string, patch: Partial<DiscussionMessage> = {}): DiscussionMessage => ({
  id, role: "user", agent: "", kind: "reply", content, read: [], usage: null, created_at: "2026-01-01T00:00:00", ...patch,
});
const answered = (id: string, content: string, patch: Partial<DiscussionMessage> = {}) =>
  said(id, content, { role: "assistant", agent: "Atlas", ...patch });

describe("a discussion", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const api = {
    getDiscussion: vi.fn(),
    postMessage: vi.fn(),
    createDiscussion: vi.fn(),
    createChat: vi.fn(),
    implementDiscussion: vi.fn(),
    savePlan: vi.fn(async () => ({})),
    getProject: vi.fn(async () => makeProject()),
  };
  const open = makeDiscussion({
    messages: [
      said("m1", "The list is hard to search."),
      answered("m2", "Two ways: a **filter box**, or full search.", { read: ["Sidebar.tsx", "state/tasks.ts"] }),
    ],
  });
  const box = () => page.host.querySelector("textarea")!;
  const send = () => page.host.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const show = async (thread: Discussion | null, element = <DiscussionPage id="d1" />) => {
    useStore.setState({ threads: thread ? { [thread.id]: thread } : {}, discussions: thread ? [thread] : [] });
    page = await mount(element);
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    await i18n.changeLanguage("en");
    for (const mock of Object.values(api)) mock.mockClear();
    history.replaceState(null, "", "#/");
    useStore.setState({
      api: api as unknown as ApiClient, backend: null, projects: [makeProject({ id: "p1", name: "shop" })],
      tasks: [], tabs: [], selected: null, page: { kind: "discussion", id: "d1" },
      drafts: {}, savedPlans: {}, reconnects: 0,
    });
  });
  afterEach(() => {
    page.unmount();
    vi.useRealTimers();
  });

  it("shows what was said, and what the agent read to answer", async () => {
    await show(open);
    const items = [...page.host.querySelectorAll("ol > li")];
    expect(items.map((li) => li.getAttribute("data-role"))).toEqual(["user", "assistant"]);
    expect(items[0].textContent).toContain("The list is hard to search.");
    expect(items[1].textContent).toContain("Atlas");
    expect(items[1].textContent).toContain("Read Sidebar.tsx, state/tasks.ts");
    expect(items[1].querySelector("strong")?.textContent).toBe("filter box");
    expect(page.host.textContent).toContain("A discussion changes no files");
    expect(page.host.textContent).toContain("shop");
  });

  it("sends what is typed, waits for the reply and shows it when it comes", async () => {
    const waiting = { ...open, pending: true, pending_note: "Reading Sidebar.tsx", messages: [...open.messages, said("m3", "Do the filter box.")] };
    api.postMessage.mockResolvedValue(waiting);
    api.getDiscussion.mockResolvedValue(waiting);
    await show(open);
    expect(send().disabled).toBe(true);

    await typeInto(box(), "Do the filter box.");
    await click(send());
    expect(api.postMessage).toHaveBeenCalledWith("d1", "Do the filter box.", false);
    expect(box().value).toBe("");
    expect(page.host.querySelector("[role=status]")?.textContent).toContain("Reading Sidebar.tsx");
    // Nothing more can be said until the reply has come.
    await typeInto(box(), "And");
    expect(send().disabled).toBe(true);

    // Asked about once a second while the reply is being written.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(api.getDiscussion).toHaveBeenCalledTimes(1);
    api.getDiscussion.mockResolvedValue({ ...waiting, pending: false, pending_note: "", messages: [...waiting.messages, answered("m4", "Done: see the plan.")] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(page.host.querySelectorAll("ol > li")).toHaveLength(4);
    expect(page.host.textContent).toContain("Done: see the plan.");
    expect(page.host.querySelector("[role=status]")).toBeNull();
    expect(send().disabled).toBe(false);

    // And no longer once it has.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(api.getDiscussion).toHaveBeenCalledTimes(2);
  });

  it("sends on Enter, and breaks the line on Shift+Enter", async () => {
    api.postMessage.mockResolvedValue(open);
    await show(open);
    await typeInto(box(), "Go on");
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));
      });
    await press({ shiftKey: true });
    expect(api.postMessage).not.toHaveBeenCalled();
    await press({});
    expect(api.postMessage).toHaveBeenCalledWith("d1", "Go on", false);
  });

  it("does not send on the Enter that picks a candidate while typing Chinese", async () => {
    api.postMessage.mockResolvedValue(open);
    await show(open);
    await typeInto(box(), "你好");
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));
      });
    // Chromium marks the key as part of the composition.
    await press({ isComposing: true });
    // WebKit has already ended the composition and says so only with key code 229.
    await press({ keyCode: 229 });
    expect(api.postMessage).not.toHaveBeenCalled();
    expect(box().value).toBe("你好");
    await press({ keyCode: 13 });
    expect(api.postMessage).toHaveBeenCalledWith("d1", "你好", false);
  });

  it("keeps what was typed and not sent through a look at another tab", async () => {
    await show(open);
    await typeInto(box(), "Half a thought");
    page.unmount();
    page = await mount(<DiscussionPage id="d1" />);
    expect(box().value).toBe("Half a thought");

    // Each discussion has its own; so does the form that starts one.
    page.unmount();
    page = await mount(<DiscussionPage project="p1" />);
    expect(box().value).toBe("");
    await typeInto(box(), "A new idea");
    page.unmount();
    page = await mount(<DiscussionPage id="d1" />);
    expect(box().value).toBe("Half a thought");
    expect(useStore.getState().drafts).toEqual({ d1: "Half a thought", "new:p1": "A new idea" });
  });

  it("says which agent is thinking during a round of the whole team", async () => {
    await show({ ...open, pending: true, pending_note: "Soren" });
    expect(page.host.querySelector("[role=status]")?.textContent).toContain("Soren is thinking…");
    await i18n.changeLanguage("zh");
    await flush();
    expect(page.host.querySelector("[role=status]")?.textContent).toContain("Soren正在思考…");
  });

  it("names an agent of the short route by the name it has elsewhere, not by its role", async () => {
    await show({ ...open, pending: true, pending_note: "ORCHESTRATOR" });
    expect(page.host.querySelector("[role=status]")?.textContent).toContain("Lumusi is thinking…");
    page.unmount();
    await show({ ...open, pending: true, pending_note: "PLANNER" });
    expect(page.host.querySelector("[role=status]")?.textContent).toContain("Atlas is thinking…");
  });

  it("shows a reply taller than the page from its first line, and a short one at the end", async () => {
    // jsdom lays nothing out: the page is 400 px high, the reply `tall` px, the whole talk 2000 px.
    let tall = 900;
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { top: this.matches("[data-scroll]") ? 0 : 400 - tall } as DOMRect;
    });
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(2000);
    try {
      const answered = { ...open, pending: false, messages: [...open.messages, { ...open.messages.findLast((m) => m.role === "assistant")!, id: "long" }] };
      await show(answered);
      expect(page.host.querySelector("[data-scroll]")!.scrollTop).toBe(2000 - 516);
      page.unmount();
      tall = 200;
      await show(answered);
      expect(page.host.querySelector("[data-scroll]")!.scrollTop).toBe(2000);
    } finally {
      rect.mockRestore();
      height.mockRestore();
    }
  });

  it("says a reply is being written when no agent is named, and shows a sentence as it came", async () => {
    await show({ ...open, pending: true, pending_note: "" });
    expect(page.host.querySelector("[role=status]")?.textContent).toContain("Writing a reply…");
    page.unmount();
    await show({ ...open, pending: true, pending_note: "Reading Sidebar.tsx" });
    expect(page.host.querySelector("[role=status]")?.textContent).toContain("Reading Sidebar.tsx");
    expect(page.host.querySelector("[role=status]")?.textContent).not.toContain("is thinking");
  });

  it("asks the whole team in, with or without something more to say", async () => {
    api.postMessage.mockResolvedValue(open);
    await show(open);
    await click(withText(page.host, "button", "Ask the team"));
    expect(api.postMessage).toHaveBeenCalledWith("d1", "", true);

    await typeInto(box(), "Is the filter box enough?");
    await click(withText(page.host, "button", "Ask the team"));
    expect(api.postMessage).toHaveBeenLastCalledWith("d1", "Is the filter box enough?", true);
  });

  it("names a round of the whole team as the team's", async () => {
    await show({ ...open, messages: [...open.messages, answered("m3", "We agree on the filter box.", { agent: "Team", kind: "team" })] });
    expect(page.host.querySelector("li[data-kind=team]")?.textContent).toContain("Team");
  });

  it("reads the team's reply as on a task's page, and leaves an agent's own reply as written", async () => {
    const raw = "[Atlas]\n\nWe agree.\n\n---HANDOFF---\n{\"risks\": []}\n---END_HANDOFF---";
    await show({ ...open, messages: [...open.messages, answered("m3", raw, { agent: "Team", kind: "team" }), answered("m4", "Step 1: as I wrote it")] });
    const team = page.host.querySelector("li[data-kind=team] .prose-agent")!;
    expect(team.textContent).toBe("We agree.");
    expect([...page.host.querySelectorAll("li[data-role=assistant] .prose-agent")].at(-1)!.textContent).toBe("Step 1: as I wrote it");
  });

  it("says why a reply failed, and asks for it again without saying the message twice", async () => {
    const unanswered = { ...open, messages: [...open.messages, said("m3", "And on a phone?")] };
    api.postMessage.mockResolvedValue({ ...unanswered, error: null });
    await show({ ...unanswered, error: "no model is ready" });
    const alert = page.host.querySelector("[role=alert]")!;
    expect(alert.textContent).toContain("no model is ready");

    await click(withText(alert, "button", "Try again"));
    // Nothing new is sent: the backend answers the message that is still waiting.
    expect(api.postMessage).toHaveBeenCalledWith("d1", "", false);
    expect(page.host.querySelector("[role=alert]")).toBeNull();
  });

  it("asks the last thing again when it was a round that failed", async () => {
    api.postMessage.mockResolvedValue({ ...open, error: null });
    await show({ ...open, error: "the team returned nothing" });
    await click(withText(page.host.querySelector("[role=alert]")!, "button", "Try again"));
    expect(api.postMessage).toHaveBeenCalledWith("d1", "The list is hard to search.", false);
  });

  it("says why a message could not be sent and keeps it in the box", async () => {
    api.postMessage.mockRejectedValue(new ApiError(409, "a reply is still being written"));
    await show(open);
    await typeInto(box(), "Hello?");
    await click(send());
    expect(page.host.querySelector("[role=alert]")?.textContent).toContain("a reply is still being written");
    expect(box().value).toBe("Hello?");
  });

  describe("with a plan", () => {
    const planned = makeDiscussion({
      ...open,
      plan: { title: "Add search to the task list", steps: ["Add a box under the header", "Add `filterTasks`"], files: ["desktop/src/components/Sidebar.tsx"], markdown: "" },
      conventions: ["Search Chinese text by pinyin initials", "Ask before adding a frontend dependency"],
    });
    const panel = () => page.host.querySelector<HTMLElement>("aside")!;

    it("shows the plan beside the conversation, with what was agreed", async () => {
      await show(planned);
      expect([...panel().querySelectorAll("ol li")].map((li) => li.textContent)).toEqual(["Add a box under the header", "Add filterTasks"]);
      expect(panel().textContent).toContain("desktop/src/components/Sidebar.tsx");
      expect(panel().textContent).toContain("Agreed in this discussion · 2");
      expect(panel().textContent).toContain("Ask before adding a frontend dependency");
    });

    it("has no plan panel before there is a plan", async () => {
      await show(open);
      expect(page.host.querySelector("aside")).toBeNull();
    });

    it("starts the task that carries the plan out, and goes to it", async () => {
      const task = makeTask({ id: "t9", title: "Add search to the task list", discussion_id: "d1", project_id: "p1" });
      api.implementDiscussion.mockResolvedValue({ task, discussion: { ...planned, task_id: "t9" } });
      await show(planned);
      await click(withText(panel(), "button", "Carry out this plan"));

      expect(api.implementDiscussion).toHaveBeenCalledWith("d1");
      const state = useStore.getState();
      expect(state.selected).toBe("t9");
      expect(state.page).toBeNull();
      expect(state.tasks.map((t) => t.id)).toEqual(["t9"]);
      expect(location.hash).toBe("#/task/t9");
      // The project's counts have moved: its suggestions and artifacts are read again.
      expect(api.getProject).toHaveBeenCalledWith("p1");
    });

    it("offers the task instead of a second run once the plan is carried out", async () => {
      await show({ ...planned, task_id: "t9" });
      expect(withText(panel(), "button", "Carry out this plan")).toBeUndefined();
      await click(withText(panel(), "button", "Open the task carrying it out"));
      expect(useStore.getState().selected).toBe("t9");
    });

    it("keeps the plan as an artifact without starting anything", async () => {
      await show(planned);
      await click(withText(panel(), "button", "Only save to Artifacts"));
      expect(api.savePlan).toHaveBeenCalledWith("d1");
      expect(api.implementDiscussion).not.toHaveBeenCalled();
      expect(panel().querySelector("[role=status]")?.textContent).toContain("Saved to Artifacts");
      // Kept as it stands: it is not offered again.
      expect(withText(panel(), "button", "Only save to Artifacts")).toBeUndefined();
    });

    it("offers to keep the plan again once the talk has changed it", async () => {
      await show(planned);
      await click(withText(panel(), "button", "Only save to Artifacts"));
      const changed = { ...planned, plan: { ...planned.plan!, steps: [...planned.plan!.steps, "Tell the user"] } };
      await act(async () => useStore.setState({ threads: { d1: changed } }));
      expect(withText(panel(), "button", "Only save to Artifacts")).toBeDefined();
      expect(panel().querySelector("[data-saved]")).toBeNull();
    });

    it("does not offer to keep a plan that was carried out, which keeps it, unless it changed since", async () => {
      const done = { ...planned, task_id: "t9" };
      await show(done);
      expect(withText(panel(), "button", "Only save to Artifacts")).toBeUndefined();
      expect(panel().querySelector("[data-saved]")?.textContent).toContain("Saved to Artifacts");

      const changed = { ...done, plan: { ...done.plan!, steps: [...done.plan!.steps, "Tell the user"] } };
      await act(async () => useStore.setState({ threads: { d1: changed } }));
      expect(withText(panel(), "button", "Only save to Artifacts")).toBeDefined();
    });

    it("says a task in a plain folder writes straight into it, with nothing to review", async () => {
      useStore.setState({ projects: [makeProject({ id: "p1", name: "shop", is_repo: false })] });
      await show(planned);
      expect(panel().textContent).toContain("writes straight into its folder");
      expect(panel().textContent).not.toContain("own branch");
    });

    it("says why the plan could not be carried out", async () => {
      api.implementDiscussion.mockRejectedValue(new ApiError(409, "a reply is still being written"));
      await show(planned);
      await click(withText(panel(), "button", "Carry out this plan"));
      expect(panel().querySelector("[role=alert]")?.textContent).toContain("a reply is still being written");
    });
  });

  describe("not started yet", () => {
    it("begins with its first message, in the project it was started from", async () => {
      const created = makeDiscussion({ id: "d9", title: "How to find tasks", messages: [said("m1", "How should search work?")] });
      api.createDiscussion.mockResolvedValue(created);
      api.getDiscussion.mockResolvedValue(created);
      useStore.setState({ page: { kind: "newDiscussion", project: "p1" } });
      await show(null, <DiscussionPage project="p1" />);
      // Started from inside a project: no need to ask which.
      expect(page.host.querySelector("select")).toBeNull();
      expect(withText(page.host, "button", "Ask the team")).toBeUndefined();

      await typeInto(box(), "How should search work?");
      await click(send());
      await flush();
      expect(api.createDiscussion).toHaveBeenCalledWith("p1", "How should search work?");
      const state = useStore.getState();
      expect(state.page).toEqual({ kind: "discussion", id: "d9" });
      expect(state.discussions.map((d) => d.id)).toEqual(["d9"]);
      expect(state.tabs).toEqual(["discussion:d9"]);
      expect(location.hash).toBe("#/discussion/d9");
    });

    it("asks which project when it was not started from one", async () => {
      useStore.setState({ projects: [makeProject({ id: "p1", name: "shop" }), makeProject({ id: "p2", name: "api" })] });
      api.createDiscussion.mockResolvedValue(makeDiscussion({ id: "d9", project_id: "p2" }));
      await show(null, <DiscussionPage project={null} />);
      const select = page.host.querySelector("select")!;
      expect([...select.options].map((o) => o.textContent)).toEqual(["shop", "api"]);
      await act(async () => {
        select.value = "p2";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await typeInto(box(), "Hello");
      await click(send());
      expect(api.createDiscussion).toHaveBeenCalledWith("p2", "Hello");
    });

    it("sends to importing a project when there is none to discuss", async () => {
      useStore.setState({ projects: [], importOpen: false });
      await show(null, <DiscussionPage project={null} />);
      expect(page.host.querySelector("textarea")).toBeNull();
      await click(withText(page.host, "button", "Import project"));
      expect(useStore.getState().importOpen).toBe(true);
    });
  });

  describe("a chat that belongs to no project", () => {
    const chat = makeDiscussion({
      id: "c1", project_id: null, title: "Tabs or spaces",
      messages: [
        said("m1", "Tabs or spaces?"),
        // A backend that listed files here anyway would not be believed: a chat reads none.
        answered("m2", "Spaces, **four** of them.", { read: ["Sidebar.tsx"] }),
      ],
    });
    const planned = {
      ...chat,
      plan: { title: "Reindent with spaces", steps: ["Run the formatter"], files: [], markdown: "" },
      conventions: ["Indent with four spaces"],
    };
    const panel = () => page.host.querySelector<HTMLElement>("aside")!;
    const showChat = (thread: Discussion) => {
      useStore.setState({ page: { kind: "discussion", id: "c1" } });
      return show(thread, <DiscussionPage id="c1" />);
    };

    it("starts with its first message and needs no project to exist", async () => {
      const created = makeDiscussion({ id: "c9", project_id: null, title: "Tabs or spaces", pending: true, messages: [said("m1", "Tabs or spaces?")] });
      api.createChat.mockResolvedValue(created);
      api.getDiscussion.mockResolvedValue(created);
      useStore.setState({ projects: [], page: { kind: "newChat" } });
      await show(null, <DiscussionPage free />);

      expect(page.host.querySelector("h1")?.textContent).toBe("New chat");
      expect(page.host.textContent).toContain("Belongs to no project. Reads and changes no files.");
      expect(page.host.textContent).not.toContain("Import one first");
      expect(page.host.querySelector("select")).toBeNull();
      expect(box().placeholder).toBe("What do you want to talk about?");
      expect(withText(page.host, "button", "Ask the team")).toBeUndefined();
      expect(send().disabled).toBe(true);

      await typeInto(box(), "Tabs or spaces?");
      await click(send());
      await flush();
      expect(api.createChat).toHaveBeenCalledWith("Tabs or spaces?");
      expect(api.createDiscussion).not.toHaveBeenCalled();
      const state = useStore.getState();
      expect(state.page).toEqual({ kind: "discussion", id: "c9" });
      expect(state.discussions.map((d) => [d.id, d.project_id])).toEqual([["c9", null]]);
      expect(state.tabs).toEqual(["discussion:c9"]);
      expect(location.hash).toBe("#/discussion/c9");
    });

    it("says in Chinese what the user was promised", async () => {
      await i18n.changeLanguage("zh");
      useStore.setState({ projects: [], page: { kind: "newChat" } });
      await show(null, <DiscussionPage free />);
      expect(page.host.textContent).toContain("不属于任何项目。不读也不改任何文件。");
      expect(box().placeholder).toBe("想聊什么？");
    });

    it("says it belongs to no project, and never what was read", async () => {
      await showChat(chat);
      const header = page.host.querySelector("header")!;
      expect(header.textContent).toContain("Chat");
      expect(header.textContent).toContain("Belongs to no project. Reads and changes no files.");
      const answer = page.host.querySelector("li[data-role=assistant]")!;
      expect(answer.textContent).toContain("Atlas");
      expect(answer.textContent).not.toContain("Read");
      expect(answer.textContent).not.toContain("Sidebar.tsx");
    });

    it("can ask the whole team, like a project's discussion", async () => {
      api.postMessage.mockResolvedValue({ ...chat, pending: true });
      api.getDiscussion.mockResolvedValue({ ...chat, pending: true });
      await showChat(chat);
      await click(withText(page.host, "button", "Ask the team"));
      expect(api.postMessage).toHaveBeenCalledWith("c1", "", true);
    });

    it("carries its plan out in the project that is chosen, and goes to the task", async () => {
      useStore.setState({ projects: [makeProject({ id: "p1", name: "shop" }), makeProject({ id: "p2", name: "api" })] });
      const task = makeTask({ id: "t9", title: "Reindent with spaces", discussion_id: "c1", project_id: "p2" });
      api.implementDiscussion.mockResolvedValue({ task, discussion: { ...planned, task_id: "t9" } });
      await showChat(planned);

      const label = panel().querySelector("label")!;
      expect(label.textContent).toContain("Implement in");
      const select = label.querySelector("select")!;
      // None is picked for them: the plan would be written into a project it has nothing to do with.
      expect([...select.options].map((o) => o.textContent)).toEqual(["Choose a project…", "shop", "api"]);
      expect(select.value).toBe("");
      const start = () => withText(panel(), "button", "Carry out this plan") as HTMLButtonElement;
      expect(start().disabled).toBe(true);
      await click(start());
      expect(api.implementDiscussion).not.toHaveBeenCalled();
      // With no project of its own, there are no Artifacts to keep the plan in.
      expect(withText(panel(), "button", "Only save to Artifacts")).toBeUndefined();

      await act(async () => {
        select.value = "p2";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await click(withText(panel(), "button", "Carry out this plan"));

      expect(api.implementDiscussion).toHaveBeenCalledWith("c1", "p2");
      const state = useStore.getState();
      expect(state.selected).toBe("t9");
      expect(location.hash).toBe("#/task/t9");
      // The chat is still nobody's; the project it was carried out in is read again.
      expect(state.threads.c1.project_id).toBeNull();
      expect(state.threads.c1.task_id).toBe("t9");
      expect(api.getProject).toHaveBeenCalledWith("p2");
    });

    it("can make or import a project from here, which is then the one picked", async () => {
      useStore.setState({ importOpen: false, projects: [makeProject({ id: "p1", name: "shop" })] });
      const task = makeTask({ id: "t9", discussion_id: "c1", project_id: "p7" });
      api.implementDiscussion.mockResolvedValue({ task, discussion: { ...planned, task_id: "t9" } });
      await showChat(planned);
      await click(withText(panel(), "button", "New or import…"));
      expect(useStore.getState()).toMatchObject({ importOpen: true, importFor: "c1" });
      // What the dialog does once the project is there.
      await act(async () => {
        useStore.setState({ projects: [makeProject({ id: "p1", name: "shop" }), makeProject({ id: "p7", name: "fresh" })] });
        useStore.getState().setPlanProject("c1", "p7");
        useStore.getState().setImportOpen(false);
      });
      expect(useStore.getState().importFor).toBeNull();
      expect(panel().querySelector("select")!.value).toBe("p7");
      await click(withText(panel(), "button", "Carry out this plan"));
      expect(api.implementDiscussion).toHaveBeenCalledWith("c1", "p7");
    });

    it("shows what each reply took, and nothing where that is not known", async () => {
      await showChat({ ...chat, messages: [
        said("m1", "An idea"), answered("m2", "One."), said("m3", "More"),
        answered("m4", "Two.", { usage: { prompt: 2500, completion: 1200 } }),
      ] });
      const replies = [...page.host.querySelectorAll("li[data-role=assistant]")];
      expect(replies[0].querySelector("[data-usage]")).toBeNull();
      const shown = replies[1].querySelector<HTMLElement>("[data-usage]")!;
      expect(shown.textContent).toBe("3.7k tokens");
      expect(shown.title).toBe("2,500 tokens in, 1,200 out");
    });

    it("tells two projects with the same name apart where one is picked", async () => {
      useStore.setState({
        projects: [
          makeProject({ id: "p1", name: "api", root: "/work/api" }),
          makeProject({ id: "p2", name: "api", root: "/clients/api" }),
          makeProject({ id: "p3", name: "shop", root: "/work/shop" }),
        ],
      });
      await showChat(planned);
      expect([...panel().querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Choose a project…", "api · work", "api · clients", "shop"]);
    });

    it("says a task in a plain folder writes straight into it, once that project is the one picked", async () => {
      useStore.setState({
        projects: [makeProject({ id: "p1", name: "shop" }), makeProject({ id: "p2", name: "notes", root: "/work/notes", is_repo: false })],
      });
      await showChat(planned);
      expect(panel().textContent).not.toContain("writes straight into its folder");
      const select = panel().querySelector("select")!;
      await act(async () => {
        select.value = "p2";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(panel().textContent).toContain("writes straight into its folder");
    });

    it("asks for a project to be imported when there is none to carry the plan out in", async () => {
      useStore.setState({ projects: [], importOpen: false });
      await showChat(planned);
      expect(panel().textContent).toContain("Carrying out a plan needs a project");
      expect(panel().querySelector("select")).toBeNull();
      expect(withText(panel(), "button", "Carry out this plan")).toBeUndefined();
      expect(withText(panel(), "button", "Only save to Artifacts")).toBeUndefined();

      await click(withText(panel(), "button", "New or import…"));
      expect(useStore.getState().importOpen).toBe(true);
      expect(api.implementDiscussion).not.toHaveBeenCalled();
    });

    it("offers the task once the plan is carried out, and no project to pick", async () => {
      await showChat({ ...planned, task_id: "t9" });
      expect(panel().querySelector("select")).toBeNull();
      await click(withText(panel(), "button", "Open the task carrying it out"));
      expect(useStore.getState().selected).toBe("t9");
    });
  });

  it("says a discussion that does not exist is not there: no project named, nothing to type into", async () => {
    api.getDiscussion.mockRejectedValue(new ApiError(404, "no such discussion"));
    useStore.setState({ threads: {}, discussions: [] });
    page = await mount(<DiscussionPage id="gone" />);
    expect(page.host.querySelector("h1")?.textContent).toBe("This discussion is no longer here");
    expect(page.host.querySelector("textarea")).toBeNull();
    expect(page.host.querySelector("header")).toBeNull();
    expect(page.host.textContent).not.toContain("shop");
    expect(page.host.querySelector("[role=alert]")).toBeNull();
  });

  it("reads a discussion again by itself when the backend comes back", async () => {
    api.getDiscussion.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(open);
    useStore.setState({ threads: {}, discussions: [] });
    page = await mount(<DiscussionPage id="d1" />);
    expect(page.host.querySelector("[role=alert]")).not.toBeNull();
    expect(page.host.querySelectorAll("ol > li")).toHaveLength(0);

    await act(async () => useStore.setState({ reconnects: 1 }));
    await flush();
    expect(api.getDiscussion).toHaveBeenCalledTimes(2);
    expect(page.host.querySelectorAll("ol > li")).toHaveLength(2);
    expect(page.host.querySelector("[role=alert]")).toBeNull();
  });

  it("reads a discussion that is opened without being loaded yet", async () => {
    api.getDiscussion.mockResolvedValue(open);
    useStore.setState({ threads: {}, discussions: [] });
    page = await mount(<DiscussionPage id="d1" />);
    expect(api.getDiscussion).toHaveBeenCalledWith("d1");
    expect(page.host.querySelectorAll("ol > li")).toHaveLength(2);
  });
});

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
  id, role: "user", agent: "", kind: "reply", content, read: [], created_at: "2026-01-01T00:00:00", ...patch,
});
const answered = (id: string, content: string, patch: Partial<DiscussionMessage> = {}) =>
  said(id, content, { role: "assistant", agent: "Atlas", ...patch });

describe("a discussion", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const api = {
    getDiscussion: vi.fn(),
    postMessage: vi.fn(),
    createDiscussion: vi.fn(),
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

  it("reads a discussion that is opened without being loaded yet", async () => {
    api.getDiscussion.mockResolvedValue(open);
    useStore.setState({ threads: {}, discussions: [] });
    page = await mount(<DiscussionPage id="d1" />);
    expect(api.getDiscussion).toHaveBeenCalledWith("d1");
    expect(page.host.querySelectorAll("ol > li")).toHaveLength(2);
  });
});

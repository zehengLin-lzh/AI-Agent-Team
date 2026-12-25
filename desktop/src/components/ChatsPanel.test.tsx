// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { ApiError, type ApiClient } from "../api/client";
import { useStore } from "../state/store";
import { click, makeDiscussion, makeProject, mount, withText } from "../testing";
import type { DiscussionSummary } from "../types";
import { ChatsPanel } from "./ChatsPanel";

const chat = (id: string, title: string, day: number, patch: Partial<DiscussionSummary> = {}): DiscussionSummary => ({
  id, project_id: null, title, created_at: "2026-01-01T00:00:00", updated_at: `2026-01-0${day}T00:00:00`,
  pending: false, task_id: null, ...patch,
});

describe("the chats panel", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const api = { deleteDiscussion: vi.fn(async () => null), getDiscussion: vi.fn(), getProject: vi.fn() };
  const rows = () => [...page.host.querySelectorAll("ul > li")];
  const titles = () => rows().map((li) => li.querySelector("span")?.textContent);
  const trash = (title: string) => page.host.querySelector<HTMLButtonElement>(`button[aria-label='Delete the chat “${title}”']`);
  const show = async (discussions: DiscussionSummary[]) => {
    useStore.setState({ discussions });
    page = await mount(<ChatsPanel onNavigate={() => {}} />);
  };

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.clear();
    history.replaceState(null, "", "#/");
    for (const mock of Object.values(api)) mock.mockClear();
    api.deleteDiscussion.mockResolvedValue(null);
    // Opened, a chat is read in full: the same chat, as the list has it.
    api.getDiscussion.mockImplementation(async (id: string) =>
      makeDiscussion({ ...useStore.getState().discussions.find((d) => d.id === id), id }));
    useStore.setState({
      api: api as unknown as ApiClient, backend: null, projects: [makeProject({ id: "p1" })], tasks: [],
      threads: {}, tabs: [], selected: null, page: null,
    });
  });
  afterEach(() => page.unmount());

  it("lists the chats that belong to no project, most recent first, and none of a project's discussions", async () => {
    await show([
      chat("c1", "Tabs or spaces", 2),
      chat("d1", "How to find tasks", 5, { project_id: "p1" }),
      chat("c2", "Name for the app", 4),
    ]);
    expect(page.host.querySelector("nav")?.getAttribute("aria-label")).toBe("Chats");
    expect(titles()).toEqual(["Name for the app", "Tabs or spaces"]);
    expect(page.host.textContent).not.toContain("How to find tasks");
  });

  it("says when each was last touched, and marks one whose reply is being written", async () => {
    await show([chat("c1", "Tabs or spaces", 2), chat("c2", "Name for the app", 4, { pending: true })]);
    expect(rows()[0].textContent).toContain("Writing a reply");
    expect(rows()[0].querySelector(".breathe")).not.toBeNull();
    expect(rows()[1].querySelector(".breathe")).toBeNull();
    expect(rows()[1].textContent).not.toBe("Tabs or spaces");
  });

  it("says what chats are when there are none, and starts one from there or from the plus", async () => {
    await show([chat("d1", "How to find tasks", 5, { project_id: "p1" })]);
    expect(rows()).toHaveLength(0);
    expect(page.host.textContent).toContain("belong to no project");
    expect(page.host.textContent).toContain("read and change no files");

    await click(withText(page.host, "button", "Start a chat"));
    expect(useStore.getState().page).toEqual({ kind: "newChat" });

    await act(async () => useStore.getState().select(null));
    await click(page.host.querySelector("button[aria-label='New chat']"));
    expect(useStore.getState().page).toEqual({ kind: "newChat" });
    expect(location.hash).toBe("#/chat/new");
  });

  it("opens a chat, and marks the one that is open", async () => {
    await show([chat("c1", "Tabs or spaces", 2), chat("c2", "Name for the app", 4)]);
    await click(withText(page.host, "li button", "Tabs or spaces"));
    expect(useStore.getState().page).toEqual({ kind: "discussion", id: "c1" });
    expect(withText(page.host, "li button", "Tabs or spaces")?.getAttribute("aria-current")).toBe("true");
    expect(withText(page.host, "li button", "Name for the app")?.getAttribute("aria-current")).toBeNull();
  });

  it("asks once before deleting a chat, and keeps it when the answer is no", async () => {
    await show([chat("c1", "Tabs or spaces", 2), chat("c2", "Name for the app", 4)]);
    // The control is a button of its own, so the keyboard reaches it.
    expect(trash("Tabs or spaces")?.tagName).toBe("BUTTON");

    await click(trash("Tabs or spaces"));
    const asked = page.host.querySelector<HTMLElement>("li[data-confirm]")!;
    expect(asked.textContent).toContain("Delete the chat “Tabs or spaces”?");
    expect(api.deleteDiscussion).not.toHaveBeenCalled();
    // The way out has the focus: a second Enter does not delete.
    expect(document.activeElement?.textContent).toBe("Keep it");

    await click(withText(asked, "button", "Keep it"));
    expect(api.deleteDiscussion).not.toHaveBeenCalled();
    expect(titles()).toEqual(["Name for the app", "Tabs or spaces"]);
    expect(page.host.querySelector("li[data-confirm]")).toBeNull();
  });

  it("deletes a chat once that is confirmed, and closes its tab", async () => {
    await show([chat("c1", "Tabs or spaces", 2), chat("c2", "Name for the app", 4)]);
    await click(withText(page.host, "li button", "Tabs or spaces"));
    expect(useStore.getState().tabs).toEqual(["discussion:c1"]);

    await click(trash("Tabs or spaces"));
    await click(withText(page.host.querySelector("li[data-confirm]")!, "button", "Delete"));

    expect(api.deleteDiscussion).toHaveBeenCalledWith("c1");
    expect(titles()).toEqual(["Name for the app"]);
    const state = useStore.getState();
    expect(state.tabs).toEqual([]);
    expect(state.page).toBeNull();
    expect(state.threads.c1).toBeUndefined();
    // No project was involved, so none is read again.
    expect(api.getProject).not.toHaveBeenCalled();
  });

  it("says why a chat could not be deleted and leaves it in the list", async () => {
    api.deleteDiscussion.mockRejectedValue(new ApiError(409, "a reply is still being written"));
    await show([chat("c1", "Tabs or spaces", 2)]);
    await click(trash("Tabs or spaces"));
    await click(withText(page.host.querySelector("li[data-confirm]")!, "button", "Delete"));
    expect(page.host.querySelector("[role=alert]")?.textContent).toContain("a reply is still being written");
    expect(useStore.getState().discussions.map((d) => d.id)).toEqual(["c1"]);
  });
});

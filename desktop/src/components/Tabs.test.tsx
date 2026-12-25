// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import type { ApiClient } from "../api/client";
import { useStore } from "../state/store";
import { click, makeDiscussion, makeProject, makeTask, mount } from "../testing";
import { Tabs } from "./Tabs";

describe("the tab strip", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const tabs = () => [...page.host.querySelectorAll<HTMLElement>("[role=tab]")];
  const names = () => tabs().map((tab) => tab.textContent || tab.getAttribute("aria-label"));
  const current = () => tabs().filter((tab) => tab.getAttribute("aria-selected") === "true").map((tab) => tab.textContent);

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.clear();
    useStore.setState({
      backend: null, api: { getDiscussion: vi.fn(async () => makeDiscussion({ id: "d1", title: "How to find tasks" })) } as unknown as ApiClient,
      tasks: [makeTask({ id: "t1", title: "Add login" })],
      projects: [makeProject({ id: "p1", name: "shop" })],
      discussions: [makeDiscussion({ id: "d1", title: "How to find tasks" })],
      threads: {}, selected: null, page: { kind: "project", id: "p1", page: "rules" },
      tabs: ["t1", "project:p1:rules", "discussion:d1", "discussion:gone", "project:gone:docs"],
    });
    page = await mount(<Tabs />);
  });
  afterEach(() => page.unmount());

  it("shows tasks, project pages and discussions side by side, and leaves out what is gone", () => {
    expect(names()).toEqual(["Add login", "Rules · shop", "How to find tasks", "New task"]);
    expect(current()).toEqual(["Rules · shop"]);
  });

  it("goes to whatever tab is clicked", async () => {
    await click(tabs()[2]);
    expect(useStore.getState().page).toEqual({ kind: "discussion", id: "d1" });
    expect(current()).toEqual(["How to find tasks"]);

    await click(tabs()[0]);
    expect(useStore.getState().selected).toBe("t1");
    expect(useStore.getState().page).toBeNull();
    expect(current()).toEqual(["Add login"]);
  });

  it("closes a page's tab like a task's", async () => {
    await click(page.host.querySelector("button[aria-label='Close “Rules · shop”']"));
    expect(names()).toEqual(["Add login", "How to find tasks", "New task"]);
    // The neighbour takes its place.
    expect(current()).toEqual(["How to find tasks"]);
  });

  it("shows a new chat as the last tab while it is the form in view, and a chat that was started like a discussion", async () => {
    await act(async () => useStore.getState().show({ kind: "newChat" }));
    expect(current()).toEqual(["New chat"]);
    expect(names().at(-1)).toBe("New task");

    await act(async () => {
      useStore.setState({
        discussions: [
          makeDiscussion({ id: "d1", title: "How to find tasks" }),
          makeDiscussion({ id: "c1", project_id: null, title: "Tabs or spaces" }),
        ],
      });
      useStore.getState().show({ kind: "discussion", id: "c1" });
    });
    expect(current()).toEqual(["Tabs or spaces"]);
    expect(tabs().find((tab) => tab.textContent === "Tabs or spaces")?.title).toBe("Tabs or spaces — Chat");
    expect(tabs().find((tab) => tab.textContent === "How to find tasks")?.title).toBe("How to find tasks — Discussion");
  });

  it("shows the form that is open as the last tab: a new task, or a new discussion", async () => {
    await act(async () => useStore.getState().select(null));
    expect(current()).toEqual(["New task"]);
    expect(tabs()).toHaveLength(4);

    await act(async () => useStore.getState().show({ kind: "newDiscussion", project: "p1" }));
    expect(current()).toEqual(["New discussion"]);
    // Starting a task is still one click away.
    expect(names().at(-1)).toBe("New task");
  });
});

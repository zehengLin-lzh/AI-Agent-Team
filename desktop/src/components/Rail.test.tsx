// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import i18n from "../i18n";
import { useStore } from "../state/store";
import { click, makeDiscussion, makeTask, mount } from "../testing";
import { ChatsPanel } from "./ChatsPanel";
import { Rail } from "./Rail";
import { Sidebar } from "./Sidebar";

/** The rail beside the panel it switches, wired as the app wires them. */
function Shell({ waiting = 0 }: { waiting?: number }) {
  const layout = useStore((s) => s.layout);
  const togglePanel = useStore((s) => s.togglePanel);
  return (
    <>
      <Rail
        panel={layout.sidebarOpen ? layout.panel : null}
        waiting={waiting}
        onPanel={togglePanel}
        onSearch={() => {}}
        onSettings={() => {}}
      />
      {layout.sidebarOpen &&
        (layout.panel === "chats" ? <ChatsPanel onNavigate={() => {}} /> : <Sidebar onNavigate={() => {}} />)}
    </>
  );
}

describe("the rail", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const rail = () => page.host.querySelector<HTMLElement>("nav[aria-label=Panels]")!;
  const button = (label: string) => rail().querySelector<HTMLButtonElement>(`button[aria-label='${label}']`)!;
  const pressed = () =>
    [...rail().querySelectorAll("button[aria-pressed=true]")].map((b) => b.getAttribute("aria-label"));
  const panel = () => page.host.querySelector("nav:not([aria-label=Panels])")?.getAttribute("aria-label") ?? null;
  const saved = () => JSON.parse(localStorage.getItem("matAgent.layout")!);

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.clear();
    useStore.getState().setLayout({ sidebarOpen: true, panel: "tasks" });
    useStore.setState({
      tasks: [makeTask({ id: "t1", title: "Add login" })], projects: [], timelines: {}, selected: null, page: null,
      discussions: [makeDiscussion({ id: "c1", project_id: null, title: "Tabs or spaces" })],
      collapsedProjects: [], collapsedSections: [],
    });
    page = await mount(<Shell />);
  });
  afterEach(() => page.unmount());

  it("has the chats directly under the task list", () => {
    const labels = [...rail().querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
    expect(labels.slice(0, 2)).toEqual(["Task list", "Chat"]);
  });

  it("shows the tasks to begin with, and the chats in their place when asked", async () => {
    expect(panel()).toBe("Tasks");
    expect(pressed()).toEqual(["Task list"]);
    expect(page.host.textContent).toContain("Add login");

    await click(button("Chat"));
    expect(panel()).toBe("Chats");
    expect(pressed()).toEqual(["Chat"]);
    expect(page.host.textContent).toContain("Tabs or spaces");
    expect(page.host.textContent).not.toContain("Add login");

    await click(button("Task list"));
    expect(panel()).toBe("Tasks");
    expect(pressed()).toEqual(["Task list"]);
  });

  it("hides the side panel when the button of the list shown is pressed again, and brings it back", async () => {
    await click(button("Chat"));
    await click(button("Chat"));
    expect(panel()).toBeNull();
    expect(pressed()).toEqual([]);
    expect(useStore.getState().layout.sidebarOpen).toBe(false);

    // Hidden, either button brings its own list back.
    await click(button("Chat"));
    expect(panel()).toBe("Chats");
    await click(button("Task list"));
    await click(button("Task list"));
    expect(panel()).toBeNull();
    await click(button("Task list"));
    expect(panel()).toBe("Tasks");
  });

  it("remembers which list was chosen", async () => {
    await click(button("Chat"));
    expect(saved()).toMatchObject({ panel: "chats", sidebarOpen: true });
    await click(button("Chat"));
    expect(saved()).toMatchObject({ panel: "chats", sidebarOpen: false });
    await click(button("Task list"));
    expect(saved()).toMatchObject({ panel: "tasks", sidebarOpen: true });
  });

  it("says a task is waiting whenever the task list is not the one in sight", async () => {
    await page.rerender(<Shell waiting={1} />);
    const dot = () => button("Task list").querySelector("span.bg-wait");
    expect(dot()).toBeNull();
    await click(button("Chat"));
    expect(dot()).not.toBeNull();
    await click(button("Chat"));
    expect(dot()).not.toBeNull();
  });
});

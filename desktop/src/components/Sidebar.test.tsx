// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { useStore } from "../state/store";
import { makeTask } from "../testing";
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

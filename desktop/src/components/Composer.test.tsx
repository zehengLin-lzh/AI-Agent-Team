// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import type { ApiClient } from "../api/client";
import { useStore } from "../state/store";
import { makeProject } from "../testing";
import type { RepoStatus } from "../types";
import { Composer } from "./Composer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const missing: RepoStatus = { exists: false, is_repo: false, can_isolate: false, branch: null, dirty_files: 0 };
const plain: RepoStatus = { ...missing, exists: true };

describe("the new task form", () => {
  let host: HTMLDivElement;
  let root: Root;
  let repoStatus: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    repoStatus = vi.fn();
    useStore.setState({
      api: { repoStatus } as unknown as ApiClient,
      connection: "ok",
      composeFolder: "/projects/gone",
      recentFolders: [],
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  const start = () => host.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const type = (text: string) => {
    const box = host.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const settle = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
  };
  const show = async () => {
    await act(async () => {
      root.render(<Composer />);
    });
    await act(async () => type("write hello.txt"));
    await settle();
  };

  it("will not start a task in a folder that is not there", async () => {
    repoStatus.mockResolvedValue(missing);
    await show();
    expect(host.textContent).toContain("This folder does not exist.");
    expect(start().disabled).toBe(true);
  });

  it("starts tasks that write: there is no plan-only choice, and talking it through is a discussion", async () => {
    repoStatus.mockResolvedValue(plain);
    const createTask = vi.fn(async () => {});
    useStore.setState({
      createTask,
      meta: { name: "", version: "", modes: ["thinking", "coding", "brainstorming", "architecture"], token_required: false },
    } as never);
    await show();
    expect(host.querySelector("input[type=checkbox]")).toBeNull();
    expect([...host.querySelectorAll("option")].map((o) => o.value)).toEqual(["thinking", "coding", "architecture"]);

    await act(async () => start().click());
    expect(createTask).toHaveBeenCalledWith({
      prompt: "write hello.txt", mode: "coding", execution_path: "/projects/gone", plan_only: false,
    });
  });

  it("asks for a folder before it starts", async () => {
    const createTask = vi.fn(async () => {});
    useStore.setState({ createTask, composeFolder: "" } as never);
    await show();
    await act(async () => start().click());
    expect(createTask).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Choose a project folder.");
  });

  it("takes the request for a folder back once one is being typed", async () => {
    useStore.setState({ createTask: vi.fn(async () => {}), composeFolder: "" } as never);
    await show();
    await act(async () => start().click());
    expect(host.textContent).toContain("Choose a project folder.");
    const folder = host.querySelector<HTMLInputElement>("#project-folder")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(folder, "/work/shop");
      folder.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).not.toContain("Choose a project folder.");
  });

  it("suggests the projects already known, then other folders used lately, each once", async () => {
    repoStatus.mockResolvedValue(plain);
    useStore.setState({
      projects: [makeProject({ id: "p1", root: "/work/shop" }), makeProject({ id: "p2", root: "/work/blog" })],
      recentFolders: ["/work/blog", "/tmp/scratch"],
    });
    await show();
    const folder = host.querySelector<HTMLInputElement>("#project-folder")!;
    const list = host.querySelector(`datalist#${folder.getAttribute("list")}`)!;
    expect([...list.querySelectorAll("option")].map((o) => o.value)).toEqual(["/work/shop", "/work/blog", "/tmp/scratch"]);
  });

  it("does not start on Ctrl+Enter while an input method is still composing", async () => {
    repoStatus.mockResolvedValue(plain);
    const createTask = vi.fn(async () => {});
    useStore.setState({ createTask, composeFolder: "/work/shop" } as never);
    await show();
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        host.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true, ...init }));
      });
    await press({ isComposing: true });
    await press({ keyCode: 229 });
    expect(createTask).not.toHaveBeenCalled();
    await press({ keyCode: 13 });
    expect(createTask).toHaveBeenCalledTimes(1);
  });

  it("looks again when the window comes back, so a folder that reappeared can be used", async () => {
    repoStatus.mockResolvedValue(missing);
    await show();
    expect(start().disabled).toBe(true);

    repoStatus.mockResolvedValue(plain);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(host.textContent).not.toContain("This folder does not exist.");
    expect(start().disabled).toBe(false);
  });

  it("starts in a folder that exists, and says what will happen to it", async () => {
    repoStatus.mockResolvedValue(plain);
    await show();
    expect(start().disabled).toBe(false);
    expect(host.textContent).toContain("saves its files straight into this folder");
  });

  it("will not start in a repository that git cannot open, and says what to install", async () => {
    repoStatus.mockResolvedValue({ ...plain, git_problem: "missing" });
    await show();
    expect(host.textContent).toContain("xcode-select --install");
    expect(host.textContent).not.toContain("written straight");
    expect(start().disabled).toBe(true);

    repoStatus.mockResolvedValue({ ...plain, git_problem: "refused", git_detail: "fatal: dubious ownership" });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(host.textContent).toContain("fatal: dubious ownership");
    expect(start().disabled).toBe(true);
  });

  it("takes back what it refused once the form changes", async () => {
    // No folder and not plan-only: refused, with a message that used to stay
    // on the page after a folder had been chosen.
    useStore.setState({ composeFolder: "" });
    repoStatus.mockResolvedValue(null);
    await show();
    await act(async () => start().click());
    expect(host.querySelector("[role=alert]")?.textContent).toBeTruthy();

    await act(async () => useStore.getState().setComposeFolder("/projects/shop"));
    await settle();
    expect(host.querySelector("[role=alert]")).toBeNull();
  });
});

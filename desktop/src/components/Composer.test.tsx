// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import type { ApiClient } from "../api/client";
import { useStore } from "../state/store";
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

  it("says so for a plan too, which would read the folder", async () => {
    repoStatus.mockResolvedValue(missing);
    await show();
    await act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    expect(host.textContent).toContain("This folder does not exist.");
    expect(start().disabled).toBe(true);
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

  it("starts in a folder that exists, and keeps the folder note to runs that write", async () => {
    repoStatus.mockResolvedValue(plain);
    await show();
    expect(start().disabled).toBe(false);
    expect(host.textContent).toContain("Not a git repository");
    await act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    expect(host.textContent).not.toContain("Not a git repository");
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

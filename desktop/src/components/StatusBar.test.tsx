// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { useStore } from "../state/store";
import { makeTask } from "../testing";
import { StatusBar } from "./StatusBar";

vi.mock("./ModelPicker", () => ({ ModelPicker: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("how much is going on, in the status bar", () => {
  let host: HTMLDivElement;
  let root: Root;

  const show = (statuses: string[]) =>
    act(async () => {
      useStore.setState({
        tasks: statuses.map((status, i) => makeTask({ id: `t${i}`, status: status as never })),
        timelines: {},
        selected: null,
      });
      root.render(<StatusBar />);
    });

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("counts only tasks that are running as running", async () => {
    // Queued tasks and tasks waiting for an answer were counted in "4 tasks running".
    await show(["running", "running", "queued", "queued", "waiting_for_user", "completed"]);
    expect(host.textContent).toContain("2 tasks running, 2 queued");
    expect(host.textContent).not.toContain("4 tasks");
  });

  it("says so when everything is queued, and nothing when nothing is going on", async () => {
    await show(["queued"]);
    expect(host.textContent).toContain("1 queued");
    expect(host.textContent).not.toContain("running");
    await show(["waiting_for_user", "completed"]);
    expect(host.textContent).not.toMatch(/running|queued/);
  });

  it("says it in Chinese", async () => {
    await i18n.changeLanguage("zh");
    await show(["running", "queued"]);
    expect(host.textContent).toContain("1 个任务在跑，1 个在排队");
  });
});

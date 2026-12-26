// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { useStore } from "../state/store";
import { makeDiscussion, makeTask } from "../testing";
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

  it("says what the conversation in view has taken, and when that is not all of it", async () => {
    const said = (id: string, usage: { prompt: number; completion: number } | null) => ({
      id, role: "assistant" as const, agent: "Atlas", kind: "reply" as const, content: "x", read: [], usage, created_at: "",
    });
    const talk = (...messages: ReturnType<typeof said>[]) =>
      act(async () => useStore.setState({
        page: { kind: "discussion", id: "c1" }, threads: { c1: makeDiscussion({ id: "c1", messages }) },
      }));
    await show([]);
    await talk(said("a", { prompt: 2000, completion: 500 }), said("b", { prompt: 3000, completion: 700 }));
    expect(host.textContent).toContain("6200 tokens in this conversation");
    expect(host.textContent).not.toContain("At least");
    await talk(said("a", null), said("b", { prompt: 3000, completion: 700 }));
    expect(host.textContent).toContain("At least 3700 tokens in this conversation");
    await talk(said("a", null));
    expect(host.textContent).not.toContain("tokens");
    act(() => useStore.setState({ page: null, threads: {} }));
  });

  it("says it in Chinese", async () => {
    await i18n.changeLanguage("zh");
    await show(["running", "queued"]);
    expect(host.textContent).toContain("1 个任务在跑，1 个在排队");
  });
});

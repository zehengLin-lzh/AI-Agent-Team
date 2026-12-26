// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import type { ApiClient } from "../api/client";
import { applyEvents, emptyTimeline } from "../state/timeline";
import { useStore } from "../state/store";
import { click, makeProject, makeTask, mount, withText } from "../testing";
import type { ArtifactSummary, TaskEvent } from "../types";
import { TaskView } from "./TaskView";

const kept: ArtifactSummary = {
  id: "a1", project_id: "p1", task_id: "t1", discussion_id: null, kind: "plan", title: "Tags", agent: "Atlas",
  created_at: "2026-01-01T00:00:00", buildable: true,
};
const run = (stages: string[]) => applyEvents(emptyTimeline(), ([
  ["user_message", { content: "Plan only: tags" }], ["stages", { stages }],
  ["agent_start", { agent: "PLAN_ATLAS", display_name: "Atlas" }],
  ["agent_text", { agent: "PLAN_ATLAS", content: "1. Add tags" }], ["agent_done", { agent: "PLAN_ATLAS" }],
  ["complete", {}], ["task_status", { status: "completed" }],
] as [string, Record<string, unknown>][]).map(([type, data], i) => ({ seq: i + 1, type, data, ts: `2026-01-01T00:00:0${i}` }) as TaskEvent));

describe("the plan a task stopped at", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const artifacts = vi.fn(async () => [kept]);
  const buildPlan = vi.fn(async () => {});
  const open = async (stages: string[], found = [kept]) => {
    artifacts.mockImplementation(async () => found);
    useStore.setState({
      api: { artifacts } as unknown as ApiClient, buildPlan, projects: [makeProject({ id: "p1", is_repo: false })],
      tasks: [makeTask({ id: "t1", status: "completed", project_id: "p1" })], timelines: { t1: run(stages) },
    });
    page = await mount(<TaskView taskId="t1" />);
  };
  const button = () => withText(page.host, "button", "Carry out this plan");

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    artifacts.mockClear();
    buildPlan.mockClear();
  });
  afterEach(() => page.unmount());

  it("can be built from the task's result", async () => {
    await open(["planner"]);
    expect(page.host.textContent).toContain("writes straight into its folder");
    await click(button());
    expect(buildPlan).toHaveBeenCalledExactlyOnceWith("p1", "a1");
  });

  it("once built, leads to the task instead, and is offered again when that work is thrown away", async () => {
    const select = vi.fn();
    useStore.setState({ select });
    await open(["planner"]);
    artifacts.mockImplementation(async () => [{ ...kept, buildable: false, built_by: "t9" }]);
    const t9 = makeTask({ id: "t9", project_id: "p1", status: "completed", review: "pending" });
    await act(async () => useStore.setState((s) => ({ tasks: [t9, ...s.tasks] })));
    expect(button()).toBeUndefined();
    await click(withText(page.host, "button", "Open the task carrying it out"));
    expect(select).toHaveBeenCalledExactlyOnceWith("t9");

    artifacts.mockImplementation(async () => [kept]);
    await act(async () => useStore.setState((s) => ({ tasks: s.tasks.map((t) => (t.id === "t9" ? { ...t, review: "discarded" as const } : t)) })));
    expect(button()).toBeDefined();
  });

  it("is not offered for a task that built it, nor when it was not kept", async () => {
    await open(["planner", "executor", "reviewer"]);
    expect(button()).toBeUndefined();
    expect(artifacts).not.toHaveBeenCalled();
    page.unmount();
    await open(["planner"], [{ ...kept, task_id: "t2" }, { ...kept, buildable: false }]);
    expect(button()).toBeUndefined();
  });
});

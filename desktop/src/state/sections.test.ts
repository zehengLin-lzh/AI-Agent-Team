import { describe, expect, it } from "vitest";
import { parseBrief, readableText, stageOf } from "./sections";

describe("stageOf", () => {
  it("places named and legacy agents in their stage", () => {
    expect(["ORCH_LUMUSI", "ORCHESTRATOR", "THINK_SOREN", "CHALLENGER", "PLAN_ATLAS", "REFINER",
      "EXEC_KAI", "CODE_EXECUTOR", "REV_QUINN", "REVIEWER", "MEMORY"].map(stageOf)).toEqual([
      "understand", "understand", "analyze", "analyze", "plan", "plan",
      "build", "build", "review", "review", "other",
    ]);
  });
});

describe("readableText", () => {
  it("drops the handoff block agents append for the next stage", () => {
    expect(readableText("Plan.\n\n---HANDOFF--- status: pass flags: [] ---END_HANDOFF---")).toBe("Plan.");
  });
  it("drops an unfinished block while the agent is still writing it", () => {
    expect(readableText("Plan.\n---HANDOFF--- status: pa")).toBe("Plan.");
    expect(readableText("Plan.\n---QUESTIONS---\nQ: Which")).toBe("Plan.");
  });
  it("drops the question block, the waiting line and the routing line", () => {
    expect(readableText(
      "Brief.\n\n-> Routing to: THINKER\n\n---QUESTIONS---\nQ: Which?\n- A\n---END_QUESTIONS---",
    )).toBe("Brief.");
    expect(readableText("Brief.\n\nWAITING_FOR_USER: answer the 5 questions above.\n\n")).toBe("Brief.");
    expect(readableText("Brief.\n→ Routing to: PLANNER")).toBe("Brief.");
  });
  it("drops the agent's own name from the top, and only from the top", () => {
    expect(readableText("[Lumusi]\nUnderstanding: x")).toBe("Understanding: x");
    expect(readableText("See [the docs] for more.\n[Lumusi] said so.")).toBe("See [the docs] for more.\n[Lumusi] said so.");
  });
  it("turns a label on a line of its own into a heading", () => {
    expect(readableText("Tasks:\n1. One\n\nImplicit requirements:\n- Two\n\nNote: stays as it is.")).toBe(
      "#### Tasks\n1. One\n\n#### Implicit requirements\n- Two\n\nNote: stays as it is.",
    );
  });
  it("leaves ordinary text alone", () => {
    expect(readableText("A --- B\n\n---\n\nC")).toBe("A --- B\n\n---\n\nC");
  });
});

describe("parseBrief", () => {
  it("lifts the opening lines out of an orchestrator's text", () => {
    expect(parseBrief("[Lumusi]\nUnderstanding: A startup idea.\nMode: Coding\n\nContext used: none\n\nTasks:\n1. One")).toEqual({
      understanding: "A startup idea.", kind: "Coding", rest: "#### Tasks\n1. One",
    });
  });
  it("reads the bold form and the new label", () => {
    expect(parseBrief("**Understanding:** 一个方向。\n\n**Kind of work:** 产品策略")).toMatchObject({
      understanding: "一个方向。", kind: "产品策略",
    });
  });
  it("is null for text that is not a brief", () => {
    expect(parseBrief("## Recommendation\nBuild this.")).toBeNull();
  });
});

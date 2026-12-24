import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../types";
import { buildSections, parseBrief, readableText, resultOf, secondsBetween, stageOf, tabsOf, workedSeconds } from "./sections";
import { agentName, applyEvents, emptyTimeline, usedTokens } from "./timeline";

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
  it("ends a review before the closing lines the app reads for itself", () => {
    const review = "#### Code review\nnotes.py: CLEAN\n\n=======================================\n\nSummary: Added `pin()`.\nVerdict: APPROVED\n\n---HANDOFF---\nstatus: pass\n---END_HANDOFF---";
    expect(readableText(review)).toBe("#### Code review\nnotes.py: CLEAN");
    expect(readableText("Fine.\n\n**Summary:** It works.\n\n**Verdict:** NEEDS WORK - one test is missing")).toBe("Fine.");
    expect(readableText("Looks right.\nOverall: APPROVED")).toBe("Looks right.");
  });
  it("keeps a Summary line that is not the closing one, and text that only mentions a verdict", () => {
    expect(readableText("Status: COMPLETE\nSummary: Added `pin()`.\nQuality: high")).toBe("Status: COMPLETE\nSummary: Added `pin()`.\nQuality: high");
    expect(readableText("Summary: first pass.\n\nMore checks follow.\n\nVerdict: APPROVED")).toBe("Summary: first pass.\n\nMore checks follow.");
    expect(readableText("The verdict: approved by both reviewers.")).toBe("The verdict: approved by both reviewers.");
  });
  it("sets a report an agent boxed in rules as a heading over a list", () => {
    const review = [
      "Requirement 1: MET", "", "Verdict: APPROVED", "",
      "=======================================", "         DELIVERY REPORT", "=======================================",
      "Status: COMPLETE", "Summary: Added `pin()`.", "Quality: traced line by line.",
      "=======================================", "", "Summary: Added `pin()` and two tests.", "Verdict: APPROVED",
    ].join("\n");
    expect(readableText(review)).toBe(
      "Requirement 1: MET\n\n#### Delivery report\n\n- **Status:** COMPLETE\n- **Summary:** Added `pin()`.\n- **Quality:** traced line by line.",
    );
    // A rule left on its own would turn the line above it into a top heading.
    expect(readableText("All four requirements are met.\n=======================================\nNext.")).toBe("All four requirements are met.\n\nNext.");
    expect(readableText("═══════════\nResult\n═══════════\nIt works.")).toBe("#### Result\n\nIt works.");
  });
  it("leaves rules inside code alone", () => {
    const text = "The run printed this.\n\n```\n==========\n4 passed\n==========\n```";
    expect(readableText(text)).toBe(text);
  });
  it("drops who runs a plan step and calls agents by their names", () => {
    expect(readableText("Step 1: add pin() -> notes.py (MODIFY) -> Executor: EXECUTOR\nStep 2: run tests → Executor: EXEC_KAI"))
      .toBe("Step 1: add pin() -> notes.py (MODIFY)\nStep 2: run tests");
    expect(readableText("One EXECUTOR is enough; REV_QUINN and the PLANNER agree. THINK_SOREN checked."))
      .toBe("One Kai is enough; Quinn and the Atlas agree. Soren checked.");
  });
  it("leaves agent ids alone inside code", () => {
    expect(readableText("Set `ROLE = EXECUTOR` first.\n\n```\nEXECUTOR = 1  # -> Executor: EXECUTOR\n```\n\nThen EXECUTOR runs."))
      .toBe("Set `ROLE = EXECUTOR` first.\n\n```\nEXECUTOR = 1  # -> Executor: EXECUTOR\n```\n\nThen Kai runs.");
    expect(readableText("The EXECUTORS table and MY_REVIEWER stay.")).toBe("The EXECUTORS table and MY_REVIEWER stay.");
  });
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
  it("shows a file the agent wrote out as its name over its content, untouched", () => {
    const text = [
      "Two files.", "",
      "--- FILE: notes/计划.md ---",
      "# Plan", "", "Usage:", "```sh", "run", "```", "-> Routing to: nobody",
      "--- END FILE ---", "",
      "--- FILE: data.csv ---", "```csv", "a,b", "```", "--- END FILE ---", "",
      "Done.",
    ].join("\n");
    expect(readableText(text)).toBe([
      "Two files.", "",
      "**`notes/计划.md`**", "",
      "````", "# Plan", "", "Usage:", "```sh", "run", "```", "-> Routing to: nobody", "````", "",
      "**`data.csv`**", "",
      "```", "a,b", "```", "",
      "Done.",
    ].join("\n"));
  });
  it("keeps a fence that closes the file's own last code block", () => {
    expect(readableText("--- FILE: README.md ---\nRun:\n```sh\nmake\n```\n--- END FILE ---")).toBe(
      "**`README.md`**\n\n````\nRun:\n```sh\nmake\n```\n````",
    );
  });
  it("shows a file still being written as far as it has got", () => {
    expect(readableText("Writing.\n--- FILE: a.py ---\nx = 1\ny =")).toBe(
      "Writing.\n\n**`a.py`**\n\n```\nx = 1\ny =\n```",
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

const run = (events: [string, Record<string, unknown>, string?][]) =>
  applyEvents(emptyTimeline(), events.map(([type, data, ts], i): TaskEvent => ({
    seq: i + 1, type, data, ts: ts ?? "2026-01-01T00:00:00Z",
  })));

describe("tabsOf", () => {
  it("gives every stage a page but understanding and the questions", () => {
    const timeline = run([
      ["task_status", { status: "running" }],
      ["stages", { stages: ["orchestrator", "thinker", "planner"] }],
      ["agent_start", { agent: "ORCH_LUMUSI" }],
      ["agent_done", { agent: "ORCH_LUMUSI" }],
      ["waiting_for_user", { agent: "ORCH_LUMUSI", question: "Which?" }],
      ["task_status", { status: "waiting_for_user" }],
    ]);
    const { steps } = buildSections(timeline);
    expect(steps.map((s) => s.key)).toEqual(["understand", "ask", "analyze", "plan", "result"]);
    expect(tabsOf(steps).map((s) => s.key)).toEqual(["analyze", "plan", "result"]);
  });
});

describe("step states", () => {
  const upTo = (...tail: [string, Record<string, unknown>][]) =>
    buildSections(run([
      ["task_status", { status: "running" }],
      ["stages", { stages: ["thinker", "planner", "executor", "reviewer"] }],
      ["agent_start", { agent: "THINK_SOREN" }],
      ["agent_done", { agent: "THINK_SOREN" }],
      ["agent_start", { agent: "PLAN_ATLAS" }],
      ...tail,
    ])).steps.map((step) => `${step.key}:${step.state}`);

  it("a cancelled run finished only the stages before the one it stopped in", () => {
    expect(upTo(["task_status", { status: "cancelled" }])).toEqual([
      "analyze:done", "plan:stopped", "build:todo", "review:todo", "result:current",
    ]);
  });

  it("the same for a run that failed or was interrupted", () => {
    for (const status of ["failed", "interrupted"]) {
      expect(upTo(["agent_done", { agent: "PLAN_ATLAS" }], ["task_status", { status }])).toEqual([
        "analyze:done", "plan:stopped", "build:todo", "review:todo", "result:current",
      ]);
    }
  });

  it("a run that completed finished every stage, and a running one is on its current stage", () => {
    expect(upTo(["agent_done", { agent: "PLAN_ATLAS" }], ["task_status", { status: "completed" }])).toEqual([
      "analyze:done", "plan:done", "build:done", "review:done", "result:done",
    ]);
    expect(upTo()).toEqual(["analyze:done", "plan:current", "build:todo", "review:todo", "result:todo"]);
  });

  it("a run cancelled before any stage spoke finished none", () => {
    const steps = buildSections(run([
      ["task_status", { status: "running" }],
      ["stages", { stages: ["thinker", "planner"] }],
      ["task_status", { status: "cancelled" }],
    ])).steps.map((step) => `${step.key}:${step.state}`);
    expect(steps).toEqual(["analyze:todo", "plan:todo", "result:current"]);
  });
});

describe("secondsBetween", () => {
  it("counts whole seconds, and nothing when a stamp is missing or they run backwards", () => {
    expect(secondsBetween("2026-01-01T00:00:00Z", "2026-01-01T00:01:52.400Z")).toBe(112);
    expect(secondsBetween("2026-01-01T00:00:00Z", null)).toBeNull();
    expect(secondsBetween(undefined, "2026-01-01T00:00:00Z")).toBeNull();
    expect(secondsBetween("2026-01-01T00:01:00Z", "2026-01-01T00:00:00Z")).toBeNull();
  });
});

describe("resultOf", () => {
  const timeline = run([
    ["user_message", { content: "Add a discount code" }, "2026-01-01T00:00:00Z"],
    ["task_status", { status: "running" }],
    ["agent_start", { agent: "EXEC_KAI", model: "a/sonnet" }],
    ["agent_done", { agent: "EXEC_KAI" }],
    ["file_changes", { files: [{ path: "a.py", is_new: true }] }],
    ["file_changes", { files: [{ path: "a.py", diff: "--- a\n+++ b\n-x\n+y\n+z" }, { path: "b.py" }] }],
    ["status", { phase: "execute", message: "The request names c.py, and the answer does not write it." }],
    ["agent_start", { agent: "REV_QUINN", model: "a/sonnet" }],
    ["agent_done", { agent: "REV_QUINN" }],
    ["outcome", { summary: "Done.", verdict: "approved" }],
    ["task_review", { review: "pending", files: 2, branch: "task/x" }],
    ["task_status", { status: "completed" }, "2026-01-01T00:00:42Z"],
  ]);

  it("keeps the review's closing lines and the run's times", () => {
    expect(timeline.outcome).toEqual({ summary: "Done.", verdict: "approved" });
    const result = resultOf(timeline);
    expect(result.seconds).toBe(42);
    expect(result.models).toEqual(["a/sonnet"]);
    expect(result.reviewed).toBe(true);
    expect(result.end?.status).toBe("completed");
    expect(result.review?.review).toBe("pending");
    expect(result.warnings).toEqual(["The request names c.py, and the answer does not write it."]);
  });

  it("lists a file once, new if it was new when first written, with the lines its diff shows", () => {
    expect(resultOf(timeline).files).toEqual([
      { path: "a.py", status: "added", additions: 2, deletions: 1, diff: "--- a\n+++ b\n-x\n+y\n+z" },
      { path: "b.py", status: "modified", additions: null, deletions: null, diff: undefined },
    ]);
  });

  it("prefers what the task's branch changed", () => {
    const files = resultOf(timeline, [
      { path: "a.py", status: "added", additions: 24, deletions: 0, binary: false, diff: "", truncated: false },
      { path: "logo.png", status: "modified", additions: 0, deletions: 0, binary: true, diff: "", truncated: false },
    ]).files;
    expect(files).toEqual([
      { path: "a.py", status: "added", additions: 24, deletions: 0 },
      { path: "logo.png", status: "modified", additions: null, deletions: null },
    ]);
  });

  it("after the changes were merged, kept or discarded, lists what the run ended with", () => {
    const decided = run([
      ["task_status", { status: "running" }],
      ["agent_start", { agent: "EXEC_KAI" }],
      ["agent_done", { agent: "EXEC_KAI" }],
      ["file_changes", { files: [{ path: "a.py", is_new: true }] }],
      ["task_review", {
        review: "pending", files: 2, branch: "task/x",
        changes: [
          { path: "a.py", status: "added", additions: 24, deletions: 0, binary: false },
          { path: "logo.png", status: "modified", additions: 0, deletions: 0, binary: true },
        ],
      }],
      ["task_status", { status: "completed" }],
      ["task_review", { review: "merged", branch: "task/x", base_branch: "main" }],
    ]);
    const result = resultOf(decided);
    expect(result.review?.review).toBe("merged");
    expect(result.files).toEqual([
      { path: "a.py", status: "added", additions: 24, deletions: 0 },
      { path: "logo.png", status: "modified", additions: null, deletions: null },
    ]);
    // While the branch is still there, what it holds now wins.
    const live = [{ path: "a.py", status: "added" as const, additions: 30, deletions: 0, binary: false, diff: "", truncated: false }];
    expect(resultOf(decided, live).files).toEqual([{ path: "a.py", status: "added", additions: 30, deletions: 0 }]);
  });

  it("an unknown verdict is no verdict", () => {
    expect(run([["outcome", { summary: "x", verdict: "great" }]]).outcome).toEqual({ summary: "x", verdict: "" });
  });
});

describe("a run the review sent back for one round", () => {
  const timeline = run([
    ["task_status", { status: "running" }],
    ["stages", { stages: ["executor", "reviewer"] }],
    ["agent_start", { agent: "EXEC_KAI" }],
    ["token", { agent: "EXEC_KAI", content: "first version" }],
    ["agent_done", { agent: "EXEC_KAI" }],
    ["agent_start", { agent: "REV_QUINN" }],
    ["token", { agent: "REV_QUINN", content: "Dinner is after sunset.\n\nVerdict: NEEDS WORK" }],
    ["agent_done", { agent: "REV_QUINN" }],
    ["status", { phase: "fix", message: "The review asked for changes. Fixing them (one round)." }],
    ["agent_start", { agent: "EXEC_KAI" }],
    ["token", { agent: "EXEC_KAI", content: "revised version" }],
    ["agent_done", { agent: "EXEC_KAI" }],
    ["agent_start", { agent: "REV_QUINN" }],
    ["token", { agent: "REV_QUINN", content: "Fixed.\n\nVerdict: APPROVED" }],
    ["agent_done", { agent: "REV_QUINN" }],
    ["task_status", { status: "completed" }],
  ]);
  const stages = buildSections(timeline).sections.filter((s) => s.kind === "stage");

  it("says under the review why the executor ran again", () => {
    const review = stages.find((s) => s.kind === "stage" && s.stage === "review");
    expect(review?.kind === "stage" && review.notes.map((n) => n.text)).toEqual([
      "The review asked for changes. Fixing them (one round).",
    ]);
  });

  it("keeps one build and one review section, each ending on its last answer", () => {
    expect(stages.map((s) => s.kind === "stage" && [s.stage, s.turns.length])).toEqual([
      ["build", 2], ["review", 2],
    ]);
    const build = stages[0];
    expect(build.kind === "stage" && build.turns.at(-1)?.text).toContain("revised version");
  });

  it("ends with every step done", () => {
    expect(buildSections(timeline).steps.every((s) => s.state === "done")).toBe(true);
  });
});

describe("what the regression of 24 December found", () => {
  const at = (seq: number, second: number, type: string, data: Record<string, unknown>): TaskEvent => ({
    seq, type, ts: `2026-01-01T00:${String(Math.floor(second / 60)).padStart(2, "0")}:${String(second % 60).padStart(2, "0")}Z`, data,
  });

  it("leaves the time spent waiting for answers out of the time a run took", () => {
    const timeline = applyEvents(emptyTimeline(), [
      at(1, 0, "task_status", { status: "running" }),
      at(2, 10, "waiting_for_user", { agent: "ORCH_IVOR", question: "Which?", questions: [] }),
      at(3, 310, "user_reply", { content: "JSON" }),
      at(4, 320, "waiting_for_user", { agent: "ORCH_IVOR", question: "Sure?", questions: [] }),
      at(5, 350, "user_reply", { content: "Yes" }),
      at(6, 400, "task_status", { status: "completed" }),
    ]);
    expect(timeline.waitedMs).toBe(330_000);
    expect(workedSeconds(timeline)).toBe(70);
    expect(resultOf(timeline).seconds).toBe(70);
  });

  it("leaves out the wait of a run cancelled while its question was still open", () => {
    const timeline = applyEvents(emptyTimeline(), [
      at(1, 0, "task_status", { status: "running" }),
      at(2, 10, "waiting_for_user", { agent: "ORCH_IVOR", question: "Which?", questions: [] }),
      at(3, 40, "task_status", { status: "cancelled" }),
    ]);
    expect(workedSeconds(timeline)).toBe(10);
  });

  it("ends an interrupted run at its last sign of life, not when the backend came back", () => {
    const timeline = applyEvents(emptyTimeline(), [
      at(1, 0, "task_status", { status: "running" }),
      at(2, 5, "agent_start", { agent: "ORCH_LUMUSI" }),
      at(3, 42, "agent_done", { agent: "ORCH_LUMUSI", token_stats: { total_tokens: 900 } }),
      // The backend was killed at 42 s and restarted at 89 s.
      at(4, 89, "task_status", { status: "interrupted" }),
    ]);
    expect(workedSeconds(timeline)).toBe(42);
  });

  it("adds up the rounds when a run ends without reporting its total", () => {
    const rounds = [
      at(1, 0, "task_status", { status: "running" }),
      at(2, 1, "agent_start", { agent: "ORCH_LUMUSI" }),
      at(3, 5, "agent_done", { agent: "ORCH_LUMUSI", token_stats: { total_tokens: 1200 } }),
      at(4, 6, "agent_start", { agent: "PLAN_ATLAS" }),
      at(5, 9, "agent_done", { agent: "PLAN_ATLAS", token_stats: { total_tokens: 3400 } }),
    ];
    expect(usedTokens(applyEvents(emptyTimeline(), rounds))).toBe(4600);
    const cancelled = applyEvents(emptyTimeline(), [...rounds, at(6, 10, "task_status", { status: "cancelled" })]);
    expect(usedTokens(cancelled)).toBe(4600);
    // A finished run says its own total, and that is the one shown.
    const finished = applyEvents(emptyTimeline(), [
      ...rounds, at(6, 10, "complete", { token_summary: { total: 4700 } }), at(7, 10, "task_status", { status: "completed" }),
    ]);
    expect(usedTokens(finished)).toBe(4700);
    expect(usedTokens(emptyTimeline())).toBeNull();
    expect(usedTokens(undefined)).toBeNull();
  });

  it("shows the short route's agents under the names of the team members who do their jobs", () => {
    expect(["ORCHESTRATOR", "PLANNER", "EXECUTOR", "REVIEWER"].map((agent) => agentName(agent, agent)))
      .toEqual(["Lumusi", "Atlas", "Kai", "Quinn"]);
    expect(agentName("PLANNER", "")).toBe("Atlas");
    expect(agentName("PLAN_ATLAS", "Atlas")).toBe("Atlas");
    expect(agentName("MEMORY", undefined)).toBe("MEMORY");
    const timeline = applyEvents(emptyTimeline(), [at(1, 0, "agent_start", { agent: "PLANNER", display_name: "PLANNER" })]);
    expect(timeline.items[0]).toMatchObject({ kind: "agent", name: "Atlas" });
  });
});

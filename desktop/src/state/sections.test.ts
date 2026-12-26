import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../types";
import { buildSections, parseBrief, readableText, stepsAsList, resultOf, secondsBetween, stageOf, stageSeconds, tabsOf, workedSeconds } from "./sections";
import { localLabels, localNote, localRefusal, withoutCodeMarks } from "./labels";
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
      .toBe("- **Step 1:** add pin() -> notes.py (MODIFY)\n- **Step 2:** run tests");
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

  it("a stage whose agents answered nothing but errors failed, however the run ended", () => {
    const broken = (agent: string): [string, Record<string, unknown>][] => [
      ["agent_start", { agent }], ["error", { agent, content: "openai API error (401): no" }], ["agent_done", { agent }],
    ];
    const steps = (status: string, ...middle: [string, Record<string, unknown>][]) => buildSections(run([
      ["task_status", { status: "running" }],
      ["stages", { stages: ["thinker", "planner", "executor"] }],
      ...middle,
      ["task_status", { status }],
    ])).steps.map((step) => `${step.key}:${step.state}`);

    expect(steps("failed", ...broken("THINK_SOREN"), ...broken("PLAN_ATLAS"), ...broken("EXEC_KAI")))
      .toEqual(["analyze:failed", "plan:failed", "build:failed", "result:current"]);
    // One agent of a stage that got an answer is enough for the stage.
    expect(steps("completed", ...broken("THINK_SOREN"), ["agent_start", { agent: "THINK_MIKA" }],
      ["token", { agent: "THINK_MIKA", content: "Found it." }], ["agent_done", { agent: "THINK_MIKA" }]))
      .toEqual(["analyze:done", "plan:done", "build:done", "result:done"]);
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

  it("does not list what a failed run left unwritten", () => {
    const failed = run([
      ["task_status", { status: "running" }],
      ["status", { phase: "execute", message: "The request names c.py, and the answer does not write it." }],
      ["task_status", { status: "failed", error: "no key" }],
    ]);
    expect(resultOf(failed).warnings).toEqual([]);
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

  it("leaves the time spent queued for a run slot out of it too", () => {
    // Two other tasks held both slots: 85 s in the queue, 7 s of work.
    const timeline = applyEvents(emptyTimeline(), [
      at(1, 0, "user_message", { content: "What does add() return?" }),
      at(2, 85, "task_status", { status: "running" }),
      at(3, 92, "task_status", { status: "completed" }),
    ]);
    expect(timeline.waitedMs).toBe(85_000);
    expect(workedSeconds(timeline)).toBe(7);
  });

  it("leaves out the wait for a slot after an answer", () => {
    const timeline = applyEvents(emptyTimeline(), [
      at(1, 0, "user_message", { content: "Add a report" }),
      at(2, 0, "task_status", { status: "running" }),
      at(3, 10, "waiting_for_user", { agent: "ORCH_IVOR", question: "Which?", questions: [] }),
      at(4, 30, "task_status", { status: "waiting_for_user" }),
      at(5, 40, "user_reply", { content: "JSON" }),
      at(6, 40, "task_status", { status: "running" }),
      at(7, 40, "task_status", { status: "queued" }),
      at(8, 64, "task_status", { status: "running" }),
      at(9, 100, "task_status", { status: "completed" }),
    ]);
    // 30 s for the answer and 24 s for a slot.
    expect(timeline.waitedMs).toBe(54_000);
    expect(workedSeconds(timeline)).toBe(46);
  });

  it("counts no work for a task cancelled before its turn came", () => {
    const timeline = applyEvents(emptyTimeline(), [
      at(1, 0, "user_message", { content: "x" }),
      at(2, 30, "task_status", { status: "cancelled" }),
    ]);
    expect(workedSeconds(timeline)).toBe(0);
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


describe("the fixed labels of an agent's format, for a reader of the Chinese interface", () => {
  const review = [
    "Completeness check:",
    "- 补两个测试: MET",
    "- 不破坏现有行为: NOT MET -- 少了一个断言",
    "- 文档: PARTIAL",
    "",
    "**Code review**",
    "inventory.py: CLEAN",
    "",
    "========================================",
    "DELIVERY REPORT",
    "========================================",
    "Status: COMPLETE",
    "Quality: 逻辑正确",
  ].join("\n");

  it("shows them in Chinese", () => {
    const shown = readableText(review, "zh");
    expect(shown).toContain("#### 完整性检查");
    expect(shown).toContain("- 补两个测试: 满足");
    expect(shown).toContain("- 不破坏现有行为: 未满足 -- 少了一个断言");
    expect(shown).toContain("- 文档: 部分满足");
    expect(shown).toContain("**代码检查**");
    expect(shown).toContain("inventory.py: 没有问题");
    expect(shown).toContain("#### 交付报告");
    expect(shown).toContain("- **状态:** 完成");
    expect(shown).toContain("- **质量:** 逻辑正确");
    expect(shown).not.toMatch(/\bMET\b|COMPLETE|Completeness/);
  });

  it("leaves them alone in the English interface, and by default", () => {
    expect(readableText(review, "en")).toContain("#### Completeness check");
    expect(readableText(review, "en")).toContain("- 补两个测试: MET");
    expect(readableText(review)).toContain("- **Status:** COMPLETE");
  });

  it("does not touch the same words in a sentence, in code, or in a file", () => {
    const text = [
      "The deadline was MET by the team, and the tests are COMPLETE nonsense.",
      "Use `Status: COMPLETE` in the header.",
      "```",
      "Tests",
      "result: MET",
      "```",
    ].join("\n");
    expect(readableText(text, "zh")).toBe(text);
  });

  it("names the thinker, and says what happens to a file in words", () => {
    const shown = readableText("THINKER 的方案已采纳。\nStep 1: 加函数 -> inventory.py (MODIFY)\nStep 2: 加测试 -> tests/test_x.py (CREATE)", "zh");
    expect(shown).toContain("Soren 的方案已采纳");
    expect(shown).toContain("inventory.py （修改）");
    expect(shown).toContain("tests/test_x.py （新建）");
  });

  it("covers the analysis headings, a file mark with a remark, and the steps of a plan", () => {
    // Seen in a real run of 24 December, after the first labels were done.
    const shown = readableText([
      "Findings (each with its evidence):",
      "1. add() 用了全局计数 -> 不会重复",
      "",
      "**Key insights (with evidence)**",
      "### Self-verification",
      "Notes:",
      "",
      "Step 1: 修改 todo.py -> todo.py (MODIFY)",
      "- Step 2: 只在末尾追加测试 -> tests/test_todo.py (MODIFY, append only)",
      "**Step 3:** 更新说明 -> README.md (CREATE, one line)",
    ].join("\n"), "zh");
    expect(shown).toContain("#### 发现（附依据）");
    expect(shown).toContain("**要点（附依据）**");
    expect(shown).toContain("### 自查");
    expect(shown).toContain("#### 说明");
    expect(shown).toContain("- **第 1 步：** 修改 todo.py -> todo.py （修改）");
    expect(shown).toContain("第 2 步：只在末尾追加测试 -> tests/test_todo.py （修改，只在末尾追加）");
    expect(shown).toContain("**第 3 步：** 更新说明 -> README.md （新建，one line）");
    expect(shown).not.toMatch(/Step \d|MODIFY|Self-verification|Findings/);
  });

  it("covers a mark with a colon, and a step named inside a Chinese sentence", () => {
    const shown = readableText([
      "第一步见下 -> README.md (MODIFY: 追加 2 条说明)",
      "整文件输出 -> todo.py (MODIFY，整文件输出)",
      "Step 3 通过后才进入 Step 4；失败则回到 Step 1 或 `Step 2`。",
      "Go back to Step 1 if it fails.",
    ].join("\n"), "zh");
    expect(shown).toContain("README.md （修改，追加 2 条说明）");
    expect(shown).toContain("todo.py （修改，整文件输出）");
    expect(shown).toContain("第 3 步 通过后才进入 第 4 步；失败则回到 第 1 步 或 `Step 2`。");
    expect(shown).toContain("Go back to Step 1 if it fails.");
  });

  it("names several steps at once the way Chinese does: 第 1–3 步", () => {
    expect(localLabels("- Step 1–3 都改同一个文件 `todo.py`，不并行。", "zh")).toBe("- 第 1–3 步 都改同一个文件 `todo.py`，不并行。");
    expect(localLabels("Step 1 是 Step 2、3 的前置", "zh")).toBe("第 1 步 是 第 2、3 步 的前置");
    expect(localLabels("Step 2/3 的测试要等 Step 1 完成", "zh")).toBe("第 2/3 步 的测试要等 第 1 步 完成");
    expect(localLabels("Step 2/3：两个新测试", "zh")).toBe("第 2/3 步：两个新测试");
    expect(localLabels("可以与 Steps 1-3 并行编写", "zh")).toBe("可以与 第 1-3 步 并行编写");
    // A number that only comes after a step is not part of it.
    expect(localLabels("Step 4 必须在 1–3 完成之后执行。", "zh")).toBe("第 4 步 必须在 1–3 完成之后执行。");
    expect(localLabels("Step 4 中曾误写 15，以 16 为准", "zh")).toBe("第 4 步 中曾误写 15，以 16 为准");
    expect(localLabels("Step 1 - 3 个文件要改", "zh")).toBe("第 1 步 - 3 个文件要改");
    // Code and English sentences stay as written.
    expect(localLabels("见 `Step 1–3`", "zh")).toBe("见 `Step 1–3`");
    expect(localLabels("Steps 1–3 touch one file.", "zh")).toBe("Steps 1–3 touch one file.");
    expect(localLabels("Step 1–3 都改同一个文件", "en")).toBe("Step 1–3 都改同一个文件");
  });

  it("keeps a step's whole number in a plan with phases: Step 0.1, Step 1.x", () => {
    expect(localLabels("- Step 0.1(复杂度:低,可并行):访谈提纲 -> `docs/guide.md`", "zh"))
      .toBe("- 第 0.1 步(复杂度:低,可并行):访谈提纲 -> `docs/guide.md`");
    expect(localLabels("- Step 1.10: 图像检查 -> `image.py`", "zh")).toBe("- 第 1.10 步：图像检查 -> `image.py`");
    expect(localLabels("  - 阈值必须来自 Step 0.3/0.4 核实过的政策", "zh")).toBe("  - 阈值必须来自 第 0.3/0.4 步 核实过的政策");
    expect(localLabels("Gate 未过则不应开始 Step 1.x；Step 0.3/0.4/0.5 及 0.6 需人工完成", "zh"))
      .toBe("Gate 未过则不应开始 第 1.x 步；第 0.3/0.4/0.5 步 及 0.6 需人工完成");
    // A full stop after the number still ends the label, and a sentence's own full stop stays.
    expect(localLabels("Step 3. 运行 pytest", "zh")).toBe("第 3 步：运行 pytest");
    expect(localLabels("先完成 Step 3.", "zh")).toBe("先完成 第 3 步.");
    expect(readableText("Execution plan:\n  Step 1.1: 建脚手架 -> `pyproject.toml` (CREATE)\n    - 依赖: 无\n  Step 1.2: 数据模型 -> `models.py` (CREATE)", "zh"))
      .toContain("- **第 1.1 步：** 建脚手架 -> `pyproject.toml` （新建）\n    - 依赖: 无\n  - **第 1.2 步：** 数据模型");
  });

  it("drops the marks around code names for places that show plain text", () => {
    expect(withoutCodeMarks("给 `all_items` 增加参数，如 `only_pending=True`")).toBe("给 all_items 增加参数，如 only_pending=True");
    expect(withoutCodeMarks("a ` alone and\n another ` stay")).toBe("a ` alone and\n another ` stay");
  });

  it("covers the verdicts of the second real run: PARTIALLY MET, small letters after a dash, none found", () => {
    const shown = readableText([
      "Completeness check:",
      "- 测试通过情况：PARTIALLY MET。没有实际运行 pytest。",
      "",
      "Plan compliance:",
      "  创建时指定优先级 -- met：写入了 priority 字段。",
      "  需求 7（测试）：partially met -- missing: 没有测试覆盖",
      "  文档 -- not met",
      "",
      "UNVERIFIED check:",
      "- none found",
    ].join("\n"), "zh");
    expect(shown).toContain("- 测试通过情况：部分满足。没有实际运行 pytest。");
    expect(shown).toContain("创建时指定优先级 -- 满足：写入了 priority 字段。");
    expect(shown).toContain("文档 -- 未满足");
    expect(shown).toContain("- 没有发现");
    expect(shown).toContain("需求 7（测试）：部分满足 -- 缺少: 没有测试覆盖");
    expect(shown).not.toMatch(/partially|none found|-- met|not met|missing/i);
  });

  it("leaves 'met' alone where it is not a verdict", () => {
    const text = "We met -- briefly -- and none found it odd.\nThe goal -- metrics first -- was clear.";
    expect(readableText(text, "zh")).toBe(text);
  });

  it("drops the lines that only tell the pipeline what comes next", () => {
    const text = "分析完了。\n\nRouting to: PLANNER\n\n--- FILE: a.py ---\nx = 1\n--- END FILE ---\n\nNext: tests/test_a.py\n\n--- FILE: tests/test_a.py ---\ny = 2\n--- END FILE ---\n\nNext: all files complete\n\n说明：Next: 这一句是正文。";
    const shown = readableText(text, "en");
    expect(shown).not.toMatch(/Routing to|Next: tests|all files complete/);
    expect(shown).toContain("x = 1");
    expect(shown).toContain("说明：Next: 这一句是正文。");
  });

  it("leaves a sentence that only starts like a step or a heading", () => {
    const text = "Step by step, the notes (see below) explain it.\nSteps 1 and 2 are done.";
    expect(readableText(text, "zh")).toBe(text);
  });

  it("still finds the orchestrator's opening lines, and translates what is left", () => {
    const brief = parseBrief("Understanding: 加一个函数\nKind of work: coding\n\nUnknowns:\n- 没有", "zh");
    expect(brief?.understanding).toBe("加一个函数");
    expect(brief?.kind).toBe("coding");
    expect(brief?.rest).toContain("还不清楚的地方");
  });

  it("translates a label that has its value on the same line", () => {
    expect(localLabels("Understanding: 你想要一个待办功能。", "zh")).toBe("理解: 你想要一个待办功能。");
    expect(localLabels("Kind of work: 小型 Python 功能", "zh")).toBe("工作类型: 小型 Python 功能");
    expect(localLabels("Context used: none。当前目录不是 git 仓库。", "zh")).toBe("用到的上下文: 无。当前目录不是 git 仓库。");
    expect(localLabels("Dependencies: none", "zh")).toBe("依赖关系: 无");
    expect(localLabels("Best practices notes: none.", "zh")).toBe("最佳实践说明: 无.");
    expect(localLabels("- **Confirmed approach**: 加一个只读函数", "zh")).toBe("- **确定的做法**: 加一个只读函数");
    expect(localLabels("Strength of argument: MODERATE(内容正确)", "zh")).toBe("论证强度: 中等(内容正确)");
    expect(localLabels("Strength of argument: STRONG", "zh")).toBe("论证强度: 强");
  });

  it("leaves a label alone in an agent's own prose and in the English interface", () => {
    expect(localLabels("mode: coding", "zh")).toBe("mode: coding");
    expect(localLabels("The Summary: line is last", "zh")).toBe("The Summary: line is last");
    expect(localLabels("Dependencies: nonexistent-lib", "zh")).toBe("依赖关系: nonexistent-lib");
    expect(localLabels("Understanding: 你想要一个待办功能。", "en")).toBe("Understanding: 你想要一个待办功能。");
    expect(localLabels("```\nMode: fast\ntodo.py imports: (none)\n```", "zh")).toBe("```\nMode: fast\ntodo.py imports: (none)\n```");
  });

  it("translates \"none found\" when the line goes on", () => {
    expect(localLabels("- none found。代码和计划里没有 `[UNVERIFIED]` 标记。", "zh")).toBe("- 没有发现。代码和计划里没有 `[UNVERIFIED]` 标记。");
    expect(localLabels("- none found", "zh")).toBe("- 没有发现");
    expect(localLabels("none found.", "zh")).toBe("没有发现.");
    expect(localLabels("- none foundation needed", "zh")).toBe("- none foundation needed");
  });

  it("translates the lines of the import map", () => {
    expect(localLabels("todo.py imports: (none, pure standard library)", "zh")).toBe("todo.py 导入：（无，只用标准库）");
    expect(localLabels("  todo.py imports: (none)", "zh")).toBe("  todo.py 导入：（无）");
    expect(localLabels("config.py imports: none", "zh")).toBe("config.py 导入：（无）");
    expect(localLabels("tests/test_todo.py imports: todo (todo.add, todo.clear)", "zh"))
      .toBe("tests/test_todo.py 导入：todo (todo.add, todo.clear)");
    expect(localLabels("- `main.py` imports: database.get_db", "zh")).toBe("- `main.py` 导入：database.get_db");
    expect(localLabels("This module imports: nothing odd", "zh")).toBe("This module imports: nothing odd");
  });

  it("lists the import map one file to a line, in either language", () => {
    const map = "Import map:\n  todo.py imports: (none, pure standard library)\n  tests/test_todo.py imports: todo (todo.add, todo.clear)\n\nDone.";
    expect(readableText(map, "zh")).toBe(
      "#### 导入关系\n- todo.py 导入：（无，只用标准库）\n- tests/test_todo.py 导入：todo (todo.add, todo.clear)\n\nDone.");
    expect(readableText(map, "en")).toBe(
      "#### Import map\n- todo.py imports: (none, pure standard library)\n- tests/test_todo.py imports: todo (todo.add, todo.clear)\n\nDone.");
    expect(readableText("- `main.py` imports: database.get_db", "en")).toBe("- `main.py` imports: database.get_db");
    expect(readableText("```\na.py imports: b\n```", "en")).toBe("```\na.py imports: b\n```");
  });
});

describe("the backend's own notes, for a reader of the Chinese interface", () => {
  it("says them in Chinese, with their values", () => {
    expect(localNote("Read the project: 4 files, 4 shown to the agents in full.", "zh"))
      .toBe("读了项目：共 4 个文件，4 个完整交给了 agent。");
    expect(localNote("Read the project: 1 file, 0 shown to the agents in full, 1 not shown.", "zh-CN"))
      .toBe("读了项目：共 1 个文件，0 个完整交给了 agent，1 个没有给。");
    expect(localNote("The review asked for changes: one more round to fix them.", "zh")).toBe("评审要求修改：按评审意见重改了一轮。");
    expect(localNote("The review asked for changes: the answer is written once more.", "zh")).toBe("评审要求修改：答案重写了一次。");
    // A task run before the note was reworded stored "Fixing them": it is over now, and must not read as going on.
    expect(localNote("The review asked for changes. Fixing them (one round).", "zh")).toBe("评审要求修改：按评审意见重改了一轮。");
    expect(localNote("The review asked for changes. Writing the answer again (one round).", "zh-CN")).toBe("评审要求修改：答案重写了一次。");
    expect(localNote("The review asked for changes. Fixing them (one round).", "en")).toBe("The review asked for changes: one more round to fix them.");
    expect(localNote("The review asked for changes. Writing the answer again (one round).", "en-US")).toBe("The review asked for changes: the answer is written once more.");
    expect(localNote("The review asked for changes: one more round to fix them.", "en")).toBe("The review asked for changes: one more round to fix them.");
    expect(localNote("Stopped before every file was written. Still missing: a.py, b.py.", "zh")).toBe("文件没有写完就停了。还缺：a.py, b.py。");
    expect(localNote("My source could not answer (overloaded). Trying it again in 2 s.", "zh")).toBe("My source 没能回答（overloaded）。2 秒后再试一次。");
    expect(localNote("My source stopped partway (cut off). Switching to OpenRouter.", "zh")).toBe("My source 答到一半停了（cut off）。换用 OpenRouter。");
    expect(localNote("My source could not answer (quota used up). Switching to OpenRouter.", "zh")).toBe("My source 没能回答（quota used up）。换用 OpenRouter。");
  });

  it("leaves them alone in English, and shows a note it does not know as it is", () => {
    const note = "Read the project: 4 files, 4 shown to the agents in full.";
    expect(localNote(note, "en")).toBe(note);
    expect(localNote(note, undefined)).toBe(note);
    expect(localNote("Something new happened.", "zh")).toBe("Something new happened.");
  });
});

describe("what the backend refuses, for a reader of the Chinese interface", () => {
  it("says the refusals a user can run into in Chinese, with their values", () => {
    expect(localRefusal("Folder not found: /work/no-such-folder", "zh")).toBe("找不到文件夹：/work/no-such-folder");
    expect(localRefusal("Not a folder: /work/notes.txt", "zh-CN")).toBe("这不是文件夹：/work/notes.txt");
    expect(localRefusal("Task 5f1e77dd is already working in /work/notes", "zh")).toBe("已经有任务在 /work/notes 里写文件，等它结束再开始。");
    expect(localRefusal("Task is not waiting for a reply", "zh")).toBe("这个任务现在没有在等回答。");
    expect(localRefusal("Task is still running", "zh")).toBe("任务还在运行。");
    expect(localRefusal("Task has no changes waiting for review", "zh")).toBe("这个任务没有待审的改动。");
    expect(localRefusal("Task is not running", "zh")).toBe("任务已经不在运行了。");
    expect(localRefusal("The task's worktree no longer exists.", "zh")).toBe("这个任务的工作文件夹已经不存在了。");
  });

  it("leaves what it does not know, and the English interface, as written", () => {
    expect(localRefusal("git merge failed: CONFLICT (content)", "zh")).toBe("git merge failed: CONFLICT (content)");
    expect(localRefusal("Folder not found: /work/x", "en")).toBe("Folder not found: /work/x");
    expect(localRefusal("Folder not found: /work/x", undefined)).toBe("Folder not found: /work/x");
  });
});

describe("lines an agent indented under one another", () => {
  // Seen in real runs of 24 December: Markdown takes an indented line after a
  // line of text for more of the same paragraph, so these ran together.
  it("shows a review's files and the points under each as nested lists", () => {
    const review = "Code review:\n  todo.py: CLEAN\n    - no import\n    - `complete` returns a bool\n  tests/test_todo.py: CLEAN\n    - nine new cases\n  pytest.ini / .gitignore: untouched";
    expect(readableText(review, "en")).toBe(
      "#### Code review\n  - todo.py: CLEAN\n    - no import\n    - `complete` returns a bool\n  - tests/test_todo.py: CLEAN\n    - nine new cases\n  - pytest.ini / .gitignore: untouched",
    );
  });

  it("lists a plan's steps and their details in the Chinese interface too", () => {
    const plan = "Execution plan:\n  Step 1: 追加 clear_done() -> `todo.py` (MODIFY)\n    - 复杂度:低\n  Step 2: 补测试 -> `tests/test_todo.py` (MODIFY)\n    - 依赖:Step 1";
    expect(readableText(plan, "zh")).toBe(
      "#### 执行计划\n  - **第 1 步：** 追加 clear_done() -> `todo.py` （修改）\n    - 复杂度:低\n  - **第 2 步：** 补测试 -> `tests/test_todo.py` （修改）\n    - 依赖:第 1 步",
    );
  });

  it("lists the plain lines set under a label", () => {
    expect(readableText("Plan compliance:\n  returns a count: met\n  two tests: met (both added)", "en"))
      .toBe("#### Plan compliance\n  - returns a count: met\n  - two tests: met (both added)");
    expect(readableText("Risks & mitigations:\n  [LOW] tests share a dict: say so in a comment\n  [HIGH] ids reused: keep the counter", "en"))
      .toBe("#### Risks & mitigations\n  - [LOW] tests share a dict: say so in a comment\n  - [HIGH] ids reused: keep the counter");
    expect(readableText("Risks & mitigations:\n  [LOW] 测试共用一个 dict: 加注释说明\n  [MED] id 重复: 保留计数器", "zh"))
      .toBe("#### 风险与应对\n  - [低] 测试共用一个 dict: 加注释说明\n  - [中] id 重复: 保留计数器");
  });

  it("lists the arrow lines under a numbered decision", () => {
    const text = "1. Filter in place -> one pass\n   -> Why: keeps the order\n   -> Alternative rejected: remove() in a loop skips items\n2. Return the count → callers can report it\n   → Why: cheap";
    expect(readableText(text, "en")).toBe(
      "1. Filter in place -> one pass\n   - Why: keeps the order\n   - Alternative rejected: remove() in a loop skips items\n2. Return the count → callers can report it\n   - Why: cheap",
    );
    expect(readableText("1. 原地过滤 -> 一次遍历\n   -> Why: 保留顺序\n   -> Alternative rejected: 循环里 remove() 会跳过元素", "zh"))
      .toBe("1. 原地过滤 -> 一次遍历\n   - 原因: 保留顺序\n   - 没有采用的做法: 循环里 remove() 会跳过元素");
  });

  it("makes a sentence the head of the list set four spaces under it", () => {
    expect(readableText("The change touches two places\n    - todo.py\n    - tests/test_todo.py", "en"))
      .toBe("- The change touches two places\n    - todo.py\n    - tests/test_todo.py");
  });

  it("leaves alone what Markdown already reads as meant", () => {
    const same = (text: string) => expect(readableText(text, "en")).toBe(text);
    // One indented line is a paragraph; the second line of a list item belongs to the item.
    same("#### Kind of work\n  coding");
    same("1. Add search\n   It goes after all_items().\n2. Add tests");
    same("- one\n  - two\n    - three");
    same("A sentence\n- a\n- b");
    // Code: indented by four throughout, or looking like code, or fenced.
    same("Run it like this.\n\n    pytest -q\n    echo done");
    same("Like this, roughly\n  def f():\n      return 1");
    same("```\nPlan:\n  one: a\n  two: b\n```");
    same("| a | b |\n|---|---|\n| 1 | 2 |");
  });

  it("translates the labels a planner puts on a step's details", () => {
    expect(readableText("  Step 1: 写提纲 -> `docs/outline.md` (CREATE)\n    - Done:提纲能在 20 分钟内问完\n    - Verification: 让同事读一遍\n    - Handoff: 交给 Kai", "zh"))
      .toBe("- **第 1 步：** 写提纲 -> `docs/outline.md` （新建）\n    - 完成标准:提纲能在 20 分钟内问完\n    - 验证: 让同事读一遍\n    - 交接: 交给 Kai");
    expect(readableText("Done: the outline", "en")).toBe("Done: the outline");
  });

  it("puts a step's details under it when they were written as far in as the step", () => {
    const plan = [
      "Execution plan:",
      "",
      "  Step 1: Add the function -> `todo.py` (MODIFY)",
      "  - Done: it imports",
      "  - Example:",
      "    ```python",
      "    search('a')",
      "    ```",
      "",
      "  Step 2: Add the tests",
      "  - Cases:",
      "    1. empty",
      "    2. one",
      "",
      "**Order:** one after the other.",
      "- Step 2 needs Step 1",
    ].join("\n");
    const shown = readableText(plan, "en");
    expect(shown).toBe([
      "#### Execution plan",
      "",
      "  - **Step 1:** Add the function -> `todo.py` (MODIFY)",
      "    - Done: it imports",
      "    - Example:",
      "      ```python",
      "      search('a')",
      "      ```",
      "",
      "  - **Step 2:** Add the tests",
      "    - Cases:",
      "      1. empty",
      "      2. one",
      "",
      "**Order:** one after the other.",
      "- Step 2 needs Step 1",
    ].join("\n"));
    // Drawing it tidies it once more.
    expect(stepsAsList(shown)).toBe(shown);
  });

  it("leaves details that already stand under their step, and what follows the steps", () => {
    const nested = "Step 1: Write it\n  - quickly\n- a point beside the step\nStep 2: Test it";
    expect(stepsAsList(nested)).toBe("- **Step 1:** Write it\n  - quickly\n- a point beside the step\n- **Step 2:** Test it");
    expect(stepsAsList("  Step 1: a\n  - b\n```\nStep 9: code\n- c\n```")).toBe("  - **Step 1:** a\n    - b\n```\nStep 9: code\n- c\n```");
  });

  it("lets a numbered list that starts at 0 begin under a line of text", () => {
    expect(readableText("**The phases**\n0. Baseline\n1. Split the first service", "en")).toBe("**The phases**\n\n0. Baseline\n1. Split the first service");
    expect(readableText("The phases\n1. Baseline\n2. Split", "en")).toBe("The phases\n1. Baseline\n2. Split");
  });

  it("does not make a heading of a bare label inside a code fence", () => {
    expect(readableText("Config:\n\n```yaml\nservices:\n  web:\n    image: x\n```", "en")).toBe("#### Config\n\n```yaml\nservices:\n  web:\n    image: x\n```");
  });
});

describe("the tests a reviewer proposes", () => {
  it("does not flash a block's opening line while it is still being typed", () => {
    expect(readableText("Tests:\n--- TESTS: tests/test_todo_la", "en")).toBe("#### Tests");
    expect(readableText("Tests:\n--- TESTS: tests/test_todo.py ---", "en")).toBe("#### Tests");
    expect(readableText("Done.\n\n--- FILE: src/todo", "en")).toBe("Done.");
    // Once the line is whole the block is drawn.
    expect(readableText("Tests:\n--- TESTS: tests/test_todo.py ---\ndef test_x():\n    assert 1", "en")).toContain("def test_x():");
  });

  it("does not flash any marker while it is still being typed", () => {
    // Each of these is how the text stood at some moment of a real run.
    for (const typed of ["-", "--", "---", "---H", "---HANDOFF", "---HANDOFF--", "---QUESTIO", "--- F", "--- FIL", "--- T", "--- TES"]) {
      expect(readableText(`已经写好的一段。\n${typed}`, "zh")).toBe("已经写好的一段。");
      expect(readableText(`已经写好的一段。\n\n${typed}`, "zh")).toBe("已经写好的一段。");
    }
    // The closing line of a block, half typed, is not part of the file.
    for (const typed of ["-", "---", "--- E", "--- END", "--- END FI", "--- END FILE --"]) {
      expect(readableText(`--- FILE: todo.py ---\ndef count():\n    return 0\n${typed}`, "zh"))
        .toBe("**`todo.py`**\n\n```\ndef count():\n    return 0\n```");
    }
    expect(readableText("--- TESTS: tests/test_todo.py ---\ndef test_x():\n    assert 1\n--- END TE", "zh"))
      .toBe("**`tests/test_todo.py`**\n\n```\ndef test_x():\n    assert 1\n```");
  });

  it("keeps what only looks like a marker being typed", () => {
    // A list item, a rule inside the text, and a last line that is a sentence.
    expect(readableText("要点：\n- A", "zh")).toBe("要点：\n- A");
    expect(readableText("- OK\n- DONE", "en")).toBe("- OK\n- DONE");
    expect(readableText("Above\n\n---\n\nBelow", "en")).toBe("Above\n\n---\n\nBelow");
    expect(readableText("-- met", "en")).toBe("-- met");
    expect(readableText("--- FILE: a.sql ---\n-- a comment\nselect 1;\n--- END FILE ---", "en"))
      .toBe("**`a.sql`**\n\n```\n-- a comment\nselect 1;\n```");
  });

  it("shows them as the file's name over a block of code", () => {
    const review = "Tests:\nOptional, not blocking.\n--- TESTS: tests/test_todo.py (optional addition) ---\ndef test_empty():\n    assert todo.complete(1) is False\n\n\ndef test_copy():\n    assert todo.pending_items() == []\n--- END TESTS ---\n\nCompleteness check:\n- all: MET";
    expect(readableText(review, "en")).toBe(
      "#### Tests\nOptional, not blocking.\n\n**`tests/test_todo.py`** (optional addition)\n\n```\ndef test_empty():\n    assert todo.complete(1) is False\n\n\ndef test_copy():\n    assert todo.pending_items() == []\n```\n\n#### Completeness check\n- all: MET",
    );
  });

  it("keeps a sentence written there a sentence, and drops an empty block", () => {
    expect(readableText("--- TESTS: tests/test_todo.py ---\n已有的两个测试已覆盖关键路径,无需额外测试。\n--- END TESTS ---", "zh"))
      .toBe("**`tests/test_todo.py`**\n\n已有的两个测试已覆盖关键路径,无需额外测试。");
    expect(readableText("Before.\n--- TESTS: tests/test_todo.py ---\n--- END TESTS ---\nAfter.", "en")).toBe("Before.\n\nAfter.");
  });

  it("shows the code as code while the block is still being written", () => {
    expect(readableText("--- TESTS: tests/test_todo.py ---\ndef test_empty():\n    assert todo.count() == 0", "en"))
      .toBe("**`tests/test_todo.py`**\n\n```\ndef test_empty():\n    assert todo.count() == 0\n```");
  });
});


describe("stageSeconds", () => {
  const at = (from: number, to: number | null, streaming = false) => ({
    startedAt: new Date(from * 1000).toISOString(),
    endedAt: to === null ? undefined : new Date(to * 1000).toISOString(),
    streaming,
  }) as Parameters<typeof stageSeconds>[0][number];

  it("leaves out the time between a stage's turns, when the user or another stage was busy", () => {
    expect(stageSeconds([at(10, 17), at(40, 47)])).toBe(14);
  });

  it("counts turns that ran side by side once", () => {
    expect(stageSeconds([at(10, 20), at(12, 30), at(14, 16)])).toBe(20);
  });

  it("says nothing while an agent works, or when no turn has its times", () => {
    expect(stageSeconds([at(10, 17), at(40, null, true)])).toBeNull();
    expect(stageSeconds([at(10, null)])).toBeNull();
    expect(stageSeconds([])).toBeNull();
  });
});

describe("the time of each stage in a run", () => {
  // As the backend records it: an agent reports in with its first word only.
  const run: [number, string, Record<string, unknown>][] = [
    [0, "user_message", { content: "Build it" }], [0, "task_status", { status: "running" }],
    [2, "stages", { stages: ["planner", "executor", "reviewer"] }], [2, "stage", { stage: "planner" }],
    [12, "agent_start", { agent: "PLAN_ATLAS" }], [20, "agent_done", { agent: "PLAN_ATLAS" }],
    [20, "waiting_for_user", { agent: "PLAN_ATLAS", about: "plan", question: "Build it?" }], [20, "task_status", { status: "waiting_for_user" }],
    [80, "user_reply", { content: "Build it" }], [80, "task_status", { status: "running" }], [80, "stage", { stage: "executor" }],
    [280, "agent_start", { agent: "EXEC_KAI" }], [500, "agent_done", { agent: "EXEC_KAI" }],
    [500, "stage", { stage: "reviewer" }], [500, "tests", { status: "running" }], [514, "tests", { status: "passed", passed: 3 }],
    [580, "agent_start", { agent: "REV_QUINN" }], [600, "agent_done", { agent: "REV_QUINN" }],
    [600, "status", { phase: "fix", message: "One more round" }], [605, "status", { phase: "provider", message: "Another source" }],
    [612, "agent_start", { agent: "EXEC_KAI" }], [700, "agent_done", { agent: "EXEC_KAI" }],
    [705, "agent_start", { agent: "REV_QUINN" }], [710, "agent_done", { agent: "REV_QUINN" }],
    [710, "complete", {}], [710, "task_status", { status: "completed" }],
  ];
  const timeline = applyEvents(emptyTimeline(), run.map(([at, type, data], i) => (
    { seq: i + 1, type, data, ts: new Date(at * 1000).toISOString() } as TaskEvent
  )));
  const of = (agent: string) => stageSeconds(
    timeline.items.filter((item) => item.kind === "agent" && item.agent === agent) as Parameters<typeof stageSeconds>[0],
  );

  it("counts from when an agent is set to work, not from its first word", () => {
    expect(of("PLAN_ATLAS")).toBe(18);
    expect(of("EXEC_KAI")).toBe(420 + 100);
    expect(of("REV_QUINN")).toBe(86 + 10);
  });

  it("adds up to the run, less the setup and the tests", () => {
    expect(of("PLAN_ATLAS")! + of("EXEC_KAI")! + of("REV_QUINN")! + 2 + 14).toBe(workedSeconds(timeline));
  });
});

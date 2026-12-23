// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { applyEvents, emptyTimeline } from "../state/timeline";
import type { TaskEvent } from "../types";
import { Timeline } from "./Timeline";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let seq = 0;
const ev = (type: string, data: Record<string, unknown>): TaskEvent => ({
  seq: ++seq, type, ts: "2026-01-01T00:00:00Z", data,
});

const turn = (agent: string, name: string, content: string): TaskEvent[] => [
  ev("agent_start", { agent, display_name: name, color: "#6366f1", model: "m" }),
  ev("agent_text", { agent, content }),
  ev("agent_done", { agent }),
];

const QUESTIONS = [
  { id: "q1", text: "How much time can you put in?", multi: false, options: ["Full time", "Part time"] },
  { id: "q2", text: "Which markets?", multi: true, options: ["China", "Overseas"] },
];

/** A run that has understood the request and now waits on two questions. */
const asking = (questions: unknown[] = QUESTIONS): TaskEvent[] => [
  ev("user_message", { content: "Give me a startup idea" }),
  ev("task_status", { status: "running" }),
  ev("stages", { stages: ["orchestrator", "thinker", "planner"] }),
  ...turn("ORCH_IVOR", "Ivor", "[Ivor]\nUnderstanding: You want a startup idea.\nKind of work: product strategy\n\nTasks:\n1. Pick a market"),
  ev("waiting_for_user", { agent: "ORCH_IVOR", question: "1. How much time…", questions }),
  ev("task_status", { status: "waiting_for_user" }),
];

describe("the task page", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    seq = 0;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const render = (events: TaskEvent[], onReply = vi.fn().mockResolvedValue(undefined)) => {
    act(() => root.render(<Timeline timeline={applyEvents(emptyTimeline(), events)} onReply={onReply} />));
    return onReply;
  };
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
  const click = (label: string) => act(() => button(label).click());
  const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const steps = () =>
    [...host.querySelectorAll("ol[aria-label='Task progress'] li")].map(
      (li) => `${li.textContent}${li.getAttribute("aria-current") ? "*" : ""}`,
    );

  it("lays the run out as numbered sections, with the stages across the top", () => {
    render(asking());
    expect([...host.querySelectorAll("section h3")].map((h) => h.textContent)).toEqual([
      "Understanding the request", "Needs your answer",
    ]);
    expect(steps()).toEqual(["Understand", "Ask*", "Analyse", "Plan", "Result"]);
  });

  it("shows what the agent understood as labelled rows, not its raw text", () => {
    render(asking());
    const section = host.querySelector("section")!;
    expect(section.querySelector("dl")!.textContent).toBe(
      "You wantYou want a startup idea.Kind of workproduct strategyStill openHow much time can you put in? Which markets?",
    );
    // The agent's own name and the rest of its text are not on show…
    expect(section.querySelector("dl")!.textContent).not.toContain("[Ivor]");
    // …but stay one click away.
    const details = section.querySelector("details")!;
    expect(details.querySelector("summary")!.textContent).toBe("Show the full text");
    expect(details.textContent).toContain("Pick a market");
  });

  it("asks one question at a time: single choice, then several, then sends", async () => {
    const onReply = render(asking());
    expect(host.textContent).toContain("Question 1 of 2");
    expect(host.textContent).toContain("Pick one");
    expect(host.textContent).not.toContain("Which markets?Pick");

    // Nothing chosen yet: it says so and stays.
    click("Next");
    expect(host.querySelector("[role=alert]")!.textContent).toContain("Pick an answer");
    expect(host.textContent).toContain("Question 1 of 2");

    click("Full time");
    click("Part time");                       // single choice: the second replaces the first
    expect(button("Full time").getAttribute("aria-pressed")).toBe("false");
    click("Next");

    expect(host.textContent).toContain("Question 2 of 2");
    expect(host.textContent).toContain("Pick any that apply");
    click("China");
    click("Overseas");
    click("Something else");
    act(() => type(host.querySelector("form input") as HTMLInputElement, " Japan "));
    await act(async () => button("Send answers").click());

    expect(onReply).toHaveBeenCalledExactlyOnceWith(
      "1. How much time can you put in?\n   Part time\n2. Which markets?\n   China; Overseas; Japan",
      [
        { question: "How much time can you put in?", answer: "Part time" },
        { question: "Which markets?", answer: "China; Overseas; Japan" },
      ],
    );
  });

  it("lets a question be left to the agents, and goes back without losing an answer", async () => {
    const onReply = render(asking());
    click("Full time");
    click("Next");
    click("Back");
    expect(button("Full time").getAttribute("aria-pressed")).toBe("true");
    click("Next");
    await act(async () => button("Let the agents decide").click());
    expect(onReply.mock.calls[0][1]).toEqual([
      { question: "How much time can you put in?", answer: "Full time" },
      { question: "Which markets?", answer: "No preference, you decide" },
    ]);
  });

  it("an agent that asked in plain words gets one typed answer", async () => {
    const onReply = render(asking([]).map((e) =>
      e.type === "waiting_for_user" ? { ...e, data: { agent: "ORCH_IVOR", question: "Which database?" } } : e,
    ));
    expect(host.textContent).not.toContain("Question 1");
    expect(host.querySelector("legend")!.textContent).toBe("Which database?");
    await act(async () => button("Send answers").click());
    expect(host.querySelector("[role=alert]")!.textContent).toContain("Write an answer");
    expect(onReply).not.toHaveBeenCalled();

    act(() => type(host.querySelector("textarea")!, "  Postgres "));
    await act(async () => button("Send answers").click());
    expect(onReply).toHaveBeenCalledExactlyOnceWith("Postgres", [{ question: "Which database?", answer: "Postgres" }]);
  });

  it("shows a reply that failed and lets the user try again", async () => {
    render(asking([QUESTIONS[0]]), vi.fn().mockRejectedValue(new Error("Task is not waiting")));
    click("Part time");
    await act(async () => button("Send answers").click());
    expect(host.querySelector("[role=alert]")!.textContent).toBe("Task is not waiting");
    expect(button("Send answers").disabled).toBe(false);
  });

  it("once answered, shows each question with its answer and moves on", () => {
    render([
      ...asking(),
      ev("user_reply", {
        content: "1. How much…",
        answers: [
          { question: "How much time can you put in?", answer: "Part time" },
          { question: "Which markets?", answer: "China; Overseas" },
        ],
      }),
      ev("task_status", { status: "running" }),
      ...turn("ORCH_IVOR", "Ivor", "Understanding: A part-time startup idea.\nKind of work: product strategy"),
      ev("agent_start", { agent: "THINK_SOREN", display_name: "Soren", model: "m" }),
      ev("token", { agent: "THINK_SOREN", content: "Looking at" }),
    ]);
    expect(host.querySelector("form")).toBeNull();
    const [understand, ask, analyse] = [...host.querySelectorAll("section")];
    // The stage shows where it ended up, with both turns kept underneath.
    expect(understand.querySelector("dl")!.textContent).toContain("A part-time startup idea.");
    expect(understand.querySelector("dl")!.textContent).not.toContain("Still open");
    expect(understand.querySelector("summary")!.textContent).toBe("Show how it got here (2 turns)");
    expect(ask.querySelector("dl")!.textContent).toBe(
      "How much time can you put in?Part timeWhich markets?China; Overseas",
    );
    expect(analyse.querySelector("header")!.textContent).toBe("3AnalysisSorenSoren is writing…");
    expect(steps()).toEqual(["Understand", "Ask", "Analyse*", "Plan", "Result"]);
  });

  it("keeps the questions ticked while the asking stage runs again with the answers", () => {
    render([
      ...asking(),
      ev("user_reply", { content: "Part time" }),
      ev("task_status", { status: "running" }),
      ev("agent_start", { agent: "ORCH_IVOR", display_name: "Ivor", model: "m" }),
    ]);
    expect(steps()).toEqual(["Understand*", "Ask", "Analyse", "Plan", "Result"]);
    const done = [...host.querySelectorAll("ol[aria-label='Task progress'] li[data-state=done]")];
    expect(done.map((li) => li.textContent)).toEqual(["Ask"]);
  });

  it("folds what the reader had opened once they answer", () => {
    render(asking());
    const process = () => host.querySelector("details") as HTMLDetailsElement;
    // Opened to read the whole brief before answering…
    act(() => {
      process().open = true;
      process().dispatchEvent(new Event("toggle"));
    });
    expect(process().open).toBe(true);

    // …and still open while the question waits, also when the page redraws.
    render(asking());
    expect(process().open).toBe(true);

    render([
      ...asking(),
      ev("user_reply", { content: "Part time", answers: [{ id: "q1", question: QUESTIONS[0].text, answer: "Part time" }] }),
      ev("task_status", { status: "running" }),
    ]);
    expect(process().open).toBe(false);
  });

  it("shows a long answer still being written as a short window of its latest lines", () => {
    const long = Array.from({ length: 40 }, (_, n) => `Line ${n + 1} of the analysis.`).join("\n\n");
    const writing = [
      ev("user_message", { content: "Give me a startup idea" }),
      ev("task_status", { status: "running" }),
      ev("agent_start", { agent: "THINK_SOREN", display_name: "Soren" }),
      ev("agent_text", { agent: "THINK_SOREN", content: long }),
    ];
    render(writing);
    expect(host.querySelector(".clamped-live")).not.toBeNull();
    expect(host.querySelector(".clamped")).toBeNull();

    // The reader can still unfold it while it is being written.
    click("Show all");
    expect(host.querySelector(".clamped-live")).toBeNull();
    click("Show less");

    // Finished: the same window, now showing how the text begins.
    render([...writing, ev("agent_done", { agent: "THINK_SOREN" })]);
    expect(host.querySelector(".clamped-live")).toBeNull();
    expect(host.querySelector(".clamped")).not.toBeNull();
  });

  it("leaves a short answer being written as it is", () => {
    render([
      ev("task_status", { status: "running" }),
      ev("agent_start", { agent: "THINK_SOREN", display_name: "Soren" }),
      ev("agent_text", { agent: "THINK_SOREN", content: "Two lines.\n\nNo more." }),
    ]);
    expect(host.querySelector(".clamped-live")).toBeNull();
    expect(button("Show all")).toBeUndefined();
  });

  it("a stage's later turns join its section instead of starting a new one", () => {
    render([
      ev("task_status", { status: "running" }),
      ...turn("ORCH_LUMUSI", "Lumusi", "First pass."),
      ...turn("ORCH_IVOR", "Ivor", "Second view."),
      ...turn("THINK_SOREN", "Soren", "Findings."),
      ...turn("ORCH_LUMUSI", "Lumusi", "Final brief."),
    ]);
    const sections = [...host.querySelectorAll("section")];
    expect(sections.map((s) => s.querySelector("h3")!.textContent)).toEqual(["Understanding the request", "Analysis"]);
    expect(sections[0].querySelector("header")!.textContent).toBe("1Understanding the requestLumusi, IvorDone");
    expect(sections[0].querySelector(".prose-agent")!.textContent).toBe("Final brief.");
  });

  it("keeps the pipeline's own chatter off the page, but not what the reader needs", () => {
    render([
      ev("task_status", { status: "running" }),
      ev("status", { phase: "mcp", message: "Connecting to MCP tools…" }),
      ev("status", { phase: "setup", message: "Task: MEDIUM / domain: coding" }),
      ev("status", { phase: "project", message: "Read the project: 3 files, 3 shown to the agents in full." }),
      ...turn("ORCH_LUMUSI", "Lumusi", "Brief."),
      ev("status", { phase: "provider", message: "Claude could not answer. Switching to openrouter." }),
      ev("status", { phase: "intake", message: "Got your answers. Continuing with them." }),
    ]);
    expect(host.textContent).not.toContain("MEDIUM");
    expect(host.textContent).not.toContain("MCP");
    expect(host.textContent).not.toContain("Got your answers");
    expect(host.textContent).toContain("Read the project: 3 files");
    expect(host.textContent).toContain("Switching to openrouter");
  });

  it("says it is getting ready before the first agent speaks", () => {
    render([ev("user_message", { content: "Hi" }), ev("task_status", { status: "running" })]);
    expect(host.textContent).toBe("HiGetting ready…");
  });

  it("closes with the result: files, the review marker and how the run ended", () => {
    const events = [
      ev("task_status", { status: "running" }),
      ...turn("EXEC_KAI", "Kai", "Done."),
      ev("file_changes", { files: [{ path: "a.py", is_new: true }] }),
      ev("task_review", { review: "pending", files: 2, branch: "task/x-abc123" }),
      ev("task_status", { status: "completed" }),
    ];
    render(events);
    const result = [...host.querySelectorAll("section")].at(-1)!;
    expect(result.querySelector("h3")!.textContent).toBe("Result");
    expect(result.textContent).toContain("a.py");
    expect(result.textContent).toContain("2 files are waiting for your review.");
    expect(result.textContent).toContain("Task finished.");
    expect(steps()).toEqual(["Build", "Result"]);
    expect(host.querySelectorAll("li[aria-current]").length).toBe(0);

    render([...events, ev("task_review", { review: "merged", branch: "task/x-abc123", base_branch: "main" })]);
    expect(host.textContent).toContain("Merged into main.");
    expect(host.textContent).not.toContain("waiting for your review");
  });

  it("a failed stage says so and shows the error", () => {
    render([
      ev("task_status", { status: "running" }),
      ev("agent_start", { agent: "PLAN_ATLAS", display_name: "Atlas", model: "m" }),
      ev("error", { agent: "PLAN_ATLAS", content: "API error (404)" }),
      ev("agent_done", { agent: "PLAN_ATLAS" }),
      ev("task_status", { status: "failed", error: "API error (404)" }),
    ]);
    const plan = host.querySelector("section")!;
    expect(plan.querySelector("header")!.textContent).toBe("1PlanAtlasFailed");
    expect(plan.querySelector("[role=alert]")!.textContent).toBe("API error (404)");
    expect(steps().at(-1)).toBe("Result*");
  });
});

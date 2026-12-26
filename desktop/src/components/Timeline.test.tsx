// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { applyEvents, emptyTimeline } from "../state/timeline";
import type { TaskEvent } from "../types";
import { Timeline, tidy } from "./Timeline";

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

  type Props = Partial<Parameters<typeof Timeline>[0]>;
  const render = (events: TaskEvent[], onReply = vi.fn().mockResolvedValue(undefined), props: Props = {}) => {
    // Events are numbered in the order given, whatever order they were built in.
    const numbered = events.map((event, index) => ({ ...event, seq: index + 1 }));
    act(() => root.render(<Timeline timeline={applyEvents(emptyTimeline(), numbered)} onReply={onReply} {...props} />));
    return onReply;
  };
  // The questions open in a window drawn outside the page's own element.
  const page = document.body;
  const button = (label: string) =>
    [...page.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
  const click = (label: string) => act(() => button(label).click());
  const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  /** The tabs, the one in view marked with a star. */
  const tabs = () =>
    [...host.querySelectorAll("[role=tab]")].map(
      (tab) => `${tab.textContent}${tab.getAttribute("aria-selected") === "true" ? "*" : ""}`,
    );
  const panel = () => host.querySelector("[role=tabpanel]") as HTMLElement;
  const dialog = () => page.querySelector("[role=dialog]") as HTMLElement | null;
  const dialogOpen = () => Boolean(dialog()) && !dialog()!.parentElement!.hidden;
  const brief = () => host.querySelector("button[aria-expanded]") as HTMLButtonElement;

  /** Understood and analysed; the plan is being written. */
  const planning = (): TaskEvent[] => [
    ev("user_message", { content: "Add a discount code" }),
    ev("task_status", { status: "running" }),
    ev("stages", { stages: ["orchestrator", "thinker", "planner", "executor", "reviewer"] }),
    ...turn("ORCH_LUMUSI", "Lumusi", "Understanding: Checkout should take a discount code.\nKind of work: a small feature"),
    ...turn("THINK_SOREN", "Soren", "A code carries a percentage and an expiry."),
    ev("agent_start", { agent: "PLAN_ATLAS", display_name: "Atlas", model: "m" }),
    ev("token", { agent: "PLAN_ATLAS", content: "1. Add discount.py" }),
  ];

  describe("one stage at a time", () => {
    it("shows the stage being worked on, with every stage as a tab", () => {
      render(planning());
      expect(tabs()).toEqual(["Analyse", "Plan*", "Build", "Review", "Result"]);
      expect(panel().querySelector("header")!.textContent).toBe("PlanAtlasAtlas is writing…");
      expect(panel().textContent).toContain("Add discount.py");
      // The other stages are not on the page.
      expect(host.textContent).not.toContain("A code carries a percentage");
      expect(host.querySelector("[role=tab][data-state=done]")!.textContent).toBe("Analyse");
    });

    it("turns to a stage when its tab is picked, and stays there while the run goes on", () => {
      render(planning());
      click("Analyse");
      expect(tabs()).toEqual(["Analyse*", "Plan", "Build", "Review", "Result"]);
      expect(panel().querySelector("header")!.textContent).toBe("AnalysisSorenDone");
      expect(panel().textContent).toContain("A code carries a percentage");

      render([...planning(), ev("agent_done", { agent: "PLAN_ATLAS" }), ...turn("EXEC_KAI", "Kai", "Done.")]);
      expect(tabs()).toEqual(["Analyse*", "Plan", "Build", "Review", "Result"]);
    });

    it("follows the run again once the reader goes back to the stage in progress", () => {
      render(planning());
      click("Analyse");
      click("Plan");
      render([...planning(), ev("agent_done", { agent: "PLAN_ATLAS" }), ev("agent_start", { agent: "EXEC_KAI", display_name: "Kai" })]);
      expect(tabs()).toEqual(["Analyse", "Plan", "Build*", "Review", "Result"]);
    });

    it("says so when a stage has not been reached", () => {
      render(planning());
      click("Review");
      expect(panel().textContent).toBe("This stage has not started yet.");
    });

    it("moves between tabs with the arrow keys", () => {
      render(planning());
      const list = host.querySelector("[role=tablist]")!;
      act(() => void list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
      expect(tabs()).toEqual(["Analyse", "Plan", "Build*", "Review", "Result"]);
      expect(document.activeElement!.textContent).toBe("Build");
      act(() => void list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
      expect(tabs()).toEqual(["Analyse", "Plan*", "Build", "Review", "Result"]);
    });

    it("turns to the result when the run ends, wherever the reader was", () => {
      render(planning());
      click("Analyse");
      render([...planning(), ev("agent_done", { agent: "PLAN_ATLAS" }), ev("task_status", { status: "completed" })]);
      expect(tabs()).toEqual(["Analyse", "Plan", "Build", "Review", "Result*"]);
    });

    it("says how long a finished stage took", () => {
      render([
        ev("task_status", { status: "running" }),
        { ...ev("agent_start", { agent: "THINK_SOREN", display_name: "Soren" }), ts: "2026-01-01T00:00:00Z" },
        ev("agent_text", { agent: "THINK_SOREN", content: "Findings." }),
        { ...ev("agent_done", { agent: "THINK_SOREN" }), ts: "2026-01-01T00:01:12Z" },
      ]);
      expect(panel().querySelector("header")!.textContent).toBe("AnalysisSorenDone · 1 min 12 s");
    });

    it("a stage's later turns join its page instead of starting a new one", () => {
      render([
        ev("task_status", { status: "running" }),
        ...turn("THINK_SOREN", "Soren", "First findings."),
        ...turn("THINK_MIRA", "Mira", "Another view."),
        ...turn("THINK_SOREN", "Soren", "What we agree on."),
      ]);
      expect(panel().querySelector("header")!.textContent).toBe("AnalysisSoren, MiraDone");
      expect(panel().querySelector(".prose-agent")!.textContent).toBe("What we agree on.");
      expect(panel().querySelector("summary")!.textContent).toBe("Show how it got here (3 turns)");
    });

    it("a failed stage says so and shows the error", () => {
      render([
        ev("task_status", { status: "running" }),
        ev("agent_start", { agent: "PLAN_ATLAS", display_name: "Atlas", model: "m" }),
        ev("error", { agent: "PLAN_ATLAS", content: "API error (404)" }),
        ev("agent_done", { agent: "PLAN_ATLAS" }),
        ev("task_status", { status: "failed", error: "API error (404)" }),
      ]);
      expect(tabs()).toEqual(["Plan", "Result*"]);
      click("Plan");
      expect(panel().querySelector("header")!.textContent).toBe("PlanAtlasFailed");
      const alert = panel().querySelector("[role=alert]")!;
      expect(alert.textContent).toContain("does not have this model");
      expect(alert.querySelector("details")!.textContent).toContain("API error (404)");
    });

    it("shows a discussion's plan title on the one line, and what was said there when unfolded", () => {
      const asked = "Add discount codes\n\n> Talk about codes first\n> Full price when expired";
      render([ev("user_message", { content: asked }), ev("task_status", { status: "running" })]);
      expect(brief().textContent).toBe("You askedAdd discount codes");
      act(() => brief().click());
      expect(host.textContent).toContain("Full price when expired");
    });

    it("says it is getting ready before the first agent speaks", () => {
      render([ev("user_message", { content: "Hi" }), ev("task_status", { status: "running" })]);
      expect(host.textContent).toBe("You askedHiGetting ready…");
    });
  });

  describe("what was understood", () => {
    it("is one line above the stages, and opens to the full account", () => {
      render(planning());
      expect(brief().textContent).toBe("You wantCheckout should take a discount code.");
      expect(brief().getAttribute("aria-expanded")).toBe("false");
      expect(host.querySelector("dl")).toBeNull();

      act(() => brief().click());
      expect(host.querySelector("dl")!.textContent).toBe(
        "You askedAdd a discount codeYou wantCheckout should take a discount code.Kind of worka small feature",
      );
      // The agent's own words stay one click further away.
      expect(host.querySelector("details summary")!.textContent).toBe("Show the full text");
      act(() => brief().click());
      expect(host.querySelector("dl")).toBeNull();
    });

    it("is open while the request is first being read, then folds by itself", () => {
      const reading = [
        ev("user_message", { content: "Add a discount code" }),
        ev("task_status", { status: "running" }),
        ev("agent_start", { agent: "ORCH_LUMUSI", display_name: "Lumusi" }),
        ev("token", { agent: "ORCH_LUMUSI", content: "Reading the request" }),
      ];
      render(reading);
      expect(brief().getAttribute("aria-expanded")).toBe("true");
      expect(host.textContent).toContain("Reading the request");
      expect(host.textContent).toContain("Lumusi is writing…");

      render([...reading, ev("agent_done", { agent: "ORCH_LUMUSI" }), ev("agent_start", { agent: "THINK_SOREN", display_name: "Soren" })]);
      expect(brief().getAttribute("aria-expanded")).toBe("false");
    });

    it("keeps the pipeline's own chatter off the page, but not what the reader needs", () => {
      render([
        ev("user_message", { content: "Hi" }),
        ev("task_status", { status: "running" }),
        ev("status", { phase: "mcp", message: "Connecting to MCP tools…" }),
        ev("status", { phase: "setup", message: "Task: MEDIUM / domain: coding" }),
        ev("status", { phase: "project", message: "Read the project: 3 files, 3 shown to the agents in full." }),
        ...turn("ORCH_LUMUSI", "Lumusi", "Brief."),
        ev("status", { phase: "provider", message: "Claude could not answer. Switching to openrouter." }),
        ev("status", { phase: "intake", message: "Got your answers. Continuing with them." }),
      ]);
      act(() => brief().click());
      expect(host.textContent).not.toContain("MEDIUM");
      expect(host.textContent).not.toContain("MCP");
      expect(host.textContent).not.toContain("Got your answers");
      expect(host.textContent).toContain("Read the project: 3 files");
      expect(host.textContent).toContain("Switching to openrouter");
    });
  });

  describe("long text", () => {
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
  });

  describe("the questions", () => {
    it("come up in a window of their own, named for who asks", () => {
      render(asking());
      expect(dialogOpen()).toBe(true);
      expect(dialog()!.getAttribute("aria-modal")).toBe("true");
      expect(dialog()!.querySelector("h2")!.textContent).toBe("Ivor wants to check");
      // The page behind says the task waits, and how much there is to answer.
      expect(button("Answer 2 questions")).toBeDefined();
      expect(host.querySelector("form")).toBeNull();
    });

    it("asks one question at a time: single choice, then several, then sends", async () => {
      const onReply = render(asking());
      const window = dialog()!;
      expect(window.textContent).toContain("Question 1 of 2");
      expect(window.textContent).toContain("Pick one");
      expect(window.textContent).not.toContain("Which markets?Pick");

      // Nothing chosen yet: it says so and stays.
      click("Next");
      expect(window.querySelector("[role=alert]")!.textContent).toContain("Pick an answer");
      expect(window.textContent).toContain("Question 1 of 2");

      click("Full time");
      click("Part time");                       // single choice: the second replaces the first
      expect(button("Full time").getAttribute("aria-pressed")).toBe("false");
      click("Next");

      expect(window.textContent).toContain("Question 2 of 2");
      expect(window.textContent).toContain("Pick any that apply");
      click("China");
      click("Overseas");
      click("Something else");
      act(() => type(window.querySelector("form input") as HTMLInputElement, " Japan "));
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

    const planned = (text = "[Atlas]\n1. Add `discount.py`\n2. Change checkout.py"): TaskEvent[] => [
      ev("task_status", { status: "running" }),
      ev("stages", { stages: ["planner", "executor", "reviewer"] }),
      ev("stage", { stage: "planner" }),
      ...turn("PLAN_ATLAS", "Atlas", text),
      ev("waiting_for_user", { agent: "PLAN_ATLAS", about: "plan", question: "The plan is ready. Build it?", questions: [] }),
      ev("task_status", { status: "waiting_for_user" }),
    ];

    it("shows a finished plan in full and has it built once accepted", async () => {
      const long = `[Atlas]\n${Array.from({ length: 40 }, (_, i) => `${i + 1}. Step`).join("\n")}`;
      const onReply = render(planned(long));
      expect(dialog()).toBeNull();                                   // no window over the plan it is about
      expect(page.textContent).not.toContain("Answer 1 question");
      expect(page.querySelector("[role=tab][aria-selected=true]")!.textContent).toContain("Plan");
      expect(page.querySelector(".clamped")).toBeNull();
      expect(page.textContent).toContain("Nothing is built until you accept it");
      await act(async () => button("Build this plan").click());
      expect(onReply).toHaveBeenCalledExactlyOnceWith("Build it", []);
    });

    it("sends what should change in the plan, and says so above the next one", async () => {
      const onReply = render(planned());
      await act(async () => button("Change the plan").click());
      expect(button("Write it again").disabled).toBe(true);
      act(() => type(page.querySelector("textarea")!, "  No checkout change "));
      await act(async () => button("Write it again").click());
      expect(onReply).toHaveBeenCalledExactlyOnceWith("No checkout change", []);

      render([
        ...planned(),
        ev("user_reply", { content: "No checkout change" }), ev("task_status", { status: "running" }),
        ...turn("PLAN_ATLAS", "Atlas", "[Atlas]\n1. Only discount.py"),
        ev("waiting_for_user", { agent: "PLAN_ATLAS", about: "plan", question: "The plan is ready. Build it?", questions: [] }),
        ev("task_status", { status: "waiting_for_user" }),
      ]);
      expect(page.textContent).toContain("You asked for a change: No checkout change");
      expect(page.textContent).toContain("Only discount.py");
      expect(button("Build this plan")).toBeDefined();
    });

    it("asks before building when no plan was written", () => {
      render(planned(" "));
      expect(page.textContent).toContain("No plan was written");
      expect(button("Build without a plan")).toBeDefined();
      expect(button("Keep just the plan")).toBeUndefined();
    });

    it("lets the plan be all that is wanted, and shows it as the result", async () => {
      const onReply = render(planned());
      await act(async () => button("Keep just the plan").click());
      expect(onReply).toHaveBeenCalledExactlyOnceWith("Keep the plan only", []);

      render([
        ...planned(),
        ev("user_reply", { content: "Keep the plan only" }), ev("task_status", { status: "running" }),
        ev("stages", { stages: ["planner"] }),
        ev("complete", { token_summary: { total: 900 } }), ev("task_status", { status: "completed" }),
      ]);
      expect([...page.querySelectorAll("[role=tab]")].map((tab) => tab.textContent)).toEqual(["Plan", "Result"]);
      expect(page.textContent).toContain("Change checkout.py");
      expect(page.textContent).not.toContain("You asked for a change");
    });

    it("moves on to a stage when it starts, before its agent has said anything", () => {
      render([
        ...planned(), ev("user_reply", { content: "Build it" }), ev("task_status", { status: "running" }),
        ev("stage", { stage: "executor" }),
      ]);
      expect(page.querySelector("[role=tab][aria-selected=true]")!.textContent).toContain("Build");
      expect(page.textContent).toContain("The agent is thinking");
    });

    it("an agent that asked in plain words gets one typed answer", async () => {
      const onReply = render(asking([]).map((e) =>
        e.type === "waiting_for_user" ? { ...e, data: { agent: "ORCH_IVOR", question: "Which database?" } } : e,
      ));
      const window = dialog()!;
      expect(window.textContent).not.toContain("Question 1");
      expect(window.querySelector("legend")!.textContent).toBe("Which database?");
      expect(button("Answer 1 question")).toBeDefined();
      await act(async () => button("Send answers").click());
      expect(window.querySelector("[role=alert]")!.textContent).toContain("Write an answer");
      expect(onReply).not.toHaveBeenCalled();

      act(() => type(window.querySelector("textarea")!, "  Postgres "));
      await act(async () => button("Send answers").click());
      expect(onReply).toHaveBeenCalledExactlyOnceWith("Postgres", [{ question: "Which database?", answer: "Postgres" }]);
    });

    const NAMED = { id: "q1", text: "How should `all_items` list them?", multi: false, options: ["Add `sorted_items()`", "Sort always"] };

    it("sets the names an agent wrote as code in a question and its options, and sends them as written", async () => {
      const onReply = render(asking([NAMED]));
      const window = dialog()!;
      expect(window.querySelector("legend")!.textContent).toBe("How should all_items list them?");
      expect(window.querySelector("legend code")!.textContent).toBe("all_items");
      expect(button("Add sorted_items()").querySelector("code")!.textContent).toBe("sorted_items()");
      expect(window.textContent).not.toContain("`");

      click("Add sorted_items()");
      await act(async () => button("Send answers").click());
      // The agents get the text as it was written.
      expect(onReply).toHaveBeenCalledExactlyOnceWith("Add `sorted_items()`", [
        { question: "How should `all_items` list them?", answer: "Add `sorted_items()`" },
      ]);
    });

    it("names a typed answer's field in plain words", () => {
      render(asking([{ id: "q1", text: "Which `db` driver?", multi: false, options: [] }]));
      expect(dialog()!.querySelector("textarea")!.getAttribute("aria-label")).toBe("Which db driver?");
      expect(dialog()!.querySelector("legend code")!.textContent).toBe("db");
    });

    it("shows the answers that were given with their code names as code too", () => {
      render([
        ...asking([NAMED]),
        ev("user_reply", {
          content: "Add `sorted_items()`",
          answers: [{ question: "How should `all_items` list them?", answer: "Add `sorted_items()`" }],
        }),
        ev("task_status", { status: "running" }),
      ]);
      click("1 question answered");
      const window = dialog()!;
      expect(window.querySelector("dt")!.textContent).toBe("How should all_items list them?");
      expect(window.querySelector("dt code")!.textContent).toBe("all_items");
      expect(window.querySelector("dd code")!.textContent).toBe("sorted_items()");
      expect(window.textContent).not.toContain("`");
    });

    it("shows a reply that failed and lets the user try again", async () => {
      render(asking([QUESTIONS[0]]), vi.fn().mockRejectedValue(new Error("Task is not waiting")));
      click("Part time");
      await act(async () => button("Send answers").click());
      expect(dialog()!.querySelector("[role=alert]")!.textContent).toBe("Task is not waiting");
      expect(button("Send answers").disabled).toBe(false);
    });

    it("can be put aside and brought back with what was picked still there", () => {
      render(asking());
      click("Part time");
      click("Answer later");
      expect(dialogOpen()).toBe(false);

      // The page redraws while the window is aside: it stays aside.
      render(asking());
      expect(dialogOpen()).toBe(false);

      click("Answer 2 questions");
      expect(dialogOpen()).toBe(true);
      expect(button("Part time").getAttribute("aria-pressed")).toBe("true");

      act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
      expect(dialogOpen()).toBe(false);
    });

    const replied = (): TaskEvent[] => [
      ...asking(),
      ev("user_reply", {
        content: "1. How much…",
        answers: [
          { question: "How much time can you put in?", answer: "Part time" },
          { question: "Which markets?", answer: "China; Overseas" },
        ],
      }),
      ev("task_status", { status: "running" }),
    ];

    it("goes away once answered, and the answers stay one click away", () => {
      render(asking());
      render([
        ...replied(),
        ...turn("ORCH_IVOR", "Ivor", "Understanding: A part-time startup idea.\nKind of work: product strategy"),
        ev("agent_start", { agent: "THINK_SOREN", display_name: "Soren", model: "m" }),
        ev("token", { agent: "THINK_SOREN", content: "Looking at" }),
      ]);
      expect(dialog()).toBeNull();
      // The page moved on to the next stage, with what was understood now including the answers.
      expect(tabs()).toEqual(["Analyse*", "Plan", "Result"]);
      expect(brief().textContent).toBe("You wantA part-time startup idea.");

      click("2 questions answered");
      expect(dialog()!.querySelector("h2")!.textContent).toBe("What was asked, and your answers");
      expect(dialog()!.querySelector("dl")!.textContent).toBe(
        "How much time can you put in?Part timeWhich markets?China; Overseas",
      );
      expect(dialog()!.querySelector("form")).toBeNull();
      click("Close");
      expect(dialog()).toBeNull();
    });

    it("folds what the reader had opened once they answer, and keeps it folded while the stage runs again", () => {
      render(asking());
      click("Answer later");
      act(() => brief().click());
      const process = () => host.querySelector("details") as HTMLDetailsElement;
      act(() => {
        process().open = true;
        process().dispatchEvent(new Event("toggle"));
      });
      // Still open while the question waits, also when the page redraws.
      render(asking());
      expect(brief().getAttribute("aria-expanded")).toBe("true");
      expect(process().open).toBe(true);

      render([...replied(), ev("agent_start", { agent: "ORCH_IVOR", display_name: "Ivor", model: "m" })]);
      expect(brief().getAttribute("aria-expanded")).toBe("false");
      expect(host.textContent).toContain("Ivor is writing…");
      expect(panel().textContent).toBe("This stage has not started yet.");
    });
  });

  describe("the result", () => {
    const finished = (more: TaskEvent[] = []): TaskEvent[] => [
      { ...ev("user_message", { content: "Add a discount code" }), ts: "2026-01-01T00:00:00Z" },
      ev("task_status", { status: "running" }),
      ...turn("EXEC_KAI", "Kai", "Done."),
      ev("agent_start", { agent: "REV_QUINN", display_name: "Quinn", model: "anthropic/sonnet" }),
      ev("agent_text", { agent: "REV_QUINN", content: "All three requirements are met." }),
      ev("agent_done", { agent: "REV_QUINN" }),
      ev("file_changes", { files: [{ path: "discount.py", is_new: true }, { path: "checkout.py" }] }),
      ...more,
      ev("complete", { token_summary: { total: 48620 } }),
      { ...ev("task_status", { status: "completed" }), ts: "2026-01-01T00:01:52Z" },
    ];
    const approved = ev("outcome", { summary: "Checkout now takes a discount code.", verdict: "approved" });
    const figures = () =>
      [...panel().querySelectorAll("dl > div")].map((d) => `${d.querySelector("dt")!.textContent}: ${d.querySelector("dd")!.textContent}`);

    it("opens with what was done, in the review's own sentence", () => {
      render(finished([approved]));
      expect(tabs()).toEqual(["Build", "Review", "Result*"]);
      expect(panel().querySelector("h3")!.textContent).toBe("Checkout now takes a discount code.");
      expect(host.textContent).not.toContain("Task finished.");
      expect(figures()).toEqual(["Review: Approved", "Took: 1 min 52 s", "Models: m, sonnet", "Tokens: 48.6k"]);
    });

    it("without that sentence, says what it can count", () => {
      render(finished());
      expect(panel().querySelector("h3")!.textContent).toBe("Wrote 2 files.");
      expect(panel().textContent).toContain("The files were written straight into the project folder.");
      expect(figures()[0]).toBe("Review: No verdict");

      render([ev("task_status", { status: "running" }), ...turn("THINK_SOREN", "Soren", "An answer."), ev("task_status", { status: "completed" })]);
      expect(panel().querySelector("h3")!.textContent).toBe("No files were written.");
      expect(figures()).toEqual(["Model: m"]);
    });

    describe("of a run that was never going to write files", () => {
      const long = Array.from({ length: 40 }, (_, i) => `Step ${i + 1} of the plan.`).join("\n\n");
      const planned = (plan: string): TaskEvent[] => [
        ev("task_status", { status: "running" }),
        ev("stages", { stages: ["orchestrator", "thinker", "planner"] }),
        ...turn("THINK_SOREN", "Soren", "The findings."),
        ...turn("PLAN_ATLAS", "Atlas", plan),
        ev("task_status", { status: "completed" }),
      ];

      it("is the plan itself, in full", () => {
        render(planned(long));
        expect(tabs()).toEqual(["Analyse", "Plan", "Result*"]);
        expect(panel().querySelector("h3")!.textContent).toBe("The plan is written. No files were changed.");
        expect(panel().querySelector("section h4")!.textContent).toBe("Plan");
        expect(panel().querySelector("section header")!.textContent).toContain("Atlas");
        // Nothing to open: the last step is on the page.
        expect(panel().textContent).toContain("Step 40 of the plan.");
        expect(panel().textContent).not.toContain("Show all");
        expect(panel().textContent).not.toContain("The findings.");
      });

      it("is the answer when the run stopped at the analysis", () => {
        render([ev("task_status", { status: "running" }), ...turn("THINK_SOREN", "Soren", "An answer."), ev("task_status", { status: "completed" })]);
        expect(panel().querySelector("section h4")!.textContent).toBe("Analysis");
        expect(panel().querySelector("section")!.textContent).toContain("An answer.");
      });

      describe("because it was asked a question", () => {
        // No executor, but a review: the planning stage wrote the answer.
        const asked = (answer: string, review: string, more: TaskEvent[] = []): TaskEvent[] => [
          ev("task_status", { status: "running" }),
          ev("stages", { stages: ["orchestrator", "planner", "reviewer"] }),
          ...turn("ORCHESTRATOR", "Orchestrator", "Understanding: explain git worktree."),
          ...turn("PLANNER", "Planner", answer),
          ...turn("REVIEWER", "Reviewer", review),
          ...more,
          ev("task_status", { status: "completed" }),
        ];

        it("is the answer, not the review of it", () => {
          render(asked("A worktree is a second checkout of one repository.", "The explanation is accurate."));
          expect(tabs()).toEqual(["Plan", "Review", "Result*"]);
          expect(panel().querySelector("h3")!.textContent).toBe("The answer is written. No files were changed.");
          expect(panel().querySelector("section h4")!.textContent).toBe("Answer");
          expect(panel().querySelector("section")!.textContent).toContain("A worktree is a second checkout");
          expect(panel().querySelector("section")!.textContent).not.toContain("The explanation is accurate.");
        });

        it("keeps the review's own sentence on top when it wrote one", () => {
          render(asked("A worktree is a second checkout.", "Accurate.", [
            ev("outcome", { summary: "Explained what a git worktree is.", verdict: "approved" }),
          ]));
          expect(panel().querySelector("h3")!.textContent).toBe("Explained what a git worktree is.");
          expect(panel().querySelector("section h4")!.textContent).toBe("Answer");
        });

        it("falls back to the review when nothing else was said", () => {
          render(asked("", "Nothing was written to review."));
          expect(panel().querySelector("section h4")!.textContent).toBe("Review");
          expect(panel().querySelector("section")!.textContent).toContain("Nothing was written to review.");
        });
      });

      it("waits for the run to end well", () => {
        render([...planned("Half a pl").slice(0, -1), ev("task_status", { status: "failed", error: "The model stopped." })]);
        expect(panel().querySelector("section")).toBeNull();
        expect(panel().textContent).not.toContain("Half a pl");
      });
    });

    it("names an agent that failed along the way in a run that still finished", () => {
      const stumbled: TaskEvent[] = [
        ev("task_status", { status: "running" }),
        ev("agent_start", { agent: "ORCH_IVOR", display_name: "Ivor", model: "m" }),
        ev("error", { agent: "ORCH_IVOR", content: "openrouter API error (502)" }),
        ev("agent_done", { agent: "ORCH_IVOR" }),
        ...turn("EXEC_KAI", "Kai", "Done."),
      ];
      render([...stumbled, ev("task_status", { status: "completed" })]);
      expect(panel().textContent).toContain("Ivor hit an error along the way; the task still finished.");
      expect(panel().textContent).toContain("openrouter API error (502)");
      expect(panel().querySelector("[role=alert]")).toBeNull();

      // A source that failed before the agent's block opened leaves the error on its own.
      render([
        ev("task_status", { status: "running" }),
        ev("error", { agent: "ORCH_IVOR", content: "No model source could answer." }),
        ev("error", { agent: "ORCH_IVOR", content: "No model source could answer." }),
        ...turn("EXEC_KAI", "Kai", "Done."),
        ev("task_status", { status: "completed" }),
      ]);
      expect(panel().textContent).toContain("ORCH_IVOR hit an error along the way; the task still finished.");
      expect(panel().textContent!.split("No model source could answer.").length - 1).toBe(1);
      expect(panel().querySelector("[role=alert]")).toBeNull();

      // A run that failed says why itself; a clean one says nothing.
      render([...stumbled, ev("task_status", { status: "failed", error: "No result." })]);
      expect(panel().textContent).not.toContain("hit an error along the way");

      // A failure gives its reason once, under the heading, not again in a box of its own.
      const reason = "The run has no result: the executor stage produced nothing. No model source could answer.";
      render([
        ev("task_status", { status: "running" }),
        ...turn("PLAN_ATLAS", "Atlas", "The plan."),
        ev("error", { agent: "EXEC_KAI", content: "No model source could answer." }),
        ev("error", { content: "The run has no result: the executor stage produced nothing." }),
        ev("task_status", { status: "failed", error: reason }),
      ]);
      expect(panel().textContent).toContain("The Build step produced nothing, so there is no result. No model source could answer.");
      expect(panel().querySelector("[role=alert]")).toBeNull();
      // An error the reason does not cover is still shown.
      render([
        ev("task_status", { status: "running" }),
        ...turn("PLAN_ATLAS", "Atlas", "The plan."),
        ev("error", { content: "Could not read the project." }),
        ev("task_status", { status: "failed", error: "Team error: boom" }),
      ]);
      expect(panel().querySelector("[role=alert]")!.textContent).toBe("Could not read the project.");
      render([ev("task_status", { status: "running" }), ...turn("EXEC_KAI", "Kai", "Done."), ev("task_status", { status: "completed" })]);
      expect(panel().textContent).not.toContain("hit an error along the way");
    });

    it("says a finished task is loading, not running, until its record arrives", () => {
      // The task list already knows it ended; its events have not come yet.
      render([], undefined, { timeline: { ...emptyTimeline(), status: "completed" } });
      expect(host.textContent).toContain("Loading…");
      expect(host.textContent).not.toContain("still");
    });

    it("does not repeat a stage when the run had a build stage", () => {
      render([
        ev("task_status", { status: "running" }),
        ...turn("PLAN_ATLAS", "Atlas", "The plan."),
        ...turn("EXEC_KAI", "Kai", "I wrote nothing."),
        ev("task_status", { status: "completed" }),
      ]);
      expect(panel().querySelector("h3")!.textContent).toBe("No files were written.");
      expect(panel().querySelector("section")).toBeNull();
    });

    it("lists each file with what it gained and lost, from the task's branch when it has one", () => {
      const onOpenFile = vi.fn();
      render(
        finished([approved, ev("task_review", { review: "pending", files: 2, branch: "task/x-abc123", base_branch: "main" })]),
        undefined,
        {
          changes: [
            { path: "discount.py", status: "added", additions: 24, deletions: 0, binary: false, diff: "", truncated: false },
            { path: "checkout.py", status: "modified", additions: 11, deletions: 4, binary: false, diff: "", truncated: false },
          ],
          onOpenFile,
          actions: <button type="button">Merge into main</button>,
        },
      );
      expect(panel().textContent).toContain("2 files are on the task's own branch, not yet in your files.");
      expect([...panel().querySelectorAll("li")].map((li) => li.textContent)).toEqual([
        "discount.pyAdded+24", "checkout.pyModified+11 −4",
      ]);
      click("checkout.py");
      expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("checkout.py");
      expect(button("Merge into main")).toBeDefined();
    });

    it("counts a change the executor reported itself, and shows it in place", () => {
      render(finished([ev("file_changes", { files: [{ path: "checkout.py", diff: "--- a\n+++ b\n@@\n-old\n+new\n+more" }] })]));
      const rows = [...panel().querySelectorAll("li")].map((li) => li.firstElementChild!.textContent);
      expect(rows).toEqual(["discount.pyAdded", "checkout.pyModified+2 −1"]);
      expect(panel().querySelector("details pre")!.textContent).toContain("+more");
    });

    it("says where the changes went once the user has decided", () => {
      render(finished([
        ev("task_review", { review: "pending", files: 2, branch: "task/x-abc123", base_branch: "main" }),
        ev("task_review", { review: "merged", branch: "task/x-abc123", base_branch: "main" }),
      ]));
      expect(panel().textContent).toContain("Merged into main.");
      expect(panel().textContent).not.toContain("not yet in your files");
    });

    it("points at the review when it asked for more work", () => {
      render(finished([ev("outcome", { summary: "Two files were written.", verdict: "needs_work" })]));
      expect(figures()[0]).toBe("Review: Needs work");
      expect(panel().textContent).toContain("The review says this still needs work.");
      click("See the review");
      expect(tabs()).toEqual(["Build", "Review*", "Result"]);
      expect(panel().textContent).toContain("All three requirements are met.");
    });

    it("repeats what the executor said it left undone", () => {
      render(finished([ev("status", { phase: "execute", message: "Stopped before every file was written. Still missing: plan/gear.md." })]));
      expect(panel().textContent).toContain("Still missing: plan/gear.md.");
    });

    it("a run that failed says so, with the reason", () => {
      render([
        ev("task_status", { status: "running" }),
        ...turn("EXEC_KAI", "Kai", "Half."),
        ev("task_status", { status: "failed", error: "API error (404)" }),
      ]);
      expect(panel().querySelector("h3")!.textContent).toBe("Task failed.");
      expect(panel().textContent).toContain("API error (404)");
    });

    it("while the run goes on, says the result is still to come", () => {
      render(planning());
      click("Result");
      expect(panel().textContent).toBe("The task is still going. When it ends, this page says what was done.");
    });
  });

  describe("what the regression of 24 December found", () => {
  it("turns a plan's indented steps into a list, and leaves code alone", () => {
    const plan = "Execution plan:\n  Step 1: add search -> `todo.py` (MODIFY)\n    - keep `clear`\n    ```python\n    Step 9: not a step\n    ```\n  Step 2：tests";
    expect(tidy(plan)).toBe(
      "Execution plan:\n  - **Step 1:** add search -> `todo.py` (MODIFY)\n    - keep `clear`\n    ```python\n    Step 9: not a step\n    ```\n  - **Step 2:** tests",
    );
  });

  it("draws a plan's steps and their details as nested lists", () => {
    render([
      ev("task_status", { status: "running" }),
      ...turn("PLAN_ATLAS", "Atlas", "Execution plan:\n  Step 1: add search\n    - keep `clear`\n    - no new import\n  Step 2: tests"),
    ]);
    const lists = host.querySelectorAll(".prose-agent ul");
    expect(lists.length).toBe(2);
    expect(host.querySelectorAll(".prose-agent ul ul li").length).toBe(2);
  });

  it("draws a review's files with their points, and the proposed tests as code", () => {
    render([
      ev("task_status", { status: "running" }),
      ...turn("REV_QUINN", "Quinn", "Code review:\n  todo.py: CLEAN\n    - no import\n    - returns a bool\n  tests/test_todo.py: CLEAN\n    - nine cases\n\nTests:\n--- TESTS: tests/test_todo.py (optional) ---\ndef test_empty():\n    assert todo.count() == 0\n--- END TESTS ---"),
    ]);
    expect(host.querySelectorAll(".prose-agent > ul > li").length).toBe(2);
    expect(host.querySelectorAll(".prose-agent ul ul li").length).toBe(3);
    expect(host.querySelector(".prose-agent pre")?.textContent).toBe("def test_empty():\n    assert todo.count() == 0\n");
    expect(host.querySelector(".prose-agent")?.textContent).not.toMatch(/TESTS/);
  });

  it("says a stage was stopped when its turn was cut short", () => {
    render([
      ev("task_status", { status: "running" }),
      ev("agent_start", { agent: "PLAN_ATLAS", display_name: "Atlas", model: "m" }),
      ev("agent_text", { agent: "PLAN_ATLAS", content: "Half a pl" }),
      ev("task_status", { status: "cancelled" }),
    ]);
    const plan = [...host.querySelectorAll('[role="tab"]')].find((tab) => /计划|Plan/.test(tab.textContent ?? ""));
    act(() => (plan as HTMLElement).click());
    expect(host.textContent).toMatch(/已停止|Stopped/);
    expect(host.textContent).not.toMatch(/完成 ·|Done ·/);
  });

  it("draws code in the summary as code, not with its backticks", () => {
    render([
      ev("task_status", { status: "running" }),
      ...turn("EXEC_KAI", "Kai", "Done."),
      ev("outcome", { summary: "Added `rename()` to `todo.py`.", verdict: "approved" }),
      ev("task_status", { status: "completed" }),
    ]);
    expect(host.textContent).toContain("Added rename() to todo.py.");
    expect([...host.querySelectorAll("code")].map((code) => code.textContent)).toEqual(expect.arrayContaining(["rename()", "todo.py"]));
  });
});

  describe("the project's tests", () => {
    const built = (): TaskEvent[] => [
      ev("user_message", { content: "Add a discount" }),
      ev("task_status", { status: "running" }),
      ev("stages", { stages: ["orchestrator", "planner", "executor", "reviewer"] }),
      ...turn("PLAN_ATLAS", "Atlas", "1. Write discount.py"),
    ];
    const asked = () => [
      ...built(),
      ev("waiting_for_user", { agent: "REV_QUINN", about: "tests", question: "May this project's tests be run before each review?", questions: [] }),
      ev("task_status", { status: "waiting_for_user" }),
    ];
    const tests = (data: Record<string, unknown>) => ev("tests", { command: "pytest", passed: null, failed: null, output: "", reason: "", detail: "", ...data });
    const button = (name: string) => [...page.querySelectorAll("button")].find((b) => b.textContent === name)!;

    it("asks on the page, saying what is run and where, and sends either answer", async () => {
      const reply = render(asked());
      expect(page.querySelector("[role=dialog]")).toBeNull();
      expect(page.textContent).toContain("code an agent has just written");
      await act(async () => button("Don't run them").click());
      expect(reply).toHaveBeenLastCalledWith("Don't run them", []);
      act(() => root.render(null));
      const again = render(asked());
      await act(async () => button("Run them").click());
      expect(again).toHaveBeenLastCalledWith("Run them", []);
    });

    it("stops asking once answered, and does not count it among the questions", () => {
      render([...asked(), ev("user_reply", { content: "Run them", answers: [] }), ev("task_status", { status: "running" })]);
      expect(button("Run them")).toBeUndefined();
      expect(page.textContent).not.toContain("answered");
    });

    it("shows the last result over the review and on the result page", () => {
      const events = [
        ...built(), ...turn("EXEC_KAI", "Kai", "Done."), ev("stage", { stage: "reviewer" }),
        tests({ status: "failed", passed: 21, failed: 2, output: "E assert 1 == 2" }),
        tests({ status: "running" }),
        tests({ status: "passed", passed: 23, failed: 0 }),
        ...turn("REV_QUINN", "Quinn", "Fine."), ev("complete", {}), ev("task_status", { status: "completed" }),
      ];
      render(events);
      expect(page.textContent).toContain("23 passed");
      act(() => [...page.querySelectorAll<HTMLElement>("[role=tab]")].find((b) => b.textContent?.includes("Review"))!.click());
      expect(page.querySelector("section[aria-label=Tests]")!.textContent).toContain("23 passed");
      expect(page.textContent).not.toContain("E assert");
    });

    it("says while they run, and why there is no result", () => {
      render([...built(), ...turn("EXEC_KAI", "Kai", "Done."), ev("stage", { stage: "reviewer" }), tests({ status: "running" })]);
      expect(page.querySelector("section[aria-label=Tests]")!.textContent).toContain("Running");
      act(() => root.render(null));
      render([...built(), ...turn("EXEC_KAI", "Kai", "Done."), ev("stage", { stage: "reviewer" }),
        tests({ status: "not_run", reason: "missing", detail: "node_modules" })]);
      expect(page.textContent).toContain("The tests need node_modules, which is not installed");
    });
  });
});

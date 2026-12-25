import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../types";
import { applyEvent, applyEvents, emptyTimeline, type TimelineItem } from "./timeline";

let seq = 0;
const stored = (type: string, data: Record<string, unknown> = {}): TaskEvent => ({ seq: ++seq, type, data });
const live = (type: string, data: Record<string, unknown> = {}): TaskEvent => ({ seq: null, type, data });
const agents = (items: TimelineItem[]) =>
  items.filter((i): i is Extract<TimelineItem, { kind: "agent" }> => i.kind === "agent");

describe("timeline", () => {
  it("builds an agent card from start, tokens and done", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("user_message", { content: "build it" }),
      stored("agent_start", { agent: "KAI", display_name: "Kai", color: "#0af", model: "m1" }),
      live("token", { agent: "KAI", content: "Hel" }),
      live("token", { agent: "KAI", content: "lo" }),
    ]);
    expect(tl.items[0]).toMatchObject({ kind: "user", text: "build it" });
    expect(agents(tl.items)).toEqual([
      expect.objectContaining({ name: "Kai", color: "#0af", model: "m1", text: "Hello", streaming: true }),
    ]);

    const done = applyEvents(tl, [
      stored("agent_text", { agent: "KAI", content: "Hello" }),
      stored("agent_done", { agent: "KAI" }),
      stored("agent_output", { agent: "KAI", content: "Hel" }),
    ]);
    expect(agents(done.items)).toEqual([expect.objectContaining({ text: "Hello", streaming: false })]);
  });

  it("uses the stored full text when replaying a finished task (no tokens)", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("agent_start", { agent: "KAI" }),
      stored("agent_text", { agent: "KAI", content: "the whole answer" }),
      stored("agent_done", { agent: "KAI" }),
      stored("agent_output", { agent: "KAI", content: "the whole" }),
    ]);
    expect(agents(tl.items)).toEqual([
      expect.objectContaining({ text: "the whole answer", streaming: false }),
    ]);
  });

  it("joining mid-stream: partial text, then tokens continue from it", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("agent_start", { agent: "KAI" }),
      live("agent_partial", { agent: "KAI", content: "half " }),
      live("token", { agent: "KAI", content: "done" }),
    ]);
    expect(agents(tl.items)[0].text).toBe("half done");
  });

  it("reconnecting mid-stream: the partial replaces what was shown, without doubling", () => {
    seq = 0;
    let tl = applyEvents(emptyTimeline(), [
      stored("agent_start", { agent: "KAI" }),
      live("token", { agent: "KAI", content: "one " }),
    ]);
    // connection drops; "two " is missed; on reconnect the server sends the text so far
    tl = applyEvents(tl, [
      live("agent_partial", { agent: "KAI", content: "one two " }),
      live("token", { agent: "KAI", content: "three" }),
    ]);
    expect(agents(tl.items)).toHaveLength(1);
    expect(agents(tl.items)[0].text).toBe("one two three");
  });

  it("keeps two agents streaming in parallel apart", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("agent_start", { agent: "QUINN" }),
      stored("agent_start", { agent: "LENA" }),
      live("token", { agent: "LENA", content: "L1 " }),
      live("token", { agent: "QUINN", content: "Q1 " }),
      live("token", { agent: "LENA", content: "L2" }),
      stored("agent_done", { agent: "QUINN" }),
      live("token", { agent: "LENA", content: " L3" }),
    ]);
    const [quinn, lena] = agents(tl.items);
    expect(quinn).toMatchObject({ agent: "QUINN", text: "Q1 ", streaming: false });
    expect(lena).toMatchObject({ agent: "LENA", text: "L1 L2 L3", streaming: true });
  });

  it("gives an agent that runs twice two separate cards", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("agent_start", { agent: "KAI" }),
      stored("agent_text", { agent: "KAI", content: "first" }),
      stored("agent_done", { agent: "KAI" }),
      stored("agent_start", { agent: "KAI" }),
      stored("agent_text", { agent: "KAI", content: "second" }),
      stored("agent_done", { agent: "KAI" }),
    ]);
    expect(agents(tl.items).map((a) => a.text)).toEqual(["first", "second"]);
  });

  it("keeps an executor that carries on in the block it began", () => {
    seq = 0;
    const first = "--- FILE: a.md ---\nA\n--- END FILE ---\n\nNext: b.md\n";
    const more = "--- FILE: b.md ---\nB\n--- END FILE ---";
    const writing = applyEvents(emptyTimeline(), [
      stored("agent_start", { agent: "EXEC_KAI", display_name: "Kai" }),
      stored("agent_text", { agent: "EXEC_KAI", content: first }),
      stored("agent_done", { agent: "EXEC_KAI" }),
      stored("agent_continues", { agent: "EXEC_KAI", resumes: false, next: "b.md" }),
      stored("agent_start", { agent: "EXEC_KAI", display_name: "Kai" }),
      live("token", { agent: "EXEC_KAI", content: "--- FILE: b.md" }),
    ]);
    expect(agents(writing.items)).toEqual([
      expect.objectContaining({ streaming: true, text: `${first.trimEnd()}\n\n--- FILE: b.md` }),
    ]);

    const done = applyEvents(writing, [
      stored("agent_text", { agent: "EXEC_KAI", content: more }),
      stored("agent_done", { agent: "EXEC_KAI" }),
      stored("agent_whole", { agent: "EXEC_KAI", content: "the whole answer, as the backend joined it" }),
    ]);
    expect(agents(done.items)).toEqual([
      expect.objectContaining({ streaming: false, text: "the whole answer, as the backend joined it" }),
    ]);
  });

  it("resumes a file that was cut off at the very character, also for a client joining midway", () => {
    seq = 0;
    const half = "--- FILE: a.md ---\nHel";
    const tl = applyEvents(emptyTimeline(), [
      stored("agent_start", { agent: "EXEC_KAI" }),
      stored("agent_text", { agent: "EXEC_KAI", content: half }),
      stored("agent_done", { agent: "EXEC_KAI" }),
      stored("agent_continues", { agent: "EXEC_KAI", resumes: true, next: "a.md" }),
      stored("agent_start", { agent: "EXEC_KAI" }),
      live("agent_partial", { agent: "EXEC_KAI", content: "lo wor" }),
      live("token", { agent: "EXEC_KAI", content: "ld" }),
    ]);
    expect(agents(tl.items)).toEqual([expect.objectContaining({ text: `${half}lo world`, streaming: true })]);
  });

  it("applies each stored event once, even when a replay overlaps", () => {
    seq = 0;
    const events = [
      stored("user_message", { content: "hi" }),
      stored("status", { message: "working", phase: "setup" }),
      stored("agent_start", { agent: "KAI" }),
    ];
    const once = applyEvents(emptyTimeline(), events);
    const twice = applyEvents(once, events);
    expect(twice.items).toEqual(once.items);
    expect(twice.lastSeq).toBe(3);
  });

  it("attaches an agent's error to its card and shows other errors on their own", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("agent_start", { agent: "KAI" }),
      stored("error", { agent: "KAI", content: "API error (404)" }),
      stored("agent_done", { agent: "KAI" }),
      stored("error", { content: "Team error: boom" }),
    ]);
    expect(agents(tl.items)[0].error).toBe("API error (404)");
    expect(tl.items.at(-1)).toMatchObject({ kind: "error", text: "Team error: boom" });
  });

  it("pairs a question with its reply", () => {
    seq = 0;
    let tl = applyEvents(emptyTimeline(), [
      stored("waiting_for_user", { agent: "ATLAS", question: "Proceed?" }),
      stored("task_status", { status: "waiting_for_user" }),
    ]);
    expect(tl.status).toBe("waiting_for_user");
    expect(tl.items[0]).toMatchObject({ kind: "question", question: "Proceed?" });
    expect((tl.items[0] as { answer?: string }).answer).toBeUndefined();

    tl = applyEvent(tl, stored("user_reply", { content: "yes" }));
    expect(tl.items[0]).toMatchObject({ kind: "question", answer: "yes" });
  });

  it("keeps an ask question by question, with the answers the reply carries", () => {
    seq = 0;
    let tl = applyEvents(emptyTimeline(), [
      stored("stages", { stages: ["orchestrator", "planner"] }),
      stored("waiting_for_user", {
        agent: "ORCH_IVOR", question: "1. Time?",
        questions: [{ id: "q1", text: "Time?", multi: false, options: ["Full", "Part"] }, { text: "" }],
      }),
    ]);
    expect(tl.stages).toEqual(["orchestrator", "planner"]);
    expect(tl.items[0]).toMatchObject({
      kind: "question",
      questions: [{ id: "q1", text: "Time?", multi: false, options: ["Full", "Part"] }],
    });

    tl = applyEvent(tl, stored("user_reply", { content: "Part", answers: [{ question: "Time?", answer: "Part" }] }));
    expect(tl.items[0]).toMatchObject({ answer: "Part", answers: [{ question: "Time?", answer: "Part" }] });
  });

  it("normalises both shapes of file_changes", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("file_changes", {
        files: [{ path: "a.py", is_new: true, diff: "+x" }], base_dir: "/proj",
      }),
      stored("file_changes", { changes: [{ path: "b.py" }, "c.py"] }),
      stored("file_changes", { changes: [] }),
    ]);
    const files = tl.items.filter((i) => i.kind === "files");
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ baseDir: "/proj", files: [{ path: "a.py", isNew: true, diff: "+x" }] });
    expect(files[1]).toMatchObject({ files: [{ path: "b.py", isNew: false }, { path: "c.py", isNew: false }] });
  });

  it("gives written files from the project's folder, not from the disk's root", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("file_changes", {
        base_dir: "/home/me/proj/",
        changes: [
          { path: "/home/me/proj/plan/week1.md", is_new: true },
          { path: "/home/me/project-two/x.md" },      // a folder that only starts the same
          "/home/me/proj/notes.md",
        ],
      }),
    ]);
    expect(tl.items[0]).toMatchObject({
      files: [{ path: "plan/week1.md" }, { path: "/home/me/project-two/x.md" }, { path: "notes.md" }],
    });
  });

  it("ends the timeline and stops any streaming card on a final status", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("task_status", { status: "running" }),
      stored("agent_start", { agent: "KAI" }),
      live("token", { agent: "KAI", content: "partial" }),
      stored("complete", { token_summary: { total: 1234 } }),
      stored("task_status", { status: "cancelled" }),
    ]);
    expect(agents(tl.items)[0].streaming).toBe(false);
    expect(tl.items.at(-1)).toMatchObject({ kind: "end", status: "cancelled" });
    expect(tl.totalTokens).toBe(1234);
    expect(tl.status).toBe("cancelled");
  });

  it("does not mutate the previous timeline", () => {
    seq = 0;
    const a = applyEvent(emptyTimeline(), stored("agent_start", { agent: "KAI" }));
    const snapshot = JSON.stringify(a);
    applyEvent(a, live("token", { agent: "KAI", content: "x" }));
    expect(JSON.stringify(a)).toBe(snapshot);
  });
});

describe("the project rules a run carried", () => {
  it("is nothing until the backend says", () => {
    expect(emptyTimeline().projectContext).toBeNull();
  });

  it("keeps the rules, how many there were to choose from, and whether the brief was read", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("user_message", { content: "add search" }),
      stored("project_context", {
        rules: [{ id: "r1", text: "Run npm test", origin: "extracted", stages: ["executor", "reviewer"] }],
        available: 6,
        brief: true,
      }),
    ]);
    expect(tl.projectContext).toEqual({
      rules: [{ id: "r1", text: "Run npm test", origin: "extracted", stages: ["executor", "reviewer"] }],
      available: 6,
      brief: true,
    });
    // It is said beside the run, not as a step of it.
    expect(tl.items).toHaveLength(1);
  });

  it("lists a rule once when it is reported again, with every stage that got it", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [
      stored("project_context", { rules: [{ id: "r1", text: "Run npm test", origin: "extracted", stages: ["planner"] }], available: 4, brief: true }),
      stored("project_context", {
        rules: [
          { id: "r1", text: "Run npm test", origin: "extracted", stages: ["planner", "reviewer"] },
          { id: "r2", text: "No lock files", origin: "extracted", stages: [] },
        ],
        available: 4,
        brief: false,
      }),
    ]);
    expect(tl.projectContext?.rules.map((rule) => [rule.id, rule.stages])).toEqual([["r1", ["planner", "reviewer"]], ["r2", []]]);
    expect(tl.projectContext?.brief).toBe(true);
  });

  it("puts up with a payload that is not what was promised", () => {
    seq = 0;
    const tl = applyEvents(emptyTimeline(), [stored("project_context", { rules: "none", available: "many" })]);
    expect(tl.projectContext).toEqual({ rules: [], available: 0, brief: false });
  });
});

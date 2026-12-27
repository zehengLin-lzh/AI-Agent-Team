// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { adviceOn } from "../state/report";
import { applyEvent, emptyTimeline } from "../state/timeline";
import { click, mount, withText } from "../testing";
import type { TaskEvent } from "../types";
import { Timeline } from "./Timeline";

const REPORT = {
  files: [
    { path: "todo.py", is_new: false, added: 6, removed: 2, places: [] },
    { path: "tests/test_due.py", is_new: true, added: 9, removed: 0, places: [] },
  ],
  size: { level: "small", files: 2, added: 15, removed: 2, percent: 4.2, new_project: false },
  used_by: ["cli.py"], used_by_count: 1, tests_added: ["tests/test_due.py"], tests_changed: [] as string[],
  changes: [{
    what: "A to-do can have a due date", why: "You asked to see when things are due",
    places: [{ path: "todo.py", is_new: false, places: [{ start: 4, end: 9, names: ["add"] }] }],
  }],
  affects: ["The list has one more column"], try: ["Add a to-do due yesterday"],
};
const TESTS = { status: "passed", command: "pytest", passed: 17, failed: 0, output: "", reason: "", detail: "", failed_before: false };

function run(over: { report?: object | null; tests?: object | null; verdict?: string } = {}) {
  const events: [string, object][] = [
    ["user_message", { content: "Add due dates" }],
    ["stages", { stages: ["executor", "reviewer"] }],
    ["agent_start", { agent: "EXEC_KAI", display_name: "Kai" }], ["agent_done", { agent: "EXEC_KAI" }],
    ...(over.tests === null ? [] : [["tests", { ...TESTS, ...over.tests }] as [string, object]]),
    ["agent_start", { agent: "REV_QUINN", display_name: "Quinn" }],
    ["agent_text", { agent: "REV_QUINN", content: "Read it all.\n\nChange: A to-do can have a due date\nWhy: asked for\nWhere: todo.py: add\nAffects: none\nTry: add one\n\nSummary: Due dates.\nVerdict: APPROVED" }],
    ["agent_done", { agent: "REV_QUINN" }],
    ["file_changes", { base_dir: "/p", changes: [{ path: "/p/todo.py", is_new: false, diff: "-old line\n+new line\n" }, { path: "/p/tests/test_due.py", is_new: true }] }],
    ["outcome", { summary: "To-dos can have due dates.", verdict: over.verdict ?? "approved" }],
    ...(over.report === null ? [] : [["change_report", { ...REPORT, ...over.report }] as [string, object]]),
    ["complete", { token_summary: { total_tokens: 1200 } }],
    ["task_status", { status: "completed" }],
  ];
  return events.reduce((tl, [type, data], i) => applyEvent(tl, { seq: i + 1, type, ts: "2026-12-27T10:00:00", data } as TaskEvent), emptyTimeline());
}

describe("whether a change can be used", () => {
  const advise = (over: Parameters<typeof run>[0], warnings = 0) => {
    const tl = run(over);
    return adviceOn(tl.report!, tl.outcome, tl.tests, warnings);
  };

  it("is good only when tests ran, passed, and the review agrees", () => {
    expect(advise({})).toEqual({ tone: "good", reasons: [] });
    expect(advise({ tests: null }).reasons).toEqual(["untested"]);
    expect(advise({ tests: { status: "not_run", reason: "no_tests" } }).reasons).toEqual(["untested"]);
    expect(advise({ verdict: "" }).reasons).toEqual(["noVerdict"]);
    expect(advise({}, 1).reasons).toEqual(["warnings"]);
  });
  it("says so when tests that were there before were edited, or the change is large", () => {
    expect(advise({ report: { tests_changed: ["tests/test_a.py"], size: { ...REPORT.size, level: "large" } } }))
      .toEqual({ tone: "look", reasons: ["testsChanged", "large"] });
  });
  it("stops at failing tests and at a review that wants more, but not at tests that failed before", () => {
    expect(advise({ tests: { status: "failed", failed: 2 }, verdict: "needs_work" })).toEqual({ tone: "stop", reasons: ["testsFailed", "needsWork"] });
    expect(advise({ tests: { status: "failed", failed: 2, failed_before: true } })).toEqual({ tone: "look", reasons: ["failedBefore"] });
  });
  it("does not ask for tests of a change to documents", () => {
    expect(advise({ tests: null, report: { files: [{ path: "README.md", added: 1, removed: 0 }] } }).tone).toBe("good");
  });
});

describe("the result page of a change", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  beforeEach(() => i18n.changeLanguage("en"));
  afterEach(() => page.unmount());

  it("says what changed, why, where, what it affects and how it was tested, with the code closed", async () => {
    page = await mount(<Timeline timeline={run()} />);
    const text = page.host.textContent!;
    for (const said of [
      "Good to use", "Small", "2 files · +15 −2 · about 4% of the code now, without tests", "1 other file uses the changed code",
      "A to-do can have a due date", "Why: You asked to see when things are due", "add (lines 4–9)",
      "The list has one more column", "17 passed", "1 test file is new or has new tests", "Try it: Add a to-do due yesterday",
    ]) expect(text).toContain(said);
    expect([...page.host.querySelectorAll("details")].every((d) => !d.open)).toBe(true);
    // Folded in, for a folder that is written to directly and has no panel of changes.
    expect(page.host.querySelector("[data-change] details pre")!.textContent).toContain("+new line");
  });

  it("opens the changes panel at the file when there is one", async () => {
    const open = vi.fn();
    page = await mount(<Timeline timeline={run()} onOpenFile={open} changes={[
      { path: "app/todo.py", status: "modified", additions: 6, deletions: 2, binary: false, diff: "", truncated: false },
    ]} />);
    await click(withText<HTMLButtonElement>(page.host, "button", "See the code"));
    expect(open).toHaveBeenCalledWith("app/todo.py");
  });

  it("keeps the older page for a run without a report", async () => {
    page = await mount(<Timeline timeline={run({ report: null })} />);
    expect(page.host.querySelector("[data-advice]")).toBeNull();
    expect(page.host.textContent).toContain("todo.py");
  });

  it("does not repeat the reviewer's lines in the review itself", async () => {
    page = await mount(<Timeline timeline={run()} />);
    await click([...page.host.querySelectorAll<HTMLElement>("[role=tab]")].find((tab) => tab.textContent!.includes("Review"))!);
    expect(page.host.textContent).toContain("Read it all.");
    expect(page.host.textContent).not.toMatch(/Where:|Affects:|Verdict/);
  });
});

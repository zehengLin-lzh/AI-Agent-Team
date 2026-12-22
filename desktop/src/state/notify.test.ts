import { beforeEach, describe, expect, it } from "vitest";
import { makeTask } from "../testing";
import {
  DEFAULT_PREFS,
  loadPrefs,
  noticesFor,
  oneLine,
  savePrefs,
  waitingCount,
  worthSending,
} from "./notify";

const asking = (id: string, question = "Which database?") =>
  makeTask({
    id,
    status: "waiting_for_user",
    pending_question: { agent: "Soren", question },
    updated_at: `2026-01-01T00:00:0${question.length % 10}Z`,
  });
const away = { focused: false, selected: null };

describe("noticesFor", () => {
  it("says nothing on the first reading, whatever is already waiting", () => {
    const tasks = [asking("a"), makeTask({ id: "b", review: "pending", review_files: 2 })];
    expect(noticesFor(null, tasks)).toEqual([]);
  });

  it("announces a question when a task starts waiting", () => {
    const notices = noticesFor([makeTask({ id: "a", status: "running" })], [asking("a")]);
    expect(notices.map((n) => n.kind)).toEqual(["question"]);
    expect(notices[0].taskId).toBe("a");
  });

  it("does not repeat a question that is still open", () => {
    expect(noticesFor([asking("a")], [asking("a")])).toEqual([]);
  });

  it("announces a second, different question from the same task", () => {
    const notices = noticesFor([asking("a", "Which database?")], [asking("a", "Which port?")]);
    expect(notices.map((n) => n.kind)).toEqual(["question"]);
    expect(notices[0].key).not.toBe(noticesFor([makeTask({ id: "a" })], [asking("a", "Which database?")])[0].key);
  });

  it("announces a task that appears already asking", () => {
    expect(noticesFor([], [asking("new")]).map((n) => n.kind)).toEqual(["question"]);
  });

  it("announces changes to review once, when they first wait", () => {
    const running = makeTask({ id: "a", status: "running" });
    const done = makeTask({ id: "a", status: "completed", review: "pending", review_files: 3 });
    expect(noticesFor([running], [done]).map((n) => n.kind)).toEqual(["review"]);
    expect(noticesFor([done], [done])).toEqual([]);
    expect(noticesFor([done], [{ ...done, review: "merged" }])).toEqual([]);
  });

  it("announces a failure when it happens, not one found already failed", () => {
    const failed = makeTask({ id: "a", status: "failed", error: "boom" });
    expect(noticesFor([makeTask({ id: "a", status: "running" })], [failed]).map((n) => n.kind)).toEqual(["failed"]);
    expect(noticesFor([failed], [failed])).toEqual([]);
    expect(noticesFor([], [failed])).toEqual([]);
  });

  it("says nothing when a task completes with nothing to review", () => {
    expect(noticesFor([makeTask({ id: "a", status: "running" })], [makeTask({ id: "a", status: "completed" })])).toEqual([]);
  });

  it("can announce a failure together with what the task left to review", () => {
    const notices = noticesFor(
      [makeTask({ id: "a", status: "running" })],
      [makeTask({ id: "a", status: "failed", review: "pending", review_files: 1 })],
    );
    expect(notices.map((n) => n.kind).sort()).toEqual(["failed", "review"]);
  });
});

describe("worthSending", () => {
  const notices = noticesFor([makeTask({ id: "a", status: "running" })], [asking("a")]);

  it("sends when the user is elsewhere", () => {
    expect(worthSending(notices, DEFAULT_PREFS, away, new Set())).toHaveLength(1);
  });

  it("stays quiet when the user is looking at that very task", () => {
    expect(worthSending(notices, DEFAULT_PREFS, { focused: true, selected: "a" }, new Set())).toEqual([]);
  });

  it("sends when the window is in front but on another task", () => {
    expect(worthSending(notices, DEFAULT_PREFS, { focused: true, selected: "b" }, new Set())).toHaveLength(1);
  });

  it("sends when that task is open but the window is not in front", () => {
    expect(worthSending(notices, DEFAULT_PREFS, { focused: false, selected: "a" }, new Set())).toHaveLength(1);
  });

  it("never sends the same moment twice", () => {
    expect(worthSending(notices, DEFAULT_PREFS, away, new Set([notices[0].key]))).toEqual([]);
  });

  it("respects the master switch and the per-kind switches", () => {
    expect(worthSending(notices, { ...DEFAULT_PREFS, enabled: false }, away, new Set())).toEqual([]);
    expect(worthSending(notices, { ...DEFAULT_PREFS, question: false }, away, new Set())).toEqual([]);
    expect(worthSending(notices, { ...DEFAULT_PREFS, review: false, failed: false }, away, new Set())).toHaveLength(1);
  });
});

describe("waitingCount", () => {
  it("counts questions and pending reviews, each task once", () => {
    const tasks = [
      asking("a"),
      makeTask({ id: "b", status: "completed", review: "pending", review_files: 1 }),
      makeTask({ id: "c", status: "running" }),
      makeTask({ id: "d", status: "completed", review: "merged" }),
    ];
    expect(waitingCount(tasks)).toBe(2);
    expect(waitingCount([])).toBe(0);
  });
});

describe("preferences", () => {
  beforeEach(() => localStorage.clear());

  it("are all on until changed", () => {
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
  });

  it("survive a reload", () => {
    savePrefs({ ...DEFAULT_PREFS, failed: false });
    expect(loadPrefs().failed).toBe(false);
    expect(loadPrefs().question).toBe(true);
  });

  it("fall back to the defaults when what was saved is unreadable", () => {
    localStorage.setItem("matAgent.notify", "{not json");
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
  });
});

describe("oneLine", () => {
  it("flattens whitespace and shortens", () => {
    expect(oneLine("a\n\n  b")).toBe("a b");
    expect(oneLine("x".repeat(200), 20)).toHaveLength(20);
  });
});

import type { ChangeReport, Outcome, TestResult } from "./timeline";

/** Whether the changes can be used as they are, and what speaks against it. */
export interface Advice {
  tone: "good" | "look" | "stop";
  reasons: ("needsWork" | "testsFailed" | "failedBefore" | "noVerdict" | "testsChanged" | "untested" | "large" | "warnings")[];
}

const WORDS_ONLY = /\.(?:md|mdx|txt|rst|adoc)$/i;

/**
 * Worked out from what happened, never from how the work is described: "good"
 * needs a review that passed and tests that ran, and nothing left to look at.
 */
export function adviceOn(report: ChangeReport, outcome: Outcome | null, tests: TestResult | null, warnings: number): Advice {
  const stop: Advice["reasons"] = [];
  if (tests?.status === "failed" && !tests.failedBefore) stop.push("testsFailed");
  if (outcome?.verdict === "needs_work") stop.push("needsWork");
  if (stop.length) return { tone: "stop", reasons: stop };

  const look: Advice["reasons"] = [];
  if (!outcome?.verdict) look.push("noVerdict");
  if (tests?.status === "failed") look.push("failedBefore");
  else if (tests?.status !== "passed" && !report.files.every((f) => WORDS_ONLY.test(f.path))) look.push("untested");
  if (report.testsChanged.length) look.push("testsChanged");
  if (report.level === "large" && !report.newProject) look.push("large");
  if (warnings) look.push("warnings");
  return { tone: look.length ? "look" : "good", reasons: look };
}

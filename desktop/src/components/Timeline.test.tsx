// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { applyEvents, emptyTimeline } from "../state/timeline";
import type { TaskEvent } from "../types";
import { ReplyBar } from "./ReplyBar";
import { Timeline, readableText } from "./Timeline";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let seq = 0;
const ev = (type: string, data: Record<string, unknown>): TaskEvent => ({
  seq: ++seq, type, ts: "2026-01-01T00:00:00Z", data,
});

const asking = (): TaskEvent[] => [
  ev("agent_start", { agent: "ORCH_IVOR", display_name: "Ivor", color: "#6366f1", model: "m" }),
  ev("agent_text", { agent: "ORCH_IVOR", content: "Need more detail." }),
  ev("agent_done", { agent: "ORCH_IVOR" }),
  ev("waiting_for_user", { agent: "ORCH_IVOR", question: "Which database?" }),
];

describe("questions and review notes", () => {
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

  const type = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const submit = () =>
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

  it("names the asking agent and points to the reply bar while waiting", () => {
    const timeline = applyEvents(emptyTimeline(), asking());
    act(() => root.render(<Timeline items={timeline.items} waiting />));
    expect(host.textContent).toContain("Ivor asks");
    expect(host.textContent).toContain("Which database?");
    expect(host.textContent).toContain("Type your answer below.");
  });

  it("shows the answer once answered", () => {
    const timeline = applyEvents(emptyTimeline(), [...asking(), ev("user_reply", { content: "Postgres" })]);
    act(() => root.render(<Timeline items={timeline.items} />));
    expect(host.textContent).toContain("Your answer: Postgres");
    expect(host.textContent).not.toContain("Type your answer below.");
  });

  it("does not ask for an answer when the task is no longer waiting", () => {
    const timeline = applyEvents(emptyTimeline(), asking());
    act(() => root.render(<Timeline items={timeline.items} />));
    expect(host.textContent).not.toContain("Type your answer below.");
  });

  it("reply bar sends the trimmed answer", async () => {
    const onReply = vi.fn().mockResolvedValue(undefined);
    act(() => root.render(<ReplyBar asker="Ivor" onReply={onReply} />));
    const input = host.querySelector("input") as HTMLInputElement;
    const send = host.querySelector("button[type=submit]") as HTMLButtonElement;
    expect(input.placeholder).toBe("Answer Ivor");
    expect(send.disabled).toBe(true);

    act(() => type(input, "  Postgres "));
    expect(send.disabled).toBe(false);
    await act(async () => {
      submit();
    });
    expect(onReply).toHaveBeenCalledExactlyOnceWith("Postgres");
  });

  it("reply bar shows a failed reply and lets the user try again", async () => {
    const onReply = vi.fn().mockRejectedValue(new Error("Task is not waiting"));
    act(() => root.render(<ReplyBar onReply={onReply} />));
    act(() => type(host.querySelector("input") as HTMLInputElement, "x"));
    await act(async () => {
      submit();
    });
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Task is not waiting");
    expect((host.querySelector("button[type=submit]") as HTMLButtonElement).disabled).toBe(false);
  });

  it("marks where changes were put up for review, then only what became of them", () => {
    const waitingForReview = applyEvents(emptyTimeline(), [
      ev("task_review", { review: "pending", files: 2, branch: "task/x-abc123" }),
    ]);
    act(() => root.render(<Timeline items={waitingForReview.items} />));
    expect(host.textContent).toContain("2 files are waiting for your review.");

    const merged = applyEvents(waitingForReview, [
      ev("task_review", { review: "merged", branch: "task/x-abc123", base_branch: "main" }),
    ]);
    act(() => root.render(<Timeline items={merged.items} />));
    expect(host.textContent).toContain("Merged into main.");
    expect(host.textContent).not.toContain("waiting for your review");
  });
});

describe("readableText", () => {
  it("drops the handoff block agents append for the next stage", () => {
    expect(readableText("Plan.\n\n---HANDOFF--- status: pass flags: [] ---END_HANDOFF---")).toBe("Plan.");
  });
  it("drops an unfinished block while the agent is still writing it", () => {
    expect(readableText("Plan.\n---HANDOFF--- status: pa")).toBe("Plan.");
  });
  it("leaves ordinary text alone", () => {
    expect(readableText("A --- B\n\n---\n\nC")).toBe("A --- B\n\n---\n\nC");
  });
});

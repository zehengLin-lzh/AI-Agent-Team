// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { applyEvents, emptyTimeline } from "../state/timeline";
import type { TaskEvent } from "../types";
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

describe("question card", () => {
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

  it("names the asking agent and sends the typed answer", async () => {
    const onReply = vi.fn().mockResolvedValue(undefined);
    const timeline = applyEvents(emptyTimeline(), asking());
    act(() => root.render(<Timeline items={timeline.items} onReply={onReply} />));

    expect(host.textContent).toContain("Ivor asks");
    expect(host.textContent).toContain("Which database?");
    const input = host.querySelector("section input") as HTMLInputElement;
    const send = host.querySelector("section button[type=submit]") as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    act(() => type(input, "  Postgres "));
    expect(send.disabled).toBe(false);
    await act(async () => {
      host.querySelector("section form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onReply).toHaveBeenCalledExactlyOnceWith("Postgres");
  });

  it("shows the answer and no input once answered", () => {
    const timeline = applyEvents(emptyTimeline(), [...asking(), ev("user_reply", { content: "Postgres" })]);
    act(() => root.render(<Timeline items={timeline.items} onReply={vi.fn()} />));
    expect(host.querySelector("section input")).toBeNull();
    expect(host.textContent).toContain("Your answer: Postgres");
  });

  it("offers no reply box when the task is not waiting", () => {
    const timeline = applyEvents(emptyTimeline(), asking());
    act(() => root.render(<Timeline items={timeline.items} />));
    expect(host.querySelector("section input")).toBeNull();
  });

  it("shows a failed reply and lets the user try again", async () => {
    const onReply = vi.fn().mockRejectedValue(new Error("Task is not waiting"));
    const timeline = applyEvents(emptyTimeline(), asking());
    act(() => root.render(<Timeline items={timeline.items} onReply={onReply} />));
    act(() => type(host.querySelector("section input") as HTMLInputElement, "x"));
    await act(async () => {
      host.querySelector("section form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Task is not waiting");
    expect((host.querySelector("section button[type=submit]") as HTMLButtonElement).disabled).toBe(false);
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

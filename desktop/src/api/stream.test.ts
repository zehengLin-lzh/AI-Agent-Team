import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskEvent } from "../types";
import { TaskStream, type StreamState } from "./stream";

class FakeSocket {
  static instances: FakeSocket[] = [];
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: ((c: { code: number }) => void) | null = null;
  closedByClient = false;

  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closedByClient = true;
    this.onclose?.({ code: 1000 });
  }
  // helpers for the test to play the server
  open() {
    this.onopen?.();
  }
  push(event: TaskEvent) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
}

const ev = (seq: number | null, type: string, data: Record<string, unknown> = {}): TaskEvent => ({ seq, type, data });

function follow(token = "", after = 0, finished = false) {
  const events: TaskEvent[] = [];
  const states: StreamState[] = [];
  const stream = new TaskStream({
    backend: { url: "http://localhost:8000", token },
    taskId: "abc",
    after,
    finished,
    onEvent: (e) => events.push(e),
    onState: (s) => states.push(s),
    retryDelay: 100,
    maxRetryDelay: 400,
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
  });
  stream.start();
  return { stream, events, states };
}

describe("TaskStream", () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("connects to the task's stream over ws, resuming from `after`", () => {
    follow("", 7);
    expect(FakeSocket.instances[0].url).toBe("ws://localhost:8000/tasks/abc/stream?after=7");
  });

  it("sends the token first when one is configured, and nothing otherwise", () => {
    follow("s3cret");
    FakeSocket.instances[0].open();
    expect(FakeSocket.instances[0].sent).toEqual([JSON.stringify({ type: "auth", token: "s3cret" })]);

    follow("");
    FakeSocket.instances[1].open();
    expect(FakeSocket.instances[1].sent).toEqual([]);
  });

  it("reconnects after a drop, asking only for what it has not seen", () => {
    const { events, states } = follow();
    const first = FakeSocket.instances[0];
    first.open();
    first.push(ev(1, "user_message"));
    first.push(ev(2, "agent_start", { agent: "KAI" }));
    first.push(ev(null, "token", { agent: "KAI", content: "x" }));
    first.drop();

    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(100);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[1].url).toMatch(/after=2$/);

    const second = FakeSocket.instances[1];
    second.open();
    second.push(ev(2, "agent_start", { agent: "KAI" })); // a repeat the server should not send
    second.push(ev(3, "agent_done", { agent: "KAI" }));

    expect(events.map((e) => e.seq)).toEqual([1, 2, null, 3]);
    expect(states).toEqual(["connecting", "live", "reconnecting", "reconnecting", "live"]);
  });

  it("backs off while the backend stays down, up to the limit, and resets once connected", () => {
    follow();
    const gaps: number[] = [];
    for (let i = 0; i < 4; i++) {
      FakeSocket.instances.at(-1)!.drop();
      const before = FakeSocket.instances.length;
      let waited = 0;
      while (FakeSocket.instances.length === before) {
        vi.advanceTimersByTime(50);
        waited += 50;
      }
      gaps.push(waited);
    }
    expect(gaps).toEqual([100, 200, 400, 400]);

    FakeSocket.instances.at(-1)!.open();
    FakeSocket.instances.at(-1)!.drop();
    const before = FakeSocket.instances.length;
    vi.advanceTimersByTime(100);
    expect(FakeSocket.instances.length).toBe(before + 1);
  });

  it("stops for good once the task has ended", () => {
    const { states } = follow();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.push(ev(1, "task_status", { status: "running" }));
    ws.push(ev(2, "task_status", { status: "completed" }));
    ws.drop(1000);
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(states.at(-1)).toBe("ended");
  });

  it.each([
    [4401, "unauthorized"],
    [4404, "not_found"],
  ])("does not retry when the server refuses with %i", (code, state) => {
    const { states } = follow();
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].drop(code);
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(states.at(-1)).toBe(state);
  });

  it("following a task that is already over: the server closing is the end, not a drop", () => {
    // Opening a finished task again asks for what came after its last event.
    // The server has nothing more (or a late review note) and closes.
    const { events, states } = follow("", 75, true);
    const socket = FakeSocket.instances[0];
    socket.open();
    socket.push(ev(76, "task_review", { review: "merged" }));
    socket.drop(1000);

    expect(events.map((e) => e.seq)).toEqual([76]);
    expect(states).toEqual(["connecting", "live", "ended"]);
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);       // no reconnect loop
  });

  it("close() stops following and cancels a pending reconnect", () => {
    const { stream } = follow();
    FakeSocket.instances[0].drop();
    stream.close();
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

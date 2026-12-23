import type { Backend, TaskEvent, TaskStatus } from "../types";
import { isActive } from "../types";

export type StreamState = "connecting" | "live" | "reconnecting" | "ended" | "unauthorized" | "not_found";

const WS_UNAUTHORIZED = 4401;
const WS_NOT_FOUND = 4404;

export interface TaskStreamOptions {
  backend: Backend;
  taskId: string;
  /** Resume after this sequence number (0 = from the beginning). */
  after?: number;
  /**
   * The task is already over as far as the caller has seen. The stream then
   * only collects what was recorded since, and its closing is the end, not a
   * dropped connection to retry.
   */
  finished?: boolean;
  onEvent: (event: TaskEvent) => void;
  onState?: (state: StreamState) => void;
  /** First retry delay in ms; doubles up to `maxRetryDelay`. */
  retryDelay?: number;
  maxRetryDelay?: number;
  /** Injected in tests. */
  WebSocketImpl?: typeof WebSocket;
}

/**
 * Follows one task's event stream and keeps following it across dropped
 * connections: every reconnect asks only for events after the last stored
 * one it has seen, so the consumer gets each stored event exactly once.
 */
export class TaskStream {
  private ws: WebSocket | null = null;
  private lastSeq: number;
  private delay: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private finished: boolean;

  constructor(private opts: TaskStreamOptions) {
    this.lastSeq = opts.after ?? 0;
    this.finished = opts.finished ?? false;
    this.delay = opts.retryDelay ?? 500;
  }

  start(): void {
    this.connect("connecting");
  }

  /** Stop following. The task itself is unaffected. */
  close(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
  }

  private connect(state: StreamState): void {
    if (this.stopped) return;
    this.opts.onState?.(state);
    const Impl = this.opts.WebSocketImpl ?? WebSocket;
    const base = this.opts.backend.url.replace(/^http/, "ws");
    const ws = new Impl(`${base}/tasks/${this.opts.taskId}/stream?after=${this.lastSeq}`);
    this.ws = ws;

    ws.onopen = () => {
      // Browsers cannot set headers on a WebSocket, so the token goes first.
      if (this.opts.backend.token) {
        ws.send(JSON.stringify({ type: "auth", token: this.opts.backend.token }));
      }
      this.delay = this.opts.retryDelay ?? 500;
      this.opts.onState?.("live");
    };

    ws.onmessage = (message) => {
      let event: TaskEvent;
      try {
        event = JSON.parse(String(message.data));
      } catch {
        return;
      }
      if (event.seq != null) {
        if (event.seq <= this.lastSeq) return;
        this.lastSeq = event.seq;
      }
      if (event.type === "task_status" && !isActive(event.data.status as TaskStatus)) {
        this.finished = true;
      }
      this.opts.onEvent(event);
    };

    ws.onclose = (close) => {
      if (this.stopped) return;
      if (this.finished) return this.opts.onState?.("ended");
      if (close.code === WS_UNAUTHORIZED) return this.opts.onState?.("unauthorized");
      if (close.code === WS_NOT_FOUND) return this.opts.onState?.("not_found");
      this.opts.onState?.("reconnecting");
      this.timer = setTimeout(() => this.connect("reconnecting"), this.delay);
      this.delay = Math.min(this.delay * 2, this.opts.maxRetryDelay ?? 5000);
    };
  }
}

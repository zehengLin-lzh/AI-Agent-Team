/**
 * Groups a fast stream of small items so the page handles them a few times a
 * second instead of once per item.
 *
 * An agent's answer arrives as thousands of tiny pieces of text. Redrawing the
 * page for each one costs more as the answer grows, and when the window is in
 * the background, where the system gives the page less time, the page fell
 * minutes behind the task (seen in a real run: "running" on screen 1.5 minutes
 * after the task had finished). Anything that is not text is handed on at
 * once, together with the text collected before it, so the order never changes
 * and a status change is never held back.
 */
export const VISIBLE_DELAY_MS = 50;
export const HIDDEN_DELAY_MS = 500;

/** How long text may wait: nobody is watching a hidden page write. */
export const delayNow = () =>
  typeof document !== "undefined" && document.hidden ? HIDDEN_DELAY_MS : VISIBLE_DELAY_MS;

export interface Batch<T> {
  push: (item: T) => void;
  /** Hand on what is waiting, now. */
  flush: () => void;
  /** Drop what is waiting: its destination is gone. */
  cancel: () => void;
}

export function batch<T>(
  deliver: (items: T[]) => void,
  canWait: (item: T) => boolean,
  delay: () => number = delayNow,
): Batch<T> {
  let waiting: T[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const flush = () => {
    stopTimer();
    if (!waiting.length) return;
    const items = waiting;
    waiting = [];
    deliver(items);
  };

  return {
    push(item) {
      waiting.push(item);
      if (!canWait(item)) flush();
      else if (timer === null) timer = setTimeout(flush, delay());
    },
    flush,
    cancel() {
      stopTimer();
      waiting = [];
    },
  };
}

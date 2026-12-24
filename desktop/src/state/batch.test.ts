import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { batch, delayNow, HIDDEN_DELAY_MS, VISIBLE_DELAY_MS } from "./batch";

const isText = (item: string) => item.startsWith("t");

describe("batch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("hands on a burst of text once, in order", () => {
    const seen: string[][] = [];
    const b = batch<string>((items) => seen.push(items), isText, () => 50);
    for (let i = 0; i < 1000; i++) b.push(`t${i}`);
    expect(seen).toEqual([]);

    vi.advanceTimersByTime(50);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(1000);
    expect(seen[0].slice(0, 2)).toEqual(["t0", "t1"]);
  });

  it("does not hold back anything that is not text, and keeps the order", () => {
    const seen: string[][] = [];
    const b = batch<string>((items) => seen.push(items), isText, () => 50);
    b.push("t1");
    b.push("t2");
    b.push("done");
    expect(seen).toEqual([["t1", "t2", "done"]]);

    vi.advanceTimersByTime(500);
    expect(seen).toHaveLength(1); // the timer that was waiting had nothing left to do
  });

  it("starts a new wait for text that comes after a flush", () => {
    const seen: string[][] = [];
    const b = batch<string>((items) => seen.push(items), isText, () => 50);
    b.push("t1");
    vi.advanceTimersByTime(50);
    b.push("t2");
    vi.advanceTimersByTime(49);
    expect(seen).toEqual([["t1"]]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([["t1"], ["t2"]]);
  });

  it("flush hands on what is waiting; cancel drops it", () => {
    const seen: string[][] = [];
    const b = batch<string>((items) => seen.push(items), isText, () => 50);
    b.push("t1");
    b.flush();
    expect(seen).toEqual([["t1"]]);

    b.push("t2");
    b.cancel();
    vi.advanceTimersByTime(500);
    expect(seen).toEqual([["t1"]]);
  });

  it("waits longer while the page is hidden", () => {
    const hidden = vi.spyOn(document, "hidden", "get");
    hidden.mockReturnValue(false);
    expect(delayNow()).toBe(VISIBLE_DELAY_MS);
    hidden.mockReturnValue(true);
    expect(delayNow()).toBe(HIDDEN_DELAY_MS);
    hidden.mockRestore();
  });
});

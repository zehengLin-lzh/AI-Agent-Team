// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../i18n";
import { useStore } from "../state/store";
import { makeTask } from "../testing";
import { JumpPalette } from "./JumpPalette";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("task search", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("says where each task stands in the same words as the task list", async () => {
    useStore.setState({
      tasks: [
        makeTask({ id: "a", title: "Fix rounding", status: "completed", review: "kept", branch: "task/a" }),
        makeTask({ id: "b", title: "Add codes", status: "completed", review: "pending", review_files: 3 }),
        makeTask({ id: "c", title: "Add tests", status: "cancelled" }),
        makeTask({ id: "d", title: "Old codes", status: "completed", review: "merged" }),
      ],
      timelines: {},
    });
    await act(async () => {
      root.render(<JumpPalette open onClose={() => {}} />);
    });
    const text = [...document.querySelectorAll("[role=option]")].map((row) => row.textContent ?? "").join(" | ");
    expect(text).toContain("Fix rounding");
    expect(text).toMatch(/Fix rounding[^|]*Branch kept/);
    expect(text).toMatch(/Add codes[^|]*3 files to review/);
    expect(text).toMatch(/Add tests[^|]*Cancelled/);
    expect(text).toMatch(/Old codes[^|]*Merged/);
    expect(text).not.toMatch(/Fix rounding[^|]*Done/);
  });
});

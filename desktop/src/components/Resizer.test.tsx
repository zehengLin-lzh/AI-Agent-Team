import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Resizer } from "./Resizer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Resizer", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    // jsdom has no pointer capture.
    Element.prototype.setPointerCapture = vi.fn();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const line = () => host.querySelector('[role="separator"]') as HTMLElement;
  const pointer = (type: string, clientX: number) =>
    act(() => {
      const event = new MouseEvent(type, { bubbles: true, clientX });
      Object.defineProperty(event, "pointerId", { value: 1 });
      line().dispatchEvent(event);
    });
  const key = (name: string) =>
    act(() => {
      line().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    });

  it("drags from the saved width when the pane is drawn at that width", () => {
    const onChange = vi.fn();
    act(() => root.render(<Resizer label="Resize" value={460} limits={[320, 760]} grows="left" onChange={onChange} />));
    pointer("pointerdown", 700);
    pointer("pointermove", 660);
    expect(onChange).toHaveBeenLastCalledWith(500);
  });

  it("drags from the width on screen when the window draws the pane narrower than saved", () => {
    // Saved 760, but the window only has room for 420: the line must follow the pointer at once.
    const onChange = vi.fn();
    act(() => root.render(
      <Resizer label="Resize" value={760} limits={[320, 760]} grows="left" onChange={onChange} shown={() => 420} />,
    ));
    pointer("pointerdown", 700);
    pointer("pointermove", 720);
    expect(onChange).toHaveBeenLastCalledWith(400);
  });

  it("ends a drag by saving the width that is drawn, not one nobody saw", () => {
    const onChange = vi.fn();
    act(() => root.render(
      <Resizer label="Resize" value={760} limits={[320, 760]} grows="left" onChange={onChange} shown={() => 420} />,
    ));
    pointer("pointerdown", 700);
    pointer("pointerup", 700);
    expect(onChange).toHaveBeenLastCalledWith(420);
  });

  it("saves nothing when a pointer is released without a drag having begun", () => {
    const onChange = vi.fn();
    act(() => root.render(
      <Resizer label="Resize" value={760} limits={[320, 760]} grows="left" onChange={onChange} shown={() => 420} />,
    ));
    pointer("pointerup", 700);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("steps with the arrow keys from the width on screen", () => {
    const onChange = vi.fn();
    act(() => root.render(
      <Resizer label="Resize" value={420} limits={[200, 420]} grows="right" onChange={onChange} shown={() => 284} />,
    ));
    key("ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith(308);
    key("ArrowLeft");
    expect(onChange).toHaveBeenLastCalledWith(260);
  });

  it("keeps the page's text from being selected while the line is dragged", () => {
    act(() => root.render(<Resizer label="Resize" value={460} limits={[320, 760]} grows="left" onChange={vi.fn()} />));
    const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 700 });
    Object.defineProperty(down, "pointerId", { value: 1 });
    act(() => {
      line().dispatchEvent(down);
    });
    // Cancelling the press is what stops the browser's own selection drag.
    expect(down.defaultPrevented).toBe(true);
    expect(document.documentElement.classList.contains("dragging-divider")).toBe(true);
    // Cancelling it also cancels the focus it would have given, which the arrow keys need.
    expect(document.activeElement).toBe(line());
    pointer("pointerup", 660);
    expect(document.documentElement.classList.contains("dragging-divider")).toBe(false);
  });
});

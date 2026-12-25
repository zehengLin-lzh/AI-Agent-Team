// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { click, flush, mount, withText } from "../testing";
import { diagramSizing, Mermaid, naturalWidth } from "./Mermaid";

const render = vi.fn();
vi.mock("mermaid", () => ({ default: { initialize: () => {}, render: (...args: unknown[]) => render(...args) } }));

const svgOf = (width: number) =>
  `<svg viewBox="0 0 ${width} 300" style="max-width: ${width}px;" xmlns="http://www.w3.org/2000/svg"><g></g></svg>`;

describe("how large a diagram is shown", () => {
  it("reads the width a diagram was drawn at", () => {
    expect(naturalWidth(svgOf(1840))).toBe(1840);
    expect(naturalWidth('<svg viewBox="-8 -8 612.5 240">')).toBe(613);
    expect(naturalWidth("<svg>")).toBe(0);
  });

  it("leaves a diagram that fits as it is, with nothing to choose", () => {
    expect(diagramSizing(600, 720)).toEqual({ choice: false, start: "fit" });
    expect(diagramSizing(720, 720)).toEqual({ choice: false, start: "fit" });
    // Not measured yet: nothing is assumed.
    expect(diagramSizing(1800, 0)).toEqual({ choice: false, start: "fit" });
    expect(diagramSizing(0, 720)).toEqual({ choice: false, start: "fit" });
  });

  it("shrinks a slightly wide diagram to the frame, and keeps a much wider one at its drawn size", () => {
    expect(diagramSizing(900, 720)).toEqual({ choice: true, start: "fit" });
    expect(diagramSizing(1800, 720)).toEqual({ choice: true, start: "actual" });
  });
});

describe("a diagram", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const widths = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const drawing = () => page.host.querySelector<HTMLElement>("[role=img]")!;
  const frame = () => drawing().parentElement!;
  const show = async (width: number) => {
    render.mockResolvedValue({ svg: svgOf(width) });
    page = await mount(<Mermaid source="graph TD; a-->b" title="How a task runs" />);
    await flush();
    await flush();
  };

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    render.mockReset();
    // jsdom lays nothing out: every frame is given 720 px of room.
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 720 });
  });
  afterEach(() => {
    page.unmount();
    if (widths) Object.defineProperty(HTMLElement.prototype, "clientWidth", widths);
  });

  it("shows a small one as drawn, with no size to choose", async () => {
    await show(480);
    expect(drawing().querySelector("svg")).not.toBeNull();
    expect(page.host.querySelector("[role=group]")).toBeNull();
    expect(drawing().style.width).toBe("");
    expect(frame().className).not.toContain("max-h-");
  });

  it("keeps a large one at its drawn size, scrolled inside its frame, and can show it whole", async () => {
    await show(1800);
    const chip = (text: string) => withText(page.host, "button[aria-pressed]", text)!;
    expect(chip("Actual size").getAttribute("aria-pressed")).toBe("true");
    expect(drawing().style.width).toBe("1800px");
    expect(frame().className).toContain("overflow-auto");
    expect(frame().className).toContain("max-h-");
    // Reachable with the keyboard, to scroll it.
    expect(frame().tabIndex).toBe(0);

    await click(chip("Fit width"));
    expect(chip("Fit width").getAttribute("aria-pressed")).toBe("true");
    expect(drawing().style.width).toBe("");
    expect(drawing().className).toContain("[&_svg]:max-w-full");

    await click(chip("Actual size"));
    expect(drawing().style.width).toBe("1800px");
  });

  it("starts a slightly wide one fitted, and still offers its drawn size", async () => {
    await show(900);
    expect(withText(page.host, "button[aria-pressed]", "Fit width")!.getAttribute("aria-pressed")).toBe("true");
    expect(drawing().style.width).toBe("");
  });

  it("shows the source of a diagram that cannot be drawn", async () => {
    render.mockRejectedValue(new Error("Parse error"));
    page = await mount(<Mermaid source="graph TD; a-->" title="Broken" />);
    await flush();
    await act(async () => {});
    expect(page.host.querySelector("pre")?.textContent).toContain("graph TD; a-->");
    expect(page.host.querySelector("[role=img]")).toBeNull();
  });
});

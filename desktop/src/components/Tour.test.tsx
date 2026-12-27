// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { useOnboarding } from "../state/onboarding";
import { mount } from "../testing";
import { Tour } from "./Tour";

describe("the tour of the window", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const title = () => page.host.querySelector("h2")?.textContent;
  const press = (key: string) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key })));

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    // jsdom lays nothing out: everything but the chats button, which a narrow window hides, has a size.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.getAttribute("data-tour") === "chats" ? new DOMRect() : new DOMRect(10, 10, 100, 30);
    });
    useOnboarding.setState({ stage: "tour" });
    page = await mount(
      <>
        <button data-tour="start" />
        <button data-tour="chats" />
        <button data-tour="settings" />
        <Tour />
      </>,
    );
  });
  afterEach(() => {
    page.unmount();
    vi.restoreAllMocks();
  });

  it("has the keyboard from the first stop: a note that is hidden at first cannot take it", () => {
    expect(document.activeElement?.textContent).toBe("Next");
    expect(page.host.querySelector<HTMLElement>("[role=dialog]")!.innerHTML).not.toContain("visibility");
  });

  it("points only at what is in view, and goes both ways with the arrow keys", async () => {
    expect(title()).toBe("Start here");
    expect(page.host.textContent).toContain("1 of 2");
    await press("ArrowRight");
    expect(title()).toBe("Settings");
    await press("ArrowRight");
    expect(title()).toBe("Settings");
    await press("ArrowLeft");
    expect(title()).toBe("Start here");
  });

  it("ends with Escape", async () => {
    await press("Escape");
    expect(useOnboarding.getState().stage).toBe("done");
  });
});

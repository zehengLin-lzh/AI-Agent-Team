// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { ApiError } from "../api/client";
import { useStore } from "../state/store";
import { click, flush, makeProject, mount, typeInto, withText } from "../testing";
import { ImportDialog, repoNameOf } from "./ImportDialog";

describe("importing a project", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const importProject = vi.fn();
  const openProject = vi.fn();
  const onClose = vi.fn();
  const submit = () => page.host.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const field = (label: string) => withText(page.host, "label", label)!.querySelector("input")!;

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    for (const mock of [importProject, openProject, onClose]) mock.mockReset();
    importProject.mockResolvedValue(makeProject({ id: "p9" }));
    useStore.setState({ importProject, openProject });
    page = await mount(<ImportDialog open onClose={onClose} />);
  });
  afterEach(() => page.unmount());

  it("is not there until it is opened", async () => {
    await page.rerender(<ImportDialog open={false} onClose={onClose} />);
    expect(page.host.querySelector("[role=dialog]")).toBeNull();
  });

  it("takes a local folder, has Carma Doc read it by default, and opens the project's rules", async () => {
    expect(submit().disabled).toBe(true);
    await typeInto(field("Folder"), " /work/shop ");
    expect(submit().disabled).toBe(false);

    await click(submit());
    expect(importProject).toHaveBeenCalledWith({ source: "local", path: "/work/shop", analyze: true });
    expect(onClose).toHaveBeenCalled();
    expect(openProject).toHaveBeenCalledWith("p9", "rules");
  });

  it("makes a new, empty project, with nothing to ask about reading it", async () => {
    await click(withText(page.host, "[role=radio]", "New, empty"));
    expect(page.host.querySelector("fieldset")).toBeNull();
    expect(page.host.textContent).toContain("An empty folder is made here");
    await typeInto(field("Folder to make"), "~/code/fridge");
    expect(submit().textContent).toBe("Create");
    await click(submit());
    expect(importProject).toHaveBeenCalledWith({ source: "new", path: "~/code/fridge" });
    expect(openProject).toHaveBeenCalledWith("p9", "rules");
  });

  it("goes back to the chat it was opened from, with the project picked for its plan", async () => {
    await page.rerender(<ImportDialog open={false} onClose={onClose} />);
    useStore.setState({ importFor: "c1", planProjects: {} });
    await page.rerender(<ImportDialog open onClose={onClose} />);
    // Something new is what a chat's plan is most often for.
    await typeInto(field("Folder to make"), "/code/fridge");
    await click(submit());
    expect(useStore.getState().planProjects).toEqual({ c1: "p9" });
    expect(openProject).not.toHaveBeenCalled();
    useStore.setState({ importFor: null });
  });

  it("leaves the reading for later when asked to", async () => {
    await typeInto(field("Folder"), "/work/shop");
    await click(withText(page.host, "label", "Later")!.querySelector("input"));
    await click(submit());
    expect(importProject).toHaveBeenCalledWith({ source: "local", path: "/work/shop", analyze: false });
  });

  it("clones a repository into the folder named", async () => {
    await click(withText(page.host, "[role=radio]", "Git URL"));
    await typeInto(field("Repository URL"), "https://github.com/acme/shop-api.git");
    // A clone needs somewhere to go.
    expect(submit().disabled).toBe(true);
    await typeInto(field("Clone into"), "/code/shop-api");

    await click(submit());
    expect(importProject).toHaveBeenCalledWith({
      source: "git", url: "https://github.com/acme/shop-api.git", dest: "/code/shop-api", analyze: true,
    });
  });

  it("says it is working while the clone runs, and cannot be sent twice", async () => {
    let finish!: (project: ReturnType<typeof makeProject>) => void;
    importProject.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await click(withText(page.host, "[role=radio]", "Git URL"));
    await typeInto(field("Repository URL"), "git@github.com:acme/shop-api.git");
    await typeInto(field("Clone into"), "/code/shop-api");
    await click(submit());

    expect(page.host.querySelector("[role=status]")?.textContent).toContain("Cloning");
    expect(submit().disabled).toBe(true);
    expect(page.host.querySelector("[role=dialog]")?.getAttribute("aria-busy")).toBe("true");
    await click(submit());
    expect(importProject).toHaveBeenCalledTimes(1);

    finish(makeProject({ id: "p9" }));
    await flush();
    expect(openProject).toHaveBeenCalledWith("p9", "rules");
  });

  it("shows why an import failed and stays open to try again", async () => {
    importProject.mockRejectedValue(new ApiError(422, "fatal: repository not found"));
    await typeInto(field("Folder"), "/work/nope");
    await click(submit());

    expect(page.host.querySelector("[role=alert]")?.textContent).toContain("fatal: repository not found");
    expect(onClose).not.toHaveBeenCalled();
    expect(openProject).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(false);
  });

  it("takes back what it said was wrong as soon as the field is changed", async () => {
    importProject.mockRejectedValue(new ApiError(422, "fatal: repository not found"));
    await typeInto(field("Folder"), "/work/nope");
    await click(submit());
    expect(page.host.querySelector("[role=alert]")).not.toBeNull();
    await typeInto(field("Folder"), "/work/shop");
    expect(page.host.querySelector("[role=alert]")).toBeNull();
  });

  it("keeps the keyboard inside while it is open", async () => {
    const tab = (shiftKey = false) =>
      act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true })));
    const dialog = page.host.querySelector<HTMLElement>("[role=dialog]")!;
    const stops = [...dialog.querySelectorAll<HTMLElement>("button, input")].filter((el) => !(el as HTMLButtonElement).disabled);
    const last = stops[stops.length - 1];

    // Forward from the last stop comes round to the first; back from the first goes to the last.
    last.focus();
    await tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(last);
    const first = document.activeElement;
    await tab(true);
    expect(document.activeElement).toBe(last);

    // And a focus that got out is brought back in.
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    await tab();
    expect(document.activeElement).toBe(first);
    outside.remove();
  });

  it("gives the keyboard back to what opened it", async () => {
    page.unmount();
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    page = await mount(<ImportDialog open onClose={onClose} />);
    expect(page.host.contains(document.activeElement)).toBe(true);
    await page.rerender(<ImportDialog open={false} onClose={onClose} />);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("closes on Escape, wherever the focus is, but not in the middle of an import", async () => {
    const escape = () => act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    importProject.mockReturnValue(new Promise(() => {}));
    await typeInto(field("Folder"), "/work/shop");
    await click(submit());
    await escape();
    expect(onClose).not.toHaveBeenCalled();

    page.unmount();
    page = await mount(<ImportDialog open onClose={onClose} />);
    await escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("names the clone's folder after the repository", () => {
    expect(repoNameOf("https://github.com/acme/shop-api.git")).toBe("shop-api");
    expect(repoNameOf("git@github.com:acme/shop-api.git")).toBe("shop-api");
    expect(repoNameOf("https://example.com/team/tool/")).toBe("tool");
  });
});

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import type { ApiClient } from "../api/client";
import { readableText } from "../state/sections";
import { useStore } from "../state/store";
import { TEAM, type AgentChange, type TeamChanges } from "../state/team";
import { TeamSettings } from "./TeamSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("the team page of the settings", () => {
  let host: HTMLDivElement;
  let root: Root;
  let kept: TeamChanges;
  const changeAgent = vi.fn(async (id: string, change: AgentChange) => {
    kept = { ...kept, [id]: change };
    return kept;
  });
  const resetTeam = vi.fn(async () => (kept = {}));

  beforeEach(async () => {
    vi.clearAllMocks();
    kept = {};
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    useStore.setState({ api: { changeAgent, resetTeam } as unknown as ApiClient });
    useStore.getState().setTeam({});
    await act(async () => root.render(<TeamSettings />));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    useStore.getState().setTeam({});
  });

  const row = (id: string) => host.querySelector<HTMLElement>(`[data-agent=${id}]`)!;
  const toggle = (id: string) => row(id).querySelector<HTMLButtonElement>("[role=switch]")!;
  const press = (el: HTMLElement) => act(async () => el.click());
  const button = (inside: HTMLElement, text: string) => [...inside.querySelectorAll("button")].find((b) => b.textContent === text)!;
  const write = (el: HTMLInputElement | HTMLTextAreaElement, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("renames an agent, and texts that mention it follow", async () => {
    await press(row("EXEC_KAI").querySelector("button")!);
    await write(row("EXEC_KAI").querySelector("input")!, "Robin");
    await press(button(row("EXEC_KAI"), "Save"));
    expect(changeAgent).toHaveBeenCalledWith("EXEC_KAI", { name: "Robin", persona: undefined });
    expect(row("EXEC_KAI").textContent).toContain("Robin");
    expect(row("EXEC_KAI").querySelector("form")).toBeNull();
    expect(readableText("Then EXECUTOR writes it, and EXEC_KAI checks.", "en")).toBe("Then Robin writes it, and Robin checks.");
  });

  it("keeps one agent in every step", async () => {
    expect(toggle("REV_QUINN").getAttribute("aria-disabled")).toBe("true");
    await press(toggle("PLAN_NORA"));
    expect(toggle("PLAN_NORA").getAttribute("aria-checked")).toBe("false");
    await press(toggle("PLAN_ATLAS"));
    expect(changeAgent).toHaveBeenCalledTimes(1);
    expect(toggle("PLAN_ATLAS").getAttribute("aria-checked")).toBe("true");
  });

  it("no longer calls the agent that takes over a helper", async () => {
    expect(row("EXEC_DEV").textContent).toContain("Large tasks only");
    await press(toggle("EXEC_KAI"));
    expect(row("EXEC_DEV").textContent).not.toContain("Large tasks only");
    // Off, but it would lead again if turned back on.
    expect(row("EXEC_KAI").textContent).not.toContain("Large tasks only");
    expect(row("EXEC_SAGE").textContent).toContain("Large tasks only");
  });

  it("says why a change was refused and keeps what was typed", async () => {
    changeAgent.mockRejectedValueOnce(new Error("Another agent already has this name."));
    await press(row("EXEC_KAI").querySelector("button")!);
    await write(row("EXEC_KAI").querySelector("input")!, "Dev");
    await press(button(row("EXEC_KAI"), "Save"));
    expect(row("EXEC_KAI").querySelector("[role=alert]")!.textContent).toBe("Another agent already has this name.");
    expect(row("EXEC_KAI").querySelector("input")!.value).toBe("Dev");
  });

  it("resets everything", async () => {
    await press(toggle("EXEC_DEV"));
    await press(button(host, "Reset all"));
    expect(resetTeam).toHaveBeenCalled();
    expect(toggle("EXEC_DEV").getAttribute("aria-checked")).toBe("true");
  });

  it("has texts for every agent in both languages", () => {
    for (const lng of ["en", "zh"])
      for (const { agents } of TEAM)
        for (const { key } of agents)
          for (const part of ["does", "persona"]) expect(i18n.exists(`team.${part}.${key}`, { lng, fallbackLng: [] })).toBe(true);
  });
});

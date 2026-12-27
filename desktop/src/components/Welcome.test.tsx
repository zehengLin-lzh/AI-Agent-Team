// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import i18n from "../i18n";
import { useOnboarding, type WelcomeStep } from "../state/onboarding";
import { useStore } from "../state/store";
import { click, flush, makeProject, mount, typeInto, withText } from "../testing";
import type { SetupStatus } from "../types";
import { Composer } from "./Composer";
import { placeNote } from "./Tour";
import { Welcome } from "./Welcome";

const NOT_READY: SetupStatus = { ready: false, active_provider: "ollama", ollama_running: false, has_any_key: false };
const READY: SetupStatus = { ready: true, active_provider: "openrouter", ollama_running: false, has_any_key: true };

describe("the welcome", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const api = {
    checkKey: vi.fn(), setKey: vi.fn(), switchProvider: vi.fn(), setupStatus: vi.fn(), models: vi.fn(),
    createProject: vi.fn(), repoStatus: vi.fn(),
  };
  const button = (text: string) => withText<HTMLButtonElement>(page.host, "button", text);
  const at = () => useOnboarding.getState().step;
  const open = async (step: WelcomeStep) => {
    useOnboarding.setState({ stage: "welcome", step, starter: "" });
    page = await mount(<Welcome onSettings={() => {}} />);
  };

  beforeEach(async () => {
    localStorage.clear();
    await i18n.changeLanguage("en");
    for (const mock of Object.values(api)) mock.mockReset();
    api.setupStatus.mockResolvedValue(NOT_READY);
    api.models.mockResolvedValue({ provider: "openrouter", active_model: "m", models: [] });
    api.switchProvider.mockResolvedValue({});
    api.setKey.mockResolvedValue([]);
    useStore.setState({
      api: api as unknown as ApiClient, connection: "ok", setup: NOT_READY, model: null, startup: null,
      composeFolder: "", projects: [], startupError: "",
    });
  });
  afterEach(() => {
    page.unmount();
    vi.useRealTimers();
  });

  it("asks for the language first, in both, and keeps the answer", async () => {
    await open("language");
    expect(page.host.textContent).toContain("Welcome to Carma");
    expect(page.host.textContent).toContain("欢迎使用 Carma");
    await click(button("中文"));
    expect(localStorage.getItem("matAgent.language")).toBe("zh");
    expect(page.host.querySelector("h1")!.textContent).toBe("你电脑上的一支 AI 团队");
  });

  it("keeps English for someone who picks it on a Chinese computer", async () => {
    await i18n.changeLanguage("zh");
    await open("language");
    await click(button("English"));
    expect(localStorage.getItem("matAgent.language")).toBe("en");
    expect(page.host.querySelector("h1")!.textContent).toContain("A team of AI helpers");
  });

  it("can be clicked through as a rehearsal, with nothing sent anywhere", async () => {
    vi.useFakeTimers();
    await open("practice");
    await click(button("Start task"));
    await click(button("Clean and modern"));
    await click(button("Build this plan"));
    expect(page.host.textContent).toContain("Kai is making the page");
    await act(async () => void vi.advanceTimersByTime(4000));
    expect(page.host.textContent).toContain("Corner Bakery");
    for (const mock of Object.values(api)) expect(mock).not.toHaveBeenCalled();
    await click(button("Continue"));
    expect(at()).toBe("model");
  });

  it("does not keep a key the service turns down, and says what to do", async () => {
    api.checkKey.mockResolvedValue({ status: "rejected", detail: "HTTP 401" });
    await open("model");
    await typeInto(page.host.querySelector("input[type=password]"), " sk-wrong-123 ");
    await click(button("Check and connect"));
    expect(api.checkKey).toHaveBeenCalledWith("openrouter", "sk-wrong-123");
    expect(page.host.querySelector("[role=alert]")!.textContent).toContain("OpenRouter did not accept this key");
    expect(button("Connect without checking")).toBeUndefined();
    expect(api.setKey).not.toHaveBeenCalled();
  });

  it("keeps and uses a key that works", async () => {
    api.checkKey.mockResolvedValue({ status: "ok", detail: "" });
    await open("model");
    await flush();
    await click(button("Anthropic"));
    await typeInto(page.host.querySelector("input[type=password]"), "sk-good-12345");
    api.setupStatus.mockResolvedValue({ ...READY, active_provider: "anthropic" });
    api.models.mockResolvedValue({ provider: "anthropic", active_model: "m", models: [] });
    await click(button("Check and connect"));
    expect(api.setKey).toHaveBeenCalledWith("anthropic", "sk-good-12345");
    expect(api.switchProvider).toHaveBeenCalledWith("anthropic");
    expect(page.host.textContent).toContain("Connected: Anthropic");
    await click(button("Continue"));
    expect(at()).toBe("folder");
  });

  it("lets a key be kept unchecked when the service cannot be reached", async () => {
    api.checkKey.mockResolvedValue({ status: "unreachable", detail: "" });
    await open("model");
    await typeInto(page.host.querySelector("input[type=password]"), "sk-good-12345");
    await click(button("Check and connect"));
    await click(button("Connect without checking"));
    expect(api.setKey).toHaveBeenCalledTimes(1);
  });

  it("says in its own words that something is not a key", async () => {
    api.checkKey.mockRejectedValue(new ApiError(422, "nope"));
    await open("model");
    await typeInto(page.host.querySelector("input[type=password]"), "hello there");
    await click(button("Check and connect"));
    expect(page.host.querySelector("[role=alert]")!.textContent).toContain("doesn't look like a key");
  });

  it("tells an Ollama that is off from one with no model", async () => {
    await open("model");
    await click(page.host.querySelectorAll("input[type=radio]")[1]);
    await click(button("Check for Ollama"));
    expect(page.host.textContent).toContain("Ollama is not running yet");
    api.setupStatus.mockResolvedValue({ ...NOT_READY, ollama_running: true, ollama_empty: true });
    await click(button("Check for Ollama"));
    expect(page.host.textContent).toContain("has no model yet");
  });

  it("waits for the first download, and goes on by itself", async () => {
    useStore.setState({ connection: "connecting", startup: { step: "preparing", detail: "" } });
    await open("model");
    expect(page.host.textContent).toContain("Carma is getting ready");
    await act(async () => useStore.setState({ connection: "ok", startup: null }));
    expect(page.host.textContent).toContain("Which service?");
  });

  it("shows why the app could not start, with a way to try again", async () => {
    const restart = vi.fn().mockResolvedValue(undefined);
    useStore.setState({ connection: "failed", startupError: "no network", restart });
    await open("folder");
    expect(page.host.textContent).toContain("no network");
    await click(button("Try again"));
    expect(restart).toHaveBeenCalled();
  });

  it("makes the practice folder, or takes the one from last time", async () => {
    api.createProject
      .mockRejectedValueOnce(new ApiError(400, "already exists and is not empty"))
      .mockResolvedValueOnce(makeProject({ root: "/Users/me/carma-practice" }));
    await open("folder");
    await click(button("Continue"));
    expect(api.createProject.mock.calls.map(([asked]) => asked.source)).toEqual(["new", "local"]);
    expect(useStore.getState().composeFolder).toBe("/Users/me/carma-practice");
    expect(at()).toBe("first");
  });

  it("stays on the folder page when no folder could be made", async () => {
    api.createProject.mockRejectedValue(new ApiError(400, "Could not make the folder"));
    await open("folder");
    await click(button("Continue"));
    expect(page.host.querySelector("[role=alert]")!.textContent).toContain("Could not make the folder");
    expect(at()).toBe("folder");
    expect(button("Continue")!.disabled).toBe(false);
  });

  it("does not go on with a folder in use that is gone", async () => {
    useStore.setState({ composeFolder: "/Users/me/deleted" });
    api.repoStatus.mockResolvedValue({ exists: false });
    vi.useFakeTimers();
    await open("folder");
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(api.repoStatus).toHaveBeenCalledWith("/Users/me/deleted");
    expect(page.host.querySelector("[role=alert]")!.textContent).toContain(i18n.t("compose.repo.missing"));
    expect(button("Continue")!.disabled).toBe(true);
    // Another choice is still open to them.
    await click(page.host.querySelectorAll<HTMLInputElement>("input[name=welcome-folder]")[1]);
    expect(page.host.querySelector("[role=alert]")).toBeNull();
    expect(button("Continue")!.disabled).toBe(false);
  });

  it("goes on with a folder in use that is there", async () => {
    useStore.setState({ composeFolder: "/Users/me/shop" });
    api.repoStatus.mockResolvedValue({ exists: true, git_problem: "", can_isolate: false });
    vi.useFakeTimers();
    await open("folder");
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(page.host.querySelector("[role=alert]")).toBeNull();
    await click(button("Continue"));
    expect(at()).toBe("first");
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it("offers to connect an AI at the end when there is none, and hands over the request", async () => {
    await open("first");
    expect(page.host.textContent).toContain("No AI is connected yet");
    await click(button("Open Carma"));
    expect(useOnboarding.getState().stage).toBe("tour");
    expect(useOnboarding.getState().starter).toContain("Corner Bakery");
  });

  it("can be left at any time", async () => {
    await open("model");
    await click(button("Skip the tour"));
    expect(useOnboarding.getState().stage).toBe("done");
    expect(page.host.textContent).toBe("");
  });
});

describe("a request picked in the welcome", () => {
  it("fills the new-task form, but not over what was typed", async () => {
    await i18n.changeLanguage("en");
    useStore.setState({ api: null, composeFolder: "" });
    const page = await mount(<Composer />);
    const box = () => page.host.querySelector("textarea")!;
    await act(async () => useOnboarding.getState().setStarter("Make a page"));
    expect(box().value).toBe("Make a page");
    await typeInto(box(), "My own words");
    await act(async () => useOnboarding.getState().setStarter("Make a page"));
    expect(box().value).toBe("My own words");
    page.unmount();
  });
});

describe("the tour's note", () => {
  const view = { width: 1000, height: 700 };
  const note = { width: 300, height: 150 };
  it("goes on the side asked for, else where it fits, and never outside the window", () => {
    expect(placeNote({ left: 50, top: 100, width: 200, height: 30 }, note, "below", view)).toEqual({ left: 50, top: 142 });
    // At the bottom of the window there is only room above; at the right it is moved in.
    expect(placeNote({ left: 950, top: 670, width: 40, height: 25 }, note, "below", view)).toEqual({ left: 688, top: 508 });
    // Nowhere fits beside something as large as the window.
    const { left, top } = placeNote({ left: 0, top: 0, width: 1000, height: 700 }, note, "right", view);
    expect(left).toBeLessThanOrEqual(688);
    expect(top).toBeGreaterThanOrEqual(12);
  });
});

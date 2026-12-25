// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { ApiClient } from "../api/client";
import { useStore } from "../state/store";
import type { ModelInfo, ProviderInfo } from "../types";
import { ModelPicker } from "./ModelPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROVIDERS: ProviderInfo[] = [
  { name: "auto", label: "Auto", active: true, model: "auto", status: "ok", note: "My Source → openrouter" },
  { name: "mine", label: "My Source", active: false, model: "small", status: "ok", local: true },
  { name: "openrouter", active: false, model: "some/model:free", status: "ok" },
];

describe("model picker", () => {
  let host: HTMLDivElement;
  let root: Root;
  const api = { providers: vi.fn(), switchProvider: vi.fn(), switchModel: vi.fn(), unpickModel: vi.fn() };
  const refreshModel = vi.fn();
  const refreshSetup = vi.fn();

  const show = async (model: ModelInfo) => {
    useStore.setState({ api: api as unknown as ApiClient, model, refreshModel, refreshSetup });
    await act(async () => root.render(<ModelPicker />));
  };
  const selects = () => [...host.querySelectorAll("select")];
  const optionTexts = (select: HTMLSelectElement) => [...select.options].map((o) => o.textContent);
  const open = (select: HTMLSelectElement) =>
    act(async () => {
      select.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    api.providers.mockReset().mockResolvedValue(PROVIDERS);
    api.switchProvider.mockReset().mockResolvedValue({});
    refreshModel.mockReset().mockResolvedValue(undefined);
    refreshSetup.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("shows auto in the reader's language and hides the model choice", async () => {
    await show({ provider: "auto", provider_label: "Auto", active_model: "auto", models: [] });

    expect(selects()).toHaveLength(1);
    expect(selects()[0].selectedOptions[0].textContent).toBe("自动");
    expect(selects()[0].title).toContain("一个答不了就换下一个");
  });

  it("lists sources by the label the backend gives them", async () => {
    await show({ provider: "auto", active_model: "auto", models: [] });
    await open(selects()[0]);

    expect(optionTexts(selects()[0])).toEqual(["自动", "My Source", "openrouter"]);
    expect(selects()[0].title).toContain("My Source → openrouter");
  });

  it("uses the label before the list has loaded, and offers that source's models", async () => {
    api.providers.mockReturnValue(new Promise(() => undefined));
    await show({
      provider: "mine", provider_label: "My Source", active_model: "small",
      models: [{ name: "small" }, { name: "large" }],
    });

    expect(optionTexts(selects()[0])).toEqual(["My Source"]);
    expect(optionTexts(selects()[1])).toEqual(["small", "large"]);
  });

  it("falls back to the name with a backend that sends no label", async () => {
    api.providers.mockReturnValue(new Promise(() => undefined));
    await show({ provider: "ollama", active_model: "qwen", models: [{ name: "qwen" }] });
    expect(optionTexts(selects()[0])).toEqual(["ollama"]);
  });

  it("switches source by name, not by label", async () => {
    await show({ provider: "auto", active_model: "auto", models: [] });
    await open(selects()[0]);
    await act(async () => {
      selects()[0].value = "mine";
      selects()[0].dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(api.switchProvider).toHaveBeenCalledWith("mine");
    expect(refreshModel).toHaveBeenCalled();
  });

  it("checks again whether a task can run once the source has changed", async () => {
    await show({ provider: "auto", active_model: "auto", models: [] });
    await open(selects()[0]);
    expect(refreshSetup).not.toHaveBeenCalled();
    await act(async () => {
      selects()[0].value = "openrouter";
      selects()[0].dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(refreshSetup).toHaveBeenCalledTimes(1);
  });

  const choose = (select: HTMLSelectElement, value: string) =>
    act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

  it("says each agent has its own model until one is picked for all, and can go back", async () => {
    api.switchModel.mockReset().mockResolvedValue({});
    api.unpickModel.mockReset().mockResolvedValue({});
    const model = {
      provider: "openai", active_model: "big", tiers: { fast: "x/small", reasoning: "big" },
      models: [{ name: "big" }, { name: "huge" }],
    };
    await show({ ...model, picked: false });
    expect(selects()[1].value).toBe("");
    expect(optionTexts(selects()[1])).toEqual(["自动搭配（small / big）", "big", "huge"]);
    await choose(selects()[1], "huge");
    expect(api.switchModel).toHaveBeenCalledWith("huge");

    await show({ ...model, active_model: "huge", picked: true });
    expect(selects()[1].value).toBe("huge");
    await choose(selects()[1], "");
    expect(api.unpickModel).toHaveBeenCalledTimes(1);
  });

  it("asks again which sources are ready after a key was added", async () => {
    api.providers.mockResolvedValue([{ name: "openai", active: true, model: "gpt", status: "no_key" }]);
    useStore.setState({ setup: null });
    await show({ provider: "openai", active_model: "gpt", models: [] });
    expect(optionTexts(selects()[0])).toEqual(["openai（未就绪）"]);

    api.providers.mockResolvedValue([{ name: "openai", active: true, model: "gpt", status: "ok" }]);
    await act(async () => useStore.setState({ setup: { ready: true } as never }));
    expect(optionTexts(selects()[0])).toEqual(["openai"]);
  });

  it("says which sources cannot answer before one is picked", async () => {
    api.providers.mockResolvedValue([
      ...PROVIDERS,
      { name: "ollama", active: false, model: "qwen", status: "error" },
      { name: "openai", active: false, model: "gpt", status: "no_key" },
    ]);
    await show({ provider: "auto", active_model: "auto", models: [] });
    await open(selects()[0]);

    expect(optionTexts(selects()[0])).toEqual(["自动", "My Source", "openrouter", "ollama（未就绪）", "openai（未就绪）"]);
    expect([...selects()[0].options].map((o) => o.value)).toEqual(["auto", "mine", "openrouter", "ollama", "openai"]);
  });
});

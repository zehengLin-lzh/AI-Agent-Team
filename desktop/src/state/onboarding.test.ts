// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import zh from "../i18n/zh.json";
import { loadProgress, useOnboarding } from "./onboarding";

const KEY = "matAgent.onboarding";

describe("who is shown the welcome", () => {
  beforeEach(() => localStorage.clear());

  it("someone opening the app for the first time, from the language page", () => {
    expect(loadProgress()).toEqual({ stage: "welcome", step: "language" });
  });

  it("not someone who used the app before there was one", () => {
    localStorage.setItem("matAgent.recentFolders", '["/work/shop"]');
    expect(loadProgress().stage).toBe("done");
  });

  it("still the first-time user whose language and layout have been saved on the way", () => {
    loadProgress();
    localStorage.setItem("matAgent.language", "zh");
    expect(loadProgress().stage).toBe("welcome");
  });

  it("goes on from the page the app was quit on, and not after it is over", () => {
    useOnboarding.getState().go("folder");
    expect(loadProgress()).toEqual({ stage: "welcome", step: "folder" });
    useOnboarding.getState().startTour();
    expect(loadProgress().stage).toBe("tour");
    useOnboarding.getState().finish();
    expect(loadProgress().stage).toBe("done");
  });

  it("anyone who asks for it again", () => {
    useOnboarding.getState().finish();
    useOnboarding.getState().replay();
    expect(loadProgress()).toEqual({ stage: "welcome", step: "meet" });
  });

  it("survives a saved value it cannot read", () => {
    for (const bad of ["{", "3", '{"stage":"x"}']) {
      localStorage.clear();
      localStorage.setItem(KEY, bad);
      expect(loadProgress()).toEqual({ stage: "welcome", step: "language" });
    }
  });
});

describe("the two languages", () => {
  const texts = (node: object, at = ""): string[] =>
    Object.entries(node).flatMap(([key, value]) =>
      typeof value === "string" ? [`${at}${key}: ${(value.match(/{{\w+}}/g) ?? []).sort().join()}`] : texts(value, `${at}${key}.`));

  it("say the same things in the welcome and the tour", () => {
    expect(texts(zh.welcome)).toEqual(texts(en.welcome));
    expect(texts(zh.tour)).toEqual(texts(en.tour));
  });
});

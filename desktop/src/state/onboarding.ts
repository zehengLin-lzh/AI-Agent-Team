import { create } from "zustand";

/**
 * What someone who opens the app for the first time is taken through: the
 * welcome (a few pages over the window), then the tour (each part of the
 * window pointed at in turn). Kept, so that quitting half-way goes on from
 * the same page, and never shown again by itself once it is over.
 */
export const WELCOME_STEPS = ["language", "meet", "practice", "model", "folder", "first"] as const;
export type WelcomeStep = (typeof WELCOME_STEPS)[number];
export type Stage = "welcome" | "tour" | "done";

const KEY = "matAgent.onboarding";

export interface Progress {
  stage: Stage;
  step: WelcomeStep;
}

/**
 * Where this person is. Nothing saved means the first start, unless the app
 * has been used before this existed: it has then left something else behind.
 */
export function loadProgress(): Progress {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Progress> | null;
    if (saved?.stage === "welcome" || saved?.stage === "tour" || saved?.stage === "done") {
      const step = WELCOME_STEPS.find((name) => name === saved.step) ?? "language";
      return { stage: saved.stage, step };
    }
  } catch {
    /* unreadable: treated as not saved */
  }
  const usedBefore = Object.keys(localStorage).some((key) => key.startsWith("matAgent.") && key !== KEY);
  const progress: Progress = { stage: usedBefore ? "done" : "welcome", step: "language" };
  save(progress);
  return progress;
}

function save(progress: Progress): void {
  localStorage.setItem(KEY, JSON.stringify(progress));
}

interface Onboarding extends Progress {
  /** A request picked in the welcome, waiting for the new-task form to take it over. */
  starter: string;
  go: (step: WelcomeStep) => void;
  /** The welcome is over: point at the parts of the window. */
  startTour: () => void;
  finish: () => void;
  /** Show it again, asked for from the window. The language has been chosen by then. */
  replay: () => void;
  setStarter: (text: string) => void;
}

export const useOnboarding = create<Onboarding>((set) => {
  const move = (progress: Progress) => {
    save(progress);
    set(progress);
  };
  return {
    ...loadProgress(),
    starter: "",
    go: (step) => move({ stage: "welcome", step }),
    startTour: () => move({ stage: "tour", step: "language" }),
    finish: () => move({ stage: "done", step: "language" }),
    replay: () => move({ stage: "welcome", step: "meet" }),
    setStarter: (starter) => set({ starter }),
  };
});

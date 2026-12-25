// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import type { ApiClient } from "../api/client";
import { useStore } from "../state/store";
import { click, makeProject, mount, withText } from "../testing";
import type { AnalysisState, Project, ProjectDocs } from "../types";
import { DocsPage } from "./DocsPage";

// jsdom cannot measure text, which mermaid needs to lay a diagram out: the wrapper is stood in for.
vi.mock("./Mermaid", () => ({
  Mermaid: ({ source, title }: { source: string; title: string }) => <pre data-mermaid={title}>{source}</pre>,
}));

const analysis = (patch: Partial<AnalysisState> = {}): AnalysisState => ({
  status: "none", step: 0, total: 0, message: "", commit: null, finished_at: null, error: null, ...patch,
});
const done = analysis({ status: "done", commit: "30a7abacafe", finished_at: "2026-01-02T00:00:00" });
const empty: ProjectDocs = { analysis: analysis(), version: 0, generated_at: null, sections: [], diagrams: [], warnings: [], sources: [] };
const written: ProjectDocs = {
  analysis: done, version: 3, generated_at: "2026-01-02T00:00:00",
  sections: [
    { key: "setup", group: "onboarding", title: "Setup", markdown: "Run `uv sync` first." },
    { key: "modules", group: "architecture", title: "Modules", markdown: "## Modules\n\nThe server talks to the task manager." },
  ],
  diagrams: [{ key: "overview", title: "Overview", mermaid: "graph TD; UI-->API" }],
  warnings: ["src/gateway/webhook.py is mentioned but does not exist"],
  sources: ["server/app.py", "tasks/manager.py", "agents/runner.py", "desktop/src/state/store.ts", "llm/router.py"],
};

describe("a project's docs", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const analyze = vi.fn(async () => {});
  const projectDocs = vi.fn();
  const show = async (project: Project) => {
    page = await mount(<DocsPage project={project} />);
  };

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    analyze.mockClear();
    projectDocs.mockReset();
    projectDocs.mockResolvedValue(empty);
    useStore.setState({ api: { projectDocs } as unknown as ApiClient, analyze });
  });
  afterEach(() => page.unmount());

  it("offers to have the project read when nothing was written yet", async () => {
    await show(makeProject({ id: "p1" }));
    expect(projectDocs).toHaveBeenCalledWith("p1");
    expect(page.host.textContent).toContain("no docs or suggested rules yet");
    await click(withText(page.host, "button", "Have Carma Doc read this project"));
    expect(analyze).toHaveBeenCalledWith("p1");
  });

  it("shows how far the reading has got, and that nothing has to wait for it", async () => {
    await show(makeProject({
      counts: { rules_active: 6, rules_proposed: 0, artifacts: 0, discussions: 0 },
      analysis: analysis({ status: "running", step: 4, total: 10, message: "Writing Architecture" }),
    }));
    const steps = [...page.host.querySelectorAll("ol li")];
    expect(steps.map((li) => li.getAttribute("data-state"))).toEqual(["done", "done", "now", "todo"]);
    expect(steps[1].textContent).toContain("6 rules are in force");
    expect(steps[2].textContent).toContain("section 4 of 10");
    expect(steps[2].textContent).toContain("Writing Architecture");
    const bar = page.host.querySelector("[role=progressbar]")!;
    expect(bar.getAttribute("aria-valuenow")).toBe("4");
    expect(bar.getAttribute("aria-valuemax")).toBe("10");
    expect(page.host.textContent).toContain("No need to wait");
    // Nothing to start while it runs.
    expect(withText(page.host, "button", "Have Carma Doc read this project")).toBeUndefined();
  });

  it("counts in that step only the rules read from configuration files", async () => {
    await show(makeProject({
      counts: { rules_active: 6, rules_proposed: 0, artifacts: 0, discussions: 0, rules_extracted: 4 },
      analysis: analysis({ status: "running", step: 4, total: 10, message: "Writing Architecture" }),
    }));
    expect(page.host.querySelectorAll("ol li")[1].textContent).toContain("4 rules are in force");
  });

  it("says it is waiting its turn while queued", async () => {
    await show(makeProject({ analysis: analysis({ status: "queued" }) }));
    expect(page.host.querySelector("ol li[data-state=now]")!.textContent).toContain("Waiting to write");
  });

  it("says why the reading stopped and tries again", async () => {
    await show(makeProject({ analysis: analysis({ status: "failed", error: "no model is ready" }) }));
    const alert = page.host.querySelector("[role=alert]")!;
    expect(alert.textContent).toContain("could not be finished");
    expect(alert.textContent).toContain("no model is ready");
    await click(withText(alert, "button", "Try again"));
    expect(analyze).toHaveBeenCalled();
  });

  it("says so when the backend stopped in the middle", async () => {
    await show(makeProject({ analysis: analysis({ status: "interrupted" }) }));
    expect(page.host.querySelector("[role=alert]")!.textContent).toContain("backend stopped");
  });

  it("shows the docs by group, the architecture's diagrams first", async () => {
    projectDocs.mockResolvedValue(written);
    await show(makeProject({ analysis: done }));
    const tabs = () => [...page.host.querySelectorAll<HTMLElement>("[role=tab]")];
    // Only the groups that have something in them.
    expect(tabs().map((tab) => tab.textContent)).toEqual(["Onboarding", "Architecture"]);
    expect(page.host.querySelector("code")?.textContent).toBe("uv sync");
    expect(page.host.textContent).toContain("v3");
    expect(page.host.textContent).toContain("30a7aba");

    await click(tabs()[1]);
    expect(page.host.querySelector("[data-mermaid=Overview]")?.textContent).toBe("graph TD; UI-->API");
    const chips = [...page.host.querySelectorAll<HTMLElement>("[role=tabpanel] button[aria-pressed]")];
    expect(chips.map((chip) => chip.textContent)).toEqual(["Overview", "Modules"]);

    await click(chips[1]);
    expect(page.host.querySelector("[data-mermaid]")).toBeNull();
    expect(page.host.querySelector("article h2")?.textContent).toBe("Modules");
  });

  it("carries the check warnings and the files the docs were written from", async () => {
    projectDocs.mockResolvedValue(written);
    await show(makeProject({ analysis: done }));
    expect(page.host.querySelector("details summary")?.textContent).toBe("1 check warning");
    expect(page.host.querySelector("details")?.textContent).toContain("webhook.py");
    expect(page.host.textContent).toContain("Written from 5 files:");
    expect(page.host.textContent).toContain("server/app.py · tasks/manager.py · agents/runner.py · desktop/src/state/store.ts and more");
  });

  it("marks docs that the code has moved on from, and regenerates only after a second yes", async () => {
    projectDocs.mockResolvedValue(written);
    await show(makeProject({ analysis: done, stale: true }));
    expect(page.host.textContent).toContain("may be stale");

    await click(withText(page.host, "button", "Regenerate…"));
    expect(analyze).not.toHaveBeenCalled();
    await click(withText(page.host, "button", "Not now"));
    expect(analyze).not.toHaveBeenCalled();

    await click(withText(page.host, "button", "Regenerate…"));
    await click([...page.host.querySelectorAll("button")].find((b) => b.textContent === "Regenerate"));
    expect(analyze).toHaveBeenCalledWith("p1");
  });

  it("does not call fresh docs stale", async () => {
    projectDocs.mockResolvedValue(written);
    await show(makeProject({ analysis: done }));
    expect(page.host.textContent).not.toContain("may be stale");
  });

  it("reads the docs again when the reading ends", async () => {
    await show(makeProject({ analysis: analysis({ status: "running", step: 1, total: 10 }) }));
    expect(projectDocs).toHaveBeenCalledTimes(1);
    projectDocs.mockResolvedValue(written);
    await page.rerender(<DocsPage project={makeProject({ analysis: done })} />);
    expect(projectDocs).toHaveBeenCalledTimes(2);
    expect(page.host.querySelector("[role=progressbar]")).toBeNull();
    expect(page.host.querySelector("[role=tablist]")).not.toBeNull();
  });
});

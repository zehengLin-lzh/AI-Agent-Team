// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { ApiError, type ApiClient } from "../api/client";
import { useStore } from "../state/store";
import { click, flush, makeProject, makeRule, mount, typeInto, withText } from "../testing";
import type { Rule } from "../types";
import { RulesPage } from "./RulesPage";

describe("a project's rules", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  let stored: Rule[];
  const refreshProject = vi.fn();
  const api = {
    rules: vi.fn(async () => stored),
    patchRule: vi.fn(async (_project: string, id: string, patch: Partial<Rule>) => {
      stored = stored.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule));
      return stored.find((rule) => rule.id === id)!;
    }),
    addRule: vi.fn(async (_project: string, rule: { text: string; paths?: string[] }) =>
      makeRule({ id: "new", origin: "user", evidence: [], text: rule.text, paths: rule.paths ?? [] })),
    deleteRule: vi.fn(async () => null),
    acceptAllRules: vi.fn(async (_project: string, _discussion?: string) => {
      stored = stored.map((rule) => (rule.status === "proposed" ? { ...rule, status: "active" as const } : rule));
      return stored;
    }),
    exportRules: vi.fn(async () => ({ path: "/work/shop/.claude/rules/agent-team.md", rules: 2 })),
  };
  const project = makeProject({ id: "p1", name: "shop" });
  const group = (origin: string) => page.host.querySelector<HTMLElement>(`[data-origin=${origin}]`);
  const row = (id: string) => page.host.querySelector<HTMLElement>(`[data-rule=${id}]`);
  const show = async () => {
    page = await mount(<RulesPage project={project} />);
  };

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    for (const mock of [refreshProject, ...Object.values(api)]) mock.mockClear();
    stored = [
      makeRule({ id: "x1", origin: "extracted", text: "Run tests with `uv run pytest`", used_by: 6 }),
      makeRule({ id: "x2", origin: "extracted", text: "Never edit lock files", status: "off" }),
      makeRule({
        id: "c1", origin: "carma", status: "proposed", text: "Keep interface text in both language files",
        paths: ["desktop/src/components/**"], stages: ["executor", "reviewer"], detail: "Every string goes through t().",
        evidence: ["desktop/src/i18n/en.json", "desktop/src/i18n/zh.json"], check: "2 paths exist, 41 files match",
      }),
      makeRule({ id: "c2", origin: "carma", status: "proposed", text: "Colours come from styles.css" }),
      makeRule({ id: "c3", origin: "carma", status: "ignored", text: "Dismissed earlier" }),
      makeRule({ id: "u1", origin: "user", text: "Commit messages in English", evidence: [] }),
    ];
    useStore.setState({ api: api as unknown as ApiClient, refreshProject, reconnects: 0 });
  });
  afterEach(() => page.unmount());

  it("groups the rules by where they came from, and leaves out the ones that were dismissed", async () => {
    await show();
    expect(api.rules).toHaveBeenCalledWith("p1");
    expect([...page.host.querySelectorAll("[data-origin]")].map((el) => el.getAttribute("data-origin")))
      .toEqual(["repo", "extracted", "carma", "user"]);
    // The repository has no rule files yet: the group says so instead of being empty.
    expect(group("repo")!.textContent).toContain("no CLAUDE.md");
    expect(group("extracted")!.querySelectorAll("li")).toHaveLength(2);
    expect(row("x1")!.textContent).toContain("used by 6 tasks");
    expect(row("x1")!.querySelector("code")?.textContent).toBe("uv run pytest");
    expect(page.host.textContent).not.toContain("Dismissed earlier");
  });

  it("says a rule read from configuration in the interface's language, and leaves the others as written", async () => {
    stored = [
      makeRule({ id: "x1", origin: "extracted", text: "Run the Go tests with `go test ./...`" }),
      makeRule({ id: "u1", origin: "user", text: "Run the Go tests with `go test ./...`", evidence: [] }),
    ];
    await i18n.changeLanguage("zh");
    await show();
    expect(row("x1")!.textContent).toContain("用 go test ./... 运行 Go 测试");
    expect(row("u1")!.textContent).toContain("Run the Go tests with go test ./...");
  });

  it("filters to the rules in force, or to the ones waiting", async () => {
    await show();
    const chip = (text: string) => withText(page.host, "button[aria-pressed]", text)!;
    expect(chip("All").textContent).toBe("All 5");
    expect(chip("In force").textContent).toBe("In force 2");
    expect(chip("To accept").textContent).toBe("To accept 2");

    await click(chip("To accept"));
    expect([...page.host.querySelectorAll("[data-rule]")].map((el) => el.getAttribute("data-rule"))).toEqual(["c1", "c2"]);
    expect(group("repo")).toBeNull();

    await click(chip("In force"));
    expect([...page.host.querySelectorAll("[data-rule]")].map((el) => el.getAttribute("data-rule"))).toEqual(["x1", "u1"]);
  });

  it("switches a rule off and on", async () => {
    await show();
    const toggle = (id: string) => row(id)!.querySelector<HTMLButtonElement>("[role=switch]")!;
    expect(toggle("x1").getAttribute("aria-checked")).toBe("true");

    await click(toggle("x1"));
    expect(api.patchRule).toHaveBeenCalledWith("p1", "x1", { status: "off" });
    expect(toggle("x1").getAttribute("aria-checked")).toBe("false");
    expect(refreshProject).toHaveBeenCalledWith("p1");

    await click(toggle("x2"));
    expect(api.patchRule).toHaveBeenLastCalledWith("p1", "x2", { status: "active" });
  });

  it("shows what a suggestion rests on, and accepts it", async () => {
    await show();
    expect(row("c1")!.textContent).not.toContain("41 files match");
    await click(row("c1")!.querySelector("button[aria-expanded]"));
    expect(row("c1")!.textContent).toContain("41 files match");
    expect(row("c1")!.textContent).toContain("build · review");
    expect(row("c1")!.textContent).toContain("desktop/src/i18n/en.json · desktop/src/i18n/zh.json");

    await click(withText(row("c1")!, "button", "Accept"));
    expect(api.patchRule).toHaveBeenCalledWith("p1", "c1", { status: "active" });
    // Accepted, it is a rule like the others: a switch, no more buttons.
    expect(row("c1")!.querySelector("[role=switch]")).not.toBeNull();
    expect(withText(row("c1")!, "button", "Ignore")).toBeUndefined();
  });

  it("accepts a suggestion after changing it", async () => {
    await show();
    await click(withText(row("c2")!, "button", "Edit, then accept"));
    const [text, paths] = row("c2")!.querySelectorAll("form input");
    await typeInto(text, "Colours come from the tokens in styles.css");
    await typeInto(paths, "desktop/src/**, desktop/index.html");
    await click(row("c2")!.querySelector("form button[type=submit]"));
    expect(api.patchRule).toHaveBeenCalledWith("p1", "c2", {
      text: "Colours come from the tokens in styles.css", paths: ["desktop/src/**", "desktop/index.html"], status: "active",
    });
  });

  it("ignores a suggestion, which takes it off the page", async () => {
    await show();
    await click(withText(row("c2")!, "button", "Ignore"));
    expect(api.patchRule).toHaveBeenCalledWith("p1", "c2", { status: "ignored" });
    expect(row("c2")).toBeNull();
  });

  it("accepts all suggestions at once", async () => {
    await show();
    await click(withText(group("carma")!, "button", "Accept all"));
    expect(api.acceptAllRules).toHaveBeenCalledWith("p1");
    expect(page.host.querySelectorAll("[role=switch]")).toHaveLength(5);
    expect(withText(page.host, "button[aria-pressed]", "To accept")!.textContent).toBe("To accept 0");
  });

  it("accepts all of one group without reaching into another", async () => {
    stored.push(
      makeRule({ id: "d1", origin: "discussion", status: "proposed", text: "Ask before adding a dependency", discussion_id: "talk" }),
      makeRule({ id: "d2", origin: "discussion", status: "proposed", text: "Search by pinyin initials", discussion_id: "talk" }),
    );
    await show();
    // The discussion has suggestions open too, so the docs' ones are accepted one by one.
    await click(withText(group("carma")!, "button", "Accept all"));
    expect(api.acceptAllRules).not.toHaveBeenCalled();
    expect(api.patchRule.mock.calls.map((call) => call[1])).toEqual(["c1", "c2"]);
    expect(withText(row("d1")!, "button", "Accept")).toBeDefined();

    // What is left is all one discussion's, and the backend can take those in one call.
    await click(withText(group("discussion")!, "button", "Accept all"));
    expect(api.acceptAllRules).toHaveBeenCalledWith("p1");
  });

  it("accepts one discussion's suggestions by its id while others are open", async () => {
    stored.push(
      makeRule({ id: "d1", origin: "discussion", status: "proposed", text: "Ask before adding a dependency", discussion_id: "talk" }),
      makeRule({ id: "d2", origin: "discussion", status: "proposed", text: "Search by pinyin initials", discussion_id: "talk" }),
    );
    api.acceptAllRules.mockImplementationOnce(async (_project: string, discussion?: string) => {
      stored = stored.map((rule) => (rule.discussion_id === discussion ? { ...rule, status: "active" as const } : rule));
      return stored;
    });
    await show();
    await click(withText(group("discussion")!, "button", "Accept all"));
    expect(api.acceptAllRules).toHaveBeenCalledWith("p1", "talk");
    expect(withText(row("c1")!, "button", "Accept")).toBeDefined();
    expect(row("d1")!.querySelector("[role=switch]")).not.toBeNull();
  });

  it("adds a rule written by hand, and deletes it again", async () => {
    await show();
    await click(withText(page.host, "button", "Add rule"));
    const form = page.host.querySelector("form")!;
    await typeInto(form.querySelectorAll("input")[0], "Ask before adding a dependency");
    await click(form.querySelector("button[type=submit]"));
    expect(api.addRule).toHaveBeenCalledWith("p1", { text: "Ask before adding a dependency", paths: [] });
    expect(row("new")!.textContent).toContain("Ask before adding a dependency");
    expect(page.host.querySelector("form")).toBeNull();

    // Deleting is asked about once, in the row's place; the way out leaves the rule alone.
    await click(row("new")!.querySelector("button[aria-label='Delete this rule']"));
    expect(api.deleteRule).not.toHaveBeenCalled();
    expect(row("new")!.textContent).toContain("Delete the rule “Ask before adding a dependency”?");
    await click(withText(row("new")!, "button", "Keep"));
    expect(row("new")!.hasAttribute("data-confirm")).toBe(false);

    await click(row("new")!.querySelector("button[aria-label='Delete this rule']"));
    await click(withText(row("new")!, "button", "Delete"));
    expect(api.deleteRule).toHaveBeenCalledWith("p1", "new");
    expect(row("new")).toBeNull();
    // Rules read from the project cannot be deleted, only switched off.
    expect(row("x1")!.querySelector("button[aria-label='Delete this rule']")).toBeNull();
  });

  it("exports the rules and says where they were written", async () => {
    await show();
    await click(withText(page.host, "button", "Export to repository"));
    expect(api.exportRules).toHaveBeenCalledWith("p1");
    const note = page.host.querySelector("[role=status]")!;
    expect(note.textContent).toContain("Wrote 2 rules to");
    expect(note.textContent).toContain("/work/shop/.claude/rules/agent-team.md");
    // The exported file is one of the repository's rule files now.
    expect(api.rules).toHaveBeenCalledTimes(2);
  });

  it("says why a new rule was refused once, in the form, and keeps what was typed", async () => {
    await show();
    api.addRule.mockRejectedValueOnce(new ApiError(422, "That rule is too long"));
    await click(withText(page.host, "button", "Add rule"));
    const form = page.host.querySelector("form")!;
    await typeInto(form.querySelectorAll("input")[0], "A very long rule");
    await click(withText(form, "button", "Add rule"));
    const alerts = [...page.host.querySelectorAll("[role=alert]")];
    expect(alerts.map((a) => a.textContent)).toEqual(["That rule is too long"]);
    expect(form.contains(alerts[0])).toBe(true);
    expect(form.querySelectorAll("input")[0].value).toBe("A very long rule");
  });

  it("says why a suggestion could not be accepted, once: on the page, or in its form", async () => {
    await show();
    api.patchRule.mockRejectedValueOnce(new ApiError(409, "Changed elsewhere"));
    await click(withText(row("c1")!, "button", "Accept"));
    expect([...page.host.querySelectorAll("[role=alert]")].map((a) => a.textContent)).toEqual(["Changed elsewhere"]);

    api.patchRule.mockRejectedValueOnce(new ApiError(422, "That rule is too long"));
    await click(withText(row("c1")!, "button", "Edit, then accept"));
    const form = row("c1")!.querySelector("form")!;
    await click(withText(form, "button", "Accept"));
    expect(form.querySelectorAll("[role=alert]")).toHaveLength(1);
    expect(form.querySelector("[role=alert]")!.textContent).toBe("That rule is too long");
    expect(page.host.querySelectorAll("[role=alert]")).toHaveLength(1);
  });

  it("says why a change was refused and leaves the rule as it was", async () => {
    await show();
    api.patchRule.mockRejectedValueOnce(new ApiError(422, "repository rules are read-only"));
    await click(row("x1")!.querySelector("[role=switch]"));
    expect(page.host.querySelector("[role=alert]")?.textContent).toContain("repository rules are read-only");
    expect(row("x1")!.querySelector("[role=switch]")!.getAttribute("aria-checked")).toBe("true");
  });

  const chip = (text: string) => withText(page.host, "button[aria-pressed]", text);
  const ids = () => [...page.host.querySelectorAll("[data-rule]")].map((el) => el.getAttribute("data-rule"));

  it("does not count the file it exported, whose rules are already listed", async () => {
    stored.push(makeRule({ id: "f1", origin: "repo", text: "agent-team.md", editable: false, exported: true }));
    stored.push(makeRule({ id: "f2", origin: "repo", text: "CLAUDE.md", editable: false }));
    await show();
    // Seven rows are shown; six are rules. The left list counts the same six.
    expect(ids()).toHaveLength(7);
    expect(chip("All")!.textContent).toBe("All 6");
    expect(chip("In force")!.textContent).toBe("In force 3");
    // The heading counts the rows under it, the exported copy included.
    expect(group("repo")!.querySelector("header")!.textContent).toContain("· 2");
  });

  it("lists what was dismissed under its own filter, and brings a suggestion back", async () => {
    await show();
    expect(chip("Ignored")!.textContent).toBe("Ignored 1");
    await click(chip("Ignored"));
    expect(ids()).toEqual(["c3"]);
    expect(group("carma")!.querySelector("header")!.textContent).toContain("dismissed");
    expect(group("carma")!.querySelector("header")!.textContent).not.toContain("once accepted");

    await click(withText(row("c3")!, "button", "Restore"));
    expect(api.patchRule).toHaveBeenCalledWith("p1", "c3", { status: "proposed" });
    // Nothing is dismissed any more: the filter says so in one line.
    expect(ids()).toEqual([]);
    expect(page.host.querySelector("[data-empty]")?.textContent).toBe("Nothing has been dismissed.");
    await click(chip("To accept"));
    expect(ids()).toEqual(["c1", "c2", "c3"]);
  });

  it("has no filter for dismissed suggestions while there are none", async () => {
    stored = stored.filter((rule) => rule.status !== "ignored");
    await show();
    expect(chip("Ignored")).toBeUndefined();
  });

  it("says in one line that a filter holds nothing", async () => {
    stored = stored.filter((rule) => rule.status !== "proposed");
    await show();
    expect(page.host.querySelector("[data-empty]")).toBeNull();
    await click(chip("To accept"));
    expect(page.host.querySelector("[data-empty]")?.textContent).toBe("No suggestions are waiting for an answer.");
    expect(page.host.querySelectorAll("[data-origin]")).toHaveLength(0);
  });

  it("says suggestions go to agents once accepted only while some still wait", async () => {
    await show();
    const heading = () => group("carma")!.querySelector("header")!.textContent;
    expect(heading()).toContain("once accepted");
    await click(withText(group("carma")!, "button", "Accept all"));
    expect(heading()).not.toContain("once accepted");
    expect(heading()).toContain("the accepted ones are in force");
  });

  it("changes a rule the user wrote, and no other kind", async () => {
    await show();
    expect(row("x1")!.querySelector("button[aria-label='Change this rule']")).toBeNull();
    await click(row("u1")!.querySelector("button[aria-label='Change this rule']"));
    const form = row("u1")!.querySelector("form")!;
    expect(form.querySelectorAll("input")[0].value).toBe("Commit messages in English");
    await typeInto(form.querySelectorAll("input")[0], "Commit messages in English, imperative mood");
    await typeInto(form.querySelectorAll("input")[1], "src/**, docs/**");
    await click(withText(form, "button[type=submit]", "Save"));
    expect(api.patchRule).toHaveBeenCalledWith("p1", "u1", { text: "Commit messages in English, imperative mood", paths: ["src/**", "docs/**"] });
    expect(row("u1")!.querySelector("form")).toBeNull();
    expect(row("u1")!.textContent).toContain("imperative mood");
  });

  it("wraps a rule that is one long unbroken string inside its row", async () => {
    stored.push(makeRule({ id: "long", origin: "user", evidence: [], text: "x".repeat(400) }));
    await show();
    expect(row("long")!.querySelector("span")!.className).toContain("[overflow-wrap:anywhere]");
  });

  describe("while Carma Doc reads the project", () => {
    const reading = (status: "queued" | "running") =>
      makeProject({ id: "p1", name: "shop", analysis: { status, step: 3, total: 10, message: "Writing Architecture", commit: null, finished_at: null, error: null } });

    it("says so on the page, with the step it is at and the way to the docs", async () => {
      const openProject = vi.fn();
      useStore.setState({ openProject });
      page = await mount(<RulesPage project={reading("running")} />);
      const note = page.host.querySelector("[data-analysis]")!;
      expect(note.textContent).toContain("section 3 of 10");
      expect(note.textContent).toContain("Writing Architecture");
      await click(withText(note, "button", "See progress in Docs"));
      expect(openProject).toHaveBeenCalledWith("p1", "docs");

      await page.rerender(<RulesPage project={reading("queued")} />);
      expect(page.host.querySelector("[data-analysis]")!.textContent).toContain("Waiting to write");
    });

    it("shows the suggestions when the reading ends, without the list going away first", async () => {
      stored = stored.filter((rule) => rule.origin !== "carma");
      page = await mount(<RulesPage project={reading("running")} />);
      expect(group("carma")).toBeNull();
      expect(api.rules).toHaveBeenCalledTimes(1);

      stored = [...stored, makeRule({ id: "c9", origin: "carma", status: "proposed", text: "Colours come from styles.css" })];
      await act(async () => {
        const next = page.rerender(<RulesPage project={project} />);
        // The rules already read stay on the page while the new ones are fetched.
        expect(row("x1")).not.toBeNull();
        await next;
      });
      await flush();
      expect(api.rules).toHaveBeenCalledTimes(2);
      expect(page.host.querySelector("[data-analysis]")).toBeNull();
      expect(row("c9")).not.toBeNull();
    });
  });

  it("says nothing about a reading when none is under way", async () => {
    await show();
    expect(page.host.querySelector("[data-analysis]")).toBeNull();
  });

  it("reads the rules again when the window comes back, since config files change behind it", async () => {
    await show();
    stored = [...stored, makeRule({ id: "x9", origin: "extracted", text: "Lint with `ruff check`" })];
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await flush();
    expect(api.rules).toHaveBeenCalledTimes(2);
    expect(row("x9")).not.toBeNull();
  });

  it("reads the rules again by itself when the backend comes back", async () => {
    api.rules.mockRejectedValueOnce(new Error("offline"));
    await show();
    expect(page.host.querySelector("[role=alert]")).not.toBeNull();
    await act(async () => useStore.setState({ reconnects: 1 }));
    await flush();
    expect(row("x1")).not.toBeNull();
    expect(page.host.querySelector("[role=alert]")).toBeNull();
  });

  it("offers to try again when the rules cannot be read", async () => {
    api.rules.mockRejectedValueOnce(new ApiError(500, "boom"));
    await show();
    expect(page.host.querySelector("[role=alert]")?.textContent).toContain("boom");
    await click(withText(page.host, "[role=alert] button", "Try again"));
    expect(row("x1")).not.toBeNull();
  });

  it("turns running the project's tests on and off, and says when nobody was asked yet", async () => {
    const setRunTests = vi.fn(async () => project);
    useStore.setState({ api: { ...api, setRunTests } as unknown as ApiClient });
    page = await mount(<RulesPage project={{ ...project, run_tests: "" }} />);
    const toggle = () => page.host.querySelector<HTMLElement>("[role=switch][aria-label^='Run this project']")!;
    expect(page.host.textContent).toContain("You have not been asked yet");
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await click(toggle());
    await flush();
    expect(setRunTests).toHaveBeenCalledWith("p1", true);
    expect(refreshProject).toHaveBeenCalledWith("p1");
  });
});

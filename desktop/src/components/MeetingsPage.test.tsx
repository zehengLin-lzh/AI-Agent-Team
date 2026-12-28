// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { ApiError, type ApiClient, type MeetingItemPatch } from "../api/client";
import { useOnboarding } from "../state/onboarding";
import { useStore } from "../state/store";
import { click, makeProject, mount, typeInto, withText } from "../testing";
import type { Meeting, MeetingItem } from "../types";
import { MeetingsPage } from "./MeetingsPage";

const item = (patch: Partial<MeetingItem>): MeetingItem => ({
  id: "1", kind: "decision", text: "Large refunds need approval", quote: "refunds over 500 are checked", quoted: true,
  who: "Ana", due: "", standing: true, status: "proposed", rule_id: null, ...patch,
});
const ready = (): Meeting => ({
  id: "m1", project_id: "p1", title: "Refunds", created_at: "2026-01-01T00:00:00", status: "ready", notes: "Ana: …",
  error: null, summary: "We talked about refunds.", artifact_id: null,
  items: [
    item({}),
    item({ id: "2", text: "Text every customer", quote: "we text everyone", quoted: false }),
    item({ id: "3", kind: "action", text: "Write the page", who: "Ben", due: "Friday", standing: false, status: "accepted" }),
  ],
});

describe("a project's meetings", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  let kept: Meeting[];
  const api = {
    meetings: vi.fn(async () => kept),
    meeting: vi.fn(async (_p: string, id: string) => kept.find((m) => m.id === id)!),
    addMeeting: vi.fn(async (_p: string, notes: string, title: string) => {
      const made: Meeting = { ...ready(), id: "m2", title, notes, status: "reading", summary: "", items: [] };
      kept = [made, ...kept];
      return made;
    }),
    patchMeetingItem: vi.fn(async (_p: string, id: string, which: string, patch: MeetingItemPatch) => {
      kept = kept.map((m) => m.id === id ? { ...m, items: m.items.map((i) => (i.id === which ? { ...i, ...patch } : i)) } : m);
      return kept.find((m) => m.id === id)!;
    }),
    approveMeeting: vi.fn(async (_p: string, id: string) => {
      kept = kept.map((m) => (m.id === id ? { ...m, status: "approved" as const } : m));
      return kept.find((m) => m.id === id)!;
    }),
    retryMeeting: vi.fn(),
    deleteMeeting: vi.fn(async () => null),
  };
  const newTask = vi.fn();
  const refreshProject = vi.fn(async () => {});
  const row = (id: string) => page.host.querySelector(`[data-item="${id}"]`)!;
  const button = (host: ParentNode, text: string) => withText<HTMLButtonElement>(host, "button", text);
  const outcome = () => page.host.querySelector("[data-outcome]")!.textContent;
  const open = async (...meetings: Meeting[]) => {
    kept = meetings;
    page = await mount(<MeetingsPage project={makeProject()} />);
  };

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.clearAllMocks();
    useOnboarding.setState({ starter: "" });
    useStore.setState({ api: api as unknown as ApiClient, newTask, refreshProject, drafts: {} });
  });
  afterEach(() => {
    page.unmount();
    vi.useRealTimers();
  });

  it("is approved only once every decision has its answer, and says what that will do", async () => {
    await open(ready());
    expect(outcome()).toContain("2 decisions still need");
    expect(button(page.host, "Approve and keep")!.disabled).toBe(true);
    // Words that are not in the notes are pointed out.
    expect(row("1").querySelector("blockquote")?.textContent).toBe("refunds over 500 are checked");
    expect(row("2").querySelector("blockquote")).toBeNull();
    expect(row("2").textContent).toContain("not found in the notes");

    await click(button(row("1"), "Agree"));
    await click(button(row("2"), "Disagree"));
    expect(api.patchMeetingItem.mock.calls.map((c) => c.slice(2))).toEqual([["1", { status: "accepted" }], ["2", { status: "rejected" }]]);
    expect(outcome()).toContain("1 decision becomes a project rule");
    await click(row("1").querySelector("input[type=checkbox]"));
    expect(outcome()).toContain("No decision becomes a rule");

    await click(button(page.host, "Approve and keep"));
    expect(api.approveMeeting).toHaveBeenCalledExactlyOnceWith("p1", "m1");
    expect(refreshProject).toHaveBeenCalledWith("p1");
    // What was turned down is gone from the record, and nothing can be changed any more.
    expect(page.host.querySelector('[data-item="2"]')).toBeNull();
    expect(button(row("1"), "Agree")).toBeUndefined();
  });

  it("lets a decision be put in other words, and keeps them when that is refused", async () => {
    await open(ready());
    await click(row("1").querySelector('button[aria-label="Change the wording"]'));
    await typeInto(row("1").querySelector("input"), "Refunds over 500 need approval");
    api.patchMeetingItem.mockRejectedValueOnce(new ApiError(422, "That is too long"));
    await click(button(row("1"), "Save"));
    expect(page.host.querySelector("[role=alert]")?.textContent).toContain("That is too long");
    expect(row("1").querySelector("input")!.value).toBe("Refunds over 500 need approval");
    await click(button(row("1"), "Save"));
    expect(row("1").querySelector("p")?.textContent).toBe("Refunds over 500 need approval");
  });

  it("writes an approved to-do into the new-task form of the project", async () => {
    await open({ ...ready(), status: "approved" });
    await click(button(row("3"), "Start a task"));
    expect(newTask).toHaveBeenCalledWith("p1");
    expect(useOnboarding.getState().starter).toBe("Write the page\n\n(From the meeting “Refunds”)");
  });

  it("takes the notes, and shows what was found once they are read", async () => {
    vi.useFakeTimers();
    await open();
    expect(button(page.host, "Pick out the decisions")!.disabled).toBe(true);
    await typeInto(page.host.querySelector("textarea"), "Ana: refunds over 500 are checked");
    expect(useStore.getState().drafts["meeting:p1"]).toContain("Ana");
    await click(button(page.host, "Pick out the decisions"));
    expect(api.addMeeting).toHaveBeenCalledWith("p1", "Ana: refunds over 500 are checked", "");
    expect(useStore.getState().drafts["meeting:p1"]).toBeUndefined();
    expect(page.host.querySelector("article")?.textContent).toContain("Reading the notes");

    kept = [{ ...ready(), id: "m2" }];
    await act(async () => void (await vi.advanceTimersByTimeAsync(1600)));
    expect(row("1").textContent).toContain("Large refunds need approval");
    expect(page.host.querySelector("ul[aria-label=Meetings]")?.textContent).toContain("To approve");
  });

  it("says why reading failed and tries again", async () => {
    await open({ ...ready(), status: "failed", error: "The model returned nothing.", items: [], summary: "" });
    api.retryMeeting.mockResolvedValueOnce({ ...ready(), status: "reading", items: [] });
    await click(button(page.host.querySelector("article")!, "Try again"));
    expect(api.retryMeeting).toHaveBeenCalledWith("p1", "m1");
    expect(page.host.querySelector("article [role=alert]")).toBeNull();
  });

  it("asks before the notes are deleted", async () => {
    await open(ready());
    await click(button(page.host, "Delete"));
    expect(api.deleteMeeting).not.toHaveBeenCalled();
    await click(button(page.host.querySelector("[role=alertdialog]")!, "Delete"));
    expect(api.deleteMeeting).toHaveBeenCalledWith("p1", "m1");
    expect(page.host.querySelector("article")).toBeNull();
  });
});

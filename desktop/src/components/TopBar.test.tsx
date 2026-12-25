// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import i18n from "../i18n";
import { useStore } from "../state/store";
import { mount } from "../testing";
import { TopBar } from "./TopBar";

describe("the top bar's menu button, shown in a narrow window", () => {
  let page: Awaited<ReturnType<typeof mount>>;
  const label = () => page.host.querySelector("header button")!.getAttribute("aria-label");

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useStore.setState({ api: null, tasks: [], projects: [], discussions: [], selected: null, page: null });
    useStore.getState().setLayout({ panel: "tasks" });
    page = await mount(<TopBar waiting={0} onMenu={() => {}} onSearch={() => {}} onSettings={() => {}} />);
  });
  afterEach(() => page.unmount());

  it("says which list it opens: the tasks, or the chats when those were last shown", async () => {
    expect(label()).toBe("Show task list");
    await act(async () => useStore.getState().setLayout({ panel: "chats" }));
    expect(label()).toBe("Show chats");
  });
});

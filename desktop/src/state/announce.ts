import i18n from "i18next";
import { setDockBadge, systemNotify } from "../platform";
import type { Task } from "../types";
import { explainFailure } from "./failures";
import { withoutCodeMarks } from "./labels";
import { loadPrefs, noticesFor, oneLine, waitingCount, worthSending, type Notice } from "./notify";
import { asksAboutTests, waitsForPlan } from "./tasks";
import { agentName } from "./timeline";

const sent = new Set<string>();

function wording(notice: Notice): { title: string; body: string } {
  const { task } = notice;
  const t = i18n.t.bind(i18n);
  if (notice.kind === "question" && waitsForPlan(task)) {
    return { title: t("notify.planTitle", { title: task.title }), body: t("notify.planBody") };
  }
  if (notice.kind === "question" && asksAboutTests(task)) {
    return { title: t("notify.testsTitle", { title: task.title }), body: t("tests.ask") };
  }
  if (notice.kind === "question") {
    return {
      title: t("notify.questionTitle", { title: task.title, agent: agentName(task.pending_question?.agent ?? "", task.pending_question?.display_name) || t("notify.anAgent") }),
      body: oneLine(withoutCodeMarks(task.pending_question?.question ?? "")),
    };
  }
  if (notice.kind === "review") {
    return {
      title: t("notify.reviewTitle", { title: task.title }),
      body: t("notify.reviewBody", { count: task.review_files }),
    };
  }
  return { title: t("notify.failedTitle", { title: task.title }), body: oneLine(explainFailure(task.error ?? "", t, i18n.language).text) };
}

/**
 * Tell the user what changed between two readings of the task list, and keep
 * the Dock badge at the number of tasks waiting on them.
 */
export function announce(before: Task[] | null, after: Task[], selected: string | null): void {
  void setDockBadge(waitingCount(after));
  const due = worthSending(
    noticesFor(before, after),
    loadPrefs(),
    { focused: document.hasFocus(), selected },
    sent,
  );
  for (const notice of due) {
    sent.add(notice.key);
    const { title, body } = wording(notice);
    void systemNotify(title, body);
  }
}

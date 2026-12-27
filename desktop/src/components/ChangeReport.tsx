import { AlertTriangle, Check, CircleAlert, FileCode, MousePointerClick } from "lucide-react";
import { Inline } from "./ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Advice } from "../state/report";
import type { ChangedPlace, ChangeReport, TestResult } from "../state/timeline";

const TONE = {
  good: { icon: Check, box: "border-line bg-surface", ink: "text-done" },
  look: { icon: AlertTriangle, box: "border-wait-line bg-wait-wash", ink: "text-warn" },
  stop: { icon: CircleAlert, box: "border-fail-wash bg-fail-wash", ink: "text-fail" },
} as const;

/** Whether the changes can be used, first of all, and why not when they cannot. */
export function AdviceLine({ advice, onSeeReview }: { advice: Advice; onSeeReview?: () => void }) {
  const { t } = useTranslation();
  const { icon: Icon, box, ink } = TONE[advice.tone];
  return (
    <div className={`flex max-w-[78ch] items-start gap-2 rounded-lg border px-3.5 py-2.5 ${box}`} data-advice={advice.tone}>
      <Icon size={16} aria-hidden className={`mt-[0.2rem] shrink-0 ${ink}`} />
      <div className="min-w-0">
        <p className={`font-semibold ${ink}`}>{t(`report.advice.${advice.tone}`)}</p>
        {advice.reasons.length > 0 && (
          <ul>
            {advice.reasons.map((reason) => (
              <li key={reason}>
                {t(`report.reason.${reason}`)}
                {reason === "needsWork" && onSeeReview && (
                  <>
                    {" "}
                    <button type="button" onClick={onSeeReview} className="cursor-pointer font-medium underline">
                      {t("result.seeReview")}
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-1.5 font-semibold">{title}</h4>
      {children}
    </section>
  );
}

const MAX_SHOWN = 3;

/** "add (lines 12–20), show (lines 34–41)" */
function usePlaces() {
  const { t } = useTranslation();
  return (places: ChangedPlace[]) => {
    const shown = places.slice(0, MAX_SHOWN).map((at) => {
      const lines = at.end > at.start ? t("report.lines", { from: at.start, to: at.end }) : t("report.line", { at: at.start });
      return at.names.length ? t("report.named", { names: at.names.slice(0, 3).join(t("section.and")), lines }) : lines;
    });
    const more = places.length - shown.length;
    return [...shown, ...(more > 0 ? [t("report.more", { count: more })] : [])].join(t("report.comma"));
  };
}

/**
 * What a run changed, for someone who will not read the code: what is
 * different and why, what it may affect, and how it was tested. The code is
 * one click away, never on the page by itself.
 */
export function ChangeReportView({ report, tests, testsLine, seeCode }: {
  report: ChangeReport;
  tests: TestResult | null;
  /** The result of the tests in words. */
  testsLine: string;
  /** The code of one file, or a way to it. */
  seeCode: (path: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const places = usePlaces();
  const size = [
    t("result.files", { count: report.files.length }),
    `+${report.added} −${report.removed}`,
    report.newProject ? t("report.newProject")
      : report.percent === null ? "" : t("report.percent", { percent: report.percent < 1 ? "<1" : Math.round(report.percent) }),
  ].filter(Boolean).join(" · ");
  const ran = tests?.status === "passed" || tests?.status === "failed";

  return (
    <div className="flex max-w-[78ch] flex-col gap-5">
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="min-w-0 rounded-lg bg-surface px-3.5 py-2">
          <dt className="text-small text-ink-soft">{t("report.size")}</dt>
          <dd>
            <span className="font-semibold">{t(`report.level.${report.level}`)}</span>
            <span className="block text-small text-ink-soft">{size}</span>
          </dd>
        </div>
        <div className="min-w-0 rounded-lg bg-surface px-3.5 py-2">
          <dt className="text-small text-ink-soft">{t("report.reach")}</dt>
          <dd>
            <span className="font-semibold">
              {report.usedByCount ? t("report.usedBy", { count: report.usedByCount }) : t("report.usedByNone")}
            </span>
            {report.usedByCount > 0 && (
              <span className="block truncate font-mono text-small text-ink-soft" title={report.usedBy.join("\n")}>
                {report.usedBy.slice(0, 2).join(t("report.comma"))}{report.usedByCount > 2 ? "…" : ""}
              </span>
            )}
          </dd>
        </div>
      </dl>

      {report.changes.length > 0 && (
        <Part title={t("report.what")}>
          <ol className="divide-y divide-line border-y border-line">
            {report.changes.map((change, i) => (
              <li key={i} className="py-2.5" data-change>
                <p className="font-medium"><Inline text={change.what} /></p>
                {change.why && <p className="text-ink-soft">{t("report.why")}<Inline text={change.why} /></p>}
                {change.places.map((at) => (
                  <div key={at.path} className="mt-1 text-small text-ink-soft">
                    <p className="flex items-start gap-1.5">
                      <FileCode size={13} aria-hidden className="mt-[0.2rem] shrink-0" />
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        <span className="font-mono">{at.path}</span>
                        {t("report.comma")}
                        {at.isNew ? t("report.newFile") : places(at.places)}
                      </span>
                    </p>
                    <div className="pl-[1.2rem]">{seeCode(at.path)}</div>
                  </div>
                ))}
              </li>
            ))}
          </ol>
        </Part>
      )}

      <Part title={t("report.affects")}>
        {report.affects.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {report.affects.map((text) => (
              <li key={text} className="flex items-start gap-2">
                <AlertTriangle size={14} aria-hidden className="mt-[0.25rem] shrink-0 text-warn" />
                <span className="min-w-0 [overflow-wrap:anywhere]"><Inline text={text} /></span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-soft">{t("report.affectsNone")}</p>
        )}
      </Part>

      <Part title={t("tests.title")}>
        <ul className="flex flex-col gap-1">
          <li className="flex items-start gap-2">
            {tests?.status === "passed"
              ? <Check size={14} aria-hidden className="mt-[0.25rem] shrink-0 text-done" />
              : <AlertTriangle size={14} aria-hidden className={`mt-[0.25rem] shrink-0 ${tests?.status === "failed" ? "text-fail" : "text-warn"}`} />}
            <span>{testsLine}</span>
          </li>
          {ran && report.testsAdded.length > 0 && (
            <li className="pl-[1.375rem] text-ink-soft">{t("report.testsAdded", { count: report.testsAdded.length })}</li>
          )}
          {report.testsChanged.length > 0 && (
            <li className="flex items-start gap-2">
              <AlertTriangle size={14} aria-hidden className="mt-[0.25rem] shrink-0 text-warn" />
              <span className="[overflow-wrap:anywhere]">
                {t("report.testsChanged")} <span className="font-mono text-small">{report.testsChanged.join(t("report.comma"))}</span>
              </span>
            </li>
          )}
          {report.tryIt.map((text) => (
            <li key={text} className="flex items-start gap-2">
              <MousePointerClick size={14} aria-hidden className="mt-[0.25rem] shrink-0 text-accent" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{t("report.try")}<Inline text={text} /></span>
            </li>
          ))}
        </ul>
      </Part>
    </div>
  );
}

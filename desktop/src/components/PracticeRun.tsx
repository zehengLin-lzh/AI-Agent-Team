import { Check, Folder, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./ui";

const STAGES = ["ask", "answer", "plan", "build", "done"] as const;
type PracticeStage = (typeof STAGES)[number];
type Style = "warm" | "clean";
/** How long each of the two agents seems to work. */
const WORK_MS = 1800;

/** The page the rehearsal "makes", in the style that was picked. */
function MadePage({ style }: { style: Style }) {
  const { t } = useTranslation();
  const look = style === "warm"
    ? { page: "#fdf3e3", ink: "#5b3418", rule: "#e6c79c", font: "Georgia, 'Songti SC', serif" }
    : { page: "#ffffff", ink: "#1c2b33", rule: "#d5dde1", font: "inherit" };
  return (
    <figure className="overflow-hidden rounded-lg border border-line-strong" style={{ background: look.page, color: look.ink }}>
      <div className="px-5 py-4" style={{ fontFamily: look.font }}>
        <p className="text-[1.375rem] font-semibold leading-tight">{t("welcome.practice.shop")}</p>
        <p className="mt-1 text-small">{t("welcome.practice.hours")}</p>
        <ul className="mt-3 text-read">
          {([["a", "4.50"], ["b", "4.20"], ["c", "3.90"]] as const).map(([cake, price]) => (
            <li key={cake} className="flex justify-between border-t py-1" style={{ borderColor: look.rule }}>
              <span>{t(`welcome.practice.cakes.${cake}`)}</span>
              <span>{price}</span>
            </li>
          ))}
        </ul>
      </div>
    </figure>
  );
}

function WorkLine({ done, text }: { done: boolean; text: string }) {
  return (
    <li className="flex items-center gap-2">
      {done ? (
        <Check size={14} aria-hidden className="shrink-0 text-done" />
      ) : (
        <span aria-hidden className="breathe mx-[0.2rem] inline-block size-[0.4375rem] shrink-0 rounded-full bg-run" />
      )}
      {text}
    </li>
  );
}

/**
 * One whole task to click through, in a small copy of the window: the same
 * steps and the same button names as the real thing, with nothing behind it.
 */
export function PracticeRun({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [stage, setStage] = useState<PracticeStage>("ask");
  const [style, setStyle] = useState<Style>("warm");
  const [made, setMade] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const at = STAGES.indexOf(stage);

  useEffect(() => {
    if (stage !== "build") return;
    const kai = setTimeout(() => setMade(true), WORK_MS);
    const quinn = setTimeout(() => setStage("done"), WORK_MS * 2);
    return () => {
      clearTimeout(kai);
      clearTimeout(quinn);
    };
  }, [stage]);
  useEffect(() => {
    if (stage === "done") onDone();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);
  // The button that was pressed is gone: the keyboard goes on from the window it was in.
  const next = (to: PracticeStage) => {
    setStage(to);
    box.current?.focus({ preventScroll: true });
  };

  return (
    <div>
      <ol className="flex flex-wrap gap-x-4 gap-y-1 text-small">
        {STAGES.map((name, i) => (
          <li
            key={name}
            aria-current={i === at ? "step" : undefined}
            className={`border-b-2 pb-1 ${i === at ? "border-accent font-semibold text-ink" : i < at ? "border-done text-ink-soft" : "border-line text-ink-soft"}`}
          >
            {t(`welcome.practice.stages.${name}`)}
          </li>
        ))}
      </ol>
      <p aria-live="polite" className="mt-3 min-h-[3.2em] text-read">{t(`welcome.practice.say.${stage}`)}</p>

      <div
        ref={box}
        tabIndex={-1}
        role="group"
        aria-label={t("welcome.steps.practice")}
        className="mt-2 min-h-[17rem] overflow-hidden rounded-xl border border-line-strong bg-canvas shadow-pop focus-visible:outline-none"
      >
        <div className="flex h-9 items-center gap-1.5 border-b border-line bg-surface px-3 text-small text-ink-soft">
          <Folder size={13} aria-hidden />
          <span className="font-mono">carma-practice</span>
        </div>
        <div className="flex flex-col gap-3 p-4">
          {stage === "ask" ? (
            <div className="overflow-hidden rounded-lg border border-line-strong bg-surface">
              <p className="min-h-20 px-3 py-2.5 text-read">{t("welcome.practice.request")}</p>
              <div className="flex justify-end px-2 pb-2">
                <Button variant="primary" onClick={() => next("answer")}>{t("compose.start")}</Button>
              </div>
            </div>
          ) : (
            <p className="text-small text-ink-soft">{t("welcome.practice.request")}</p>
          )}

          {stage === "answer" && (
            <div className="rounded-lg border border-wait-line bg-wait-wash p-3">
              <p className="text-small text-ink-soft">{t("ask.title", { agent: "Lumusi" })}</p>
              <p className="mt-0.5 text-read font-medium">{t("welcome.practice.question")}</p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {(["warm", "clean"] as const).map((choice) => (
                  <Button
                    key={choice}
                    variant="primary"
                    onClick={() => {
                      setStyle(choice);
                      next("plan");
                    }}
                  >
                    {t(`welcome.practice.${choice}`)}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {stage === "plan" && (
            <div className="rounded-lg border border-wait-line bg-wait-wash p-3">
              <p className="font-medium">{t("plan.ready")}</p>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-read">
                <li>{t("welcome.practice.plan1")}</li>
                <li>{t("welcome.practice.plan2")}</li>
                <li>{t("welcome.practice.plan3")}</li>
              </ol>
              <Button variant="primary" className="mt-3" onClick={() => { setMade(false); next("build"); }}>
                {t("plan.build")}
              </Button>
            </div>
          )}

          {(stage === "build" || stage === "done") && (
            <ul className="space-y-1.5 text-read">
              <WorkLine done={made} text={made ? t("welcome.practice.made") : t("welcome.practice.working", { name: "Kai" })} />
              {made && (
                <WorkLine
                  done={stage === "done"}
                  text={stage === "done" ? t("welcome.practice.checked") : t("welcome.practice.checking", { name: "Quinn" })}
                />
              )}
            </ul>
          )}
          {stage === "done" && (
            <>
              <MadePage style={style} />
              <Button className="self-start" onClick={() => next("ask")}>
                <RotateCcw size={13} aria-hidden />
                {t("welcome.practice.again")}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

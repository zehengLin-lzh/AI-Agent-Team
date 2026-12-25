import { Check } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AskedQuestion, ReplyAnswer } from "../types";
import { withoutCodeMarks } from "../state/labels";
import { Button, errorMessage, fieldClass, Inline } from "./ui";

interface Draft {
  picked: string[];
  /** The "something else" row is open. */
  other: boolean;
  text: string;
  /** Left for the agents to decide. */
  skipped: boolean;
}

const EMPTY: Draft = { picked: [], other: false, text: "", skipped: false };

/** What the user answered to one question, or "" if nothing yet. */
function answerOf(question: AskedQuestion, draft: Draft, skippedText: string): string {
  if (draft.skipped) return skippedText;
  const typed = draft.text.trim();
  if (!question.options.length) return typed;
  const parts = question.options.filter((option) => draft.picked.includes(option));
  if (draft.other && typed) parts.push(typed);
  return parts.join(question.multi ? "; " : "");
}

/** The reply as one text, for the agents and for clients that only show text. */
export function replyText(answers: ReplyAnswer[]): string {
  if (answers.length === 1) return answers[0].answer;
  return answers.map((a, i) => `${i + 1}. ${a.question}\n   ${a.answer}`).join("\n");
}

function Mark({ on, multi }: { on: boolean; multi: boolean }) {
  return (
    <span
      aria-hidden
      className={`flex size-4 shrink-0 items-center justify-center border ${multi ? "rounded-[4px]" : "rounded-full"} ${
        on ? "border-accent bg-accent-solid text-accent-ink" : "border-line-strong"
      }`}
    >
      {on && <Check size={11} strokeWidth={3} />}
    </span>
  );
}

/**
 * An agent's questions, one at a time: pick from its options, pick several
 * where it allows, or write something else. Every question can also be left
 * to the agents.
 */
export function QuestionForm({
  questions,
  onReply,
  bare = false,
}: {
  questions: AskedQuestion[];
  onReply: (content: string, answers: ReplyAnswer[]) => Promise<void>;
  /** Set inside something that already frames it, such as a dialog. */
  bare?: boolean;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);
  const [drafts, setDrafts] = useState<Draft[]>(() => questions.map(() => EMPTY));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const question = questions[step];
  const draft = drafts[step];
  const last = step === questions.length - 1;
  const typedOnly = question.options.length === 0;

  const update = (patch: Partial<Draft>) => {
    setError("");
    setDrafts((all) => all.map((d, i) => (i === step ? { ...d, skipped: false, ...patch } : d)));
  };

  const pick = (option: string) => {
    if (question.multi) {
      const picked = draft.picked.includes(option)
        ? draft.picked.filter((o) => o !== option)
        : [...draft.picked, option];
      update({ picked });
    } else {
      update({ picked: [option], other: false });
    }
  };

  const pickOther = () => {
    if (question.multi) update({ other: !draft.other });
    else update({ picked: [], other: true });
  };

  const send = async (all: Draft[]) => {
    const skipped = t("ask.skipped");
    const answers = questions.map((q, i) => ({ question: q.text, answer: answerOf(q, all[i], skipped) }));
    setBusy(true);
    setError("");
    try {
      await onReply(replyText(answers), answers);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const advance = (all: Draft[]) => {
    if (last) void send(all);
    else setStep(step + 1);
  };

  const next = () => {
    if (!answerOf(question, draft, t("ask.skipped"))) {
      setError(t(typedOnly ? "ask.needText" : "ask.needAnswer"));
      return;
    }
    advance(drafts);
  };

  const skip = () => {
    const all = drafts.map((d, i) => (i === step ? { ...EMPTY, skipped: true } : d));
    setDrafts(all);
    setError("");
    advance(all);
  };

  const optionClass = (on: boolean) =>
    `flex w-full cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-read ${
      on ? "border-accent bg-accent-wash" : "border-line-strong bg-raised hover:bg-hover"
    }`;

  return (
    <form
      className={bare ? "" : "max-w-[40rem] rounded-xl border border-wait-line bg-surface px-4 py-3.5"}
      onSubmit={(event) => {
        event.preventDefault();
        next();
      }}
    >
      {questions.length > 1 && (
        <p className="mb-1 text-small text-ink-soft">{t("ask.count", { n: step + 1, total: questions.length })}</p>
      )}
      <fieldset key={question.id} disabled={busy} className="min-w-0">
        <legend className="whitespace-pre-wrap text-[0.9375rem] font-semibold leading-snug"><Inline text={question.text} /></legend>
        <p className="mb-2 mt-0.5 text-small text-ink-soft">
          {t(typedOnly ? "ask.write" : question.multi ? "ask.pickAny" : "ask.pickOne")}
        </p>

        {typedOnly ? (
          <textarea
            autoFocus
            rows={3}
            value={draft.text}
            onChange={(e) => update({ text: e.target.value })}
            aria-label={withoutCodeMarks(question.text)}
            className={`${fieldClass} resize-y text-read`}
          />
        ) : (
          <div className="flex flex-col gap-1.5">
            {question.options.map((option) => {
              const on = draft.picked.includes(option);
              return (
                <button key={option} type="button" aria-pressed={on} onClick={() => pick(option)} className={optionClass(on)}>
                  <Mark on={on} multi={question.multi} />
                  <span className="min-w-0 [overflow-wrap:anywhere]"><Inline text={option} /></span>
                </button>
              );
            })}
            <button type="button" aria-pressed={draft.other} onClick={pickOther} className={optionClass(draft.other)}>
              <Mark on={draft.other} multi={question.multi} />
              <span>{t("ask.other")}</span>
            </button>
            {draft.other && (
              <input
                autoFocus
                value={draft.text}
                onChange={(e) => update({ text: e.target.value })}
                aria-label={t("ask.otherLabel")}
                className={`${fieldClass} text-read`}
              />
            )}
          </div>
        )}
      </fieldset>

      <p role="alert" className="mt-2 min-h-[1.1rem] text-small text-fail">
        {error}
      </p>

      <div className="mt-1 flex items-center gap-2">
        {step > 0 && (
          <Button disabled={busy} onClick={() => { setError(""); setStep(step - 1); }}>
            {t("ask.prev")}
          </Button>
        )}
        <Button disabled={busy} onClick={skip}>
          {t("ask.skip")}
        </Button>
        <Button type="submit" variant="primary" disabled={busy} className="ml-auto">
          {busy ? t("ask.sending") : last ? t("ask.submit") : t("ask.next")}
        </Button>
      </div>
    </form>
  );
}

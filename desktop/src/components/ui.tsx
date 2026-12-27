import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import i18n from "i18next";
import { explainFailure } from "../state/failures";
import { CODE_SPAN, localRefusal } from "../state/labels";
import type { TaskStatus } from "../types";

const STATUS_COLOR: Record<TaskStatus, string> = {
  queued: "text-ink-faint",
  running: "text-run",
  waiting_for_user: "text-wait",
  completed: "text-done",
  failed: "text-fail",
  cancelled: "text-ink-faint",
  interrupted: "text-ink-faint",
};

/** The dot alone, for places where the status is named next to it or in a tooltip. */
export function StatusDot({ status }: { status: TaskStatus }) {
  const hollow = status === "queued" || status === "cancelled" || status === "interrupted";
  return (
    <span
      aria-hidden
      className={`inline-block size-[0.4375rem] shrink-0 rounded-full border-[1.5px] border-current ${STATUS_COLOR[status]} ${
        hollow ? "" : "bg-current"
      } ${status === "running" ? "breathe" : ""}`}
    />
  );
}

/** Status as a coloured dot plus its name — never colour alone. */
export function StatusLabel({ status, text, className = "" }: { status: TaskStatus; text?: string; className?: string }) {
  const { t } = useTranslation();
  return (
    <span className={`inline-flex items-center gap-1.5 ${STATUS_COLOR[status]} ${className}`}>
      <StatusDot status={status} />
      {text ?? t(`status.${status}`)}
    </span>
  );
}

/** A button that is only an icon; `label` is what it does, read aloud and shown on hover. */
export function IconButton({
  label,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={`inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-soft hover:bg-hover hover:text-ink aria-pressed:bg-accent-wash aria-pressed:text-accent ${className}`}
    >
      {children}
    </button>
  );
}

type Variant = "primary" | "quiet" | "danger";
const VARIANT: Record<Variant, string> = {
  primary: "bg-accent-solid text-accent-ink border-transparent hover:brightness-110",
  quiet: "bg-raised text-ink border-line-strong hover:bg-hover",
  danger: "bg-raised text-fail border-line-strong hover:border-fail",
};

export function Button({
  variant = "quiet",
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; children: ReactNode; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-small font-medium ${VARIANT[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

export const fieldClass =
  "w-full rounded-md border border-line-strong bg-raised px-2.5 py-1.5 placeholder:text-ink-faint focus:border-accent focus-visible:outline-none";

/** A select drawn like the other fields, with its own chevron. */
export const selectClass = `${fieldClass} cursor-pointer bg-[length:0.9rem] bg-[right_0.4rem_center] bg-no-repeat pr-7 bg-[image:var(--chevron)]`;

/** A small rounded label in a bar: a count, a branch, a state. */
export const chipClass =
  "inline-flex h-6 min-w-0 items-center gap-1.5 rounded-md border border-line bg-raised px-2 text-small text-ink-soft";

/** The heading strip of a side panel. */
export function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="flex h-9 shrink-0 items-center gap-1 border-b border-line pl-3 pr-1">
      <h2 className="mr-auto truncate text-small font-semibold text-ink-soft">{title}</h2>
      {children}
    </header>
  );
}

/**
 * True for a key press that belongs to an input method, such as the Enter
 * that picks a candidate while typing Chinese. Chromium says so with
 * `isComposing`; WebKit ends the composition first and then reports the key
 * with code 229, so both are asked.
 */
export function composingKey(event: { keyCode: number; nativeEvent: { isComposing?: boolean } }): boolean {
  return Boolean(event.nativeEvent.isComposing) || event.keyCode === 229;
}

/** An error in words for the user; what the backend refused, in the interface's language. */
export function errorMessage(error: unknown): string {
  return localRefusal(error instanceof Error ? error.message : String(error), i18n.language);
}

/** Why something with a model failed: what to do about it, with the provider's own words to open. */
export function FailureReason({ text }: { text: string }) {
  const { t, i18n: { language } } = useTranslation();
  const failure = explainFailure(text, t, language);
  return (
    <>
      {failure.text}
      {failure.detail && (
        <details className="mt-1 text-small text-ink-soft">
          <summary className="w-fit cursor-pointer select-none hover:text-ink">{t("failure.detail")}</summary>
          <p className="mt-1 whitespace-pre-wrap font-mono [overflow-wrap:anywhere]">{failure.detail}</p>
        </details>
      )}
    </>
  );
}

/** Plain text with its `code` spans set as code. */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(CODE_SPAN).map((part, i) =>
        i % 2 ? (
          <code key={i} className="rounded bg-code px-1 font-mono text-[0.9em]">{part}</code>
        ) : (
          part
        ),
      )}
    </>
  );
}

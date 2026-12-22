import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TaskStatus } from "../types";

const STATUS_COLOR: Record<TaskStatus, string> = {
  queued: "text-ink-soft",
  running: "text-run",
  waiting_for_user: "text-wait",
  completed: "text-done",
  failed: "text-fail",
  cancelled: "text-ink-soft",
  interrupted: "text-ink-soft",
};

/** The dot alone, for places where the status is named next to it or in a tooltip. */
export function StatusDot({ status }: { status: TaskStatus }) {
  const hollow = status === "queued" || status === "cancelled" || status === "interrupted";
  return (
    <span
      aria-hidden
      className={`inline-block size-2 shrink-0 rounded-full border-[1.5px] border-current ${STATUS_COLOR[status]} ${
        hollow ? "" : "bg-current"
      } ${status === "running" ? "breathe" : ""}`}
    />
  );
}

/** Status as a coloured dot plus its name — never colour alone. */
export function StatusLabel({ status, className = "" }: { status: TaskStatus; className?: string }) {
  const { t } = useTranslation();
  return (
    <span className={`inline-flex items-center gap-1.5 ${STATUS_COLOR[status]} ${className}`}>
      <StatusDot status={status} />
      {t(`status.${status}`)}
    </span>
  );
}

/** A button that is only an icon; `label` is what it does, read aloud and shown on hover. */
export function IconButton({
  label,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={`inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-soft hover:bg-raised hover:text-ink ${className}`}
    >
      {children}
    </button>
  );
}

type Variant = "primary" | "quiet" | "danger";
const VARIANT: Record<Variant, string> = {
  primary: "bg-accent text-accent-ink hover:brightness-110 border-transparent",
  quiet: "bg-raised text-ink border-line hover:border-ink-soft",
  danger: "bg-raised text-fail border-line hover:border-fail",
};

export function Button({
  variant = "quiet",
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; children: ReactNode }) {
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 font-bold cursor-pointer ${VARIANT[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

export const fieldClass =
  "w-full rounded-md border border-line bg-raised px-3 py-2 placeholder:text-ink-soft/70";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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

/** Status as a coloured dot plus its name — never colour alone. */
export function StatusLabel({ status, className = "" }: { status: TaskStatus; className?: string }) {
  const { t } = useTranslation();
  const live = status === "running";
  const hollow = status === "queued" || status === "cancelled" || status === "interrupted";
  return (
    <span className={`inline-flex items-center gap-1.5 ${STATUS_COLOR[status]} ${className}`}>
      <span
        aria-hidden
        className={`inline-block size-2 shrink-0 rounded-full border-[1.5px] border-current ${
          hollow ? "" : "bg-current"
        } ${live ? "breathe" : ""}`}
      />
      {t(`status.${status}`)}
    </span>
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
      className={`rounded-md border px-3 py-1.5 font-bold cursor-pointer ${VARIANT[variant]} ${className}`}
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

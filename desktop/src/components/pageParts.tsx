import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { errorMessage } from "./ui";

/** The column a page's content sits in, as on a task's page. */
export const COLUMN = "mx-auto w-full max-w-[60rem] px-5";

/** A filter, or a choice among a few: pressed when it is the one in force. */
export function FilterChip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-line-strong bg-raised px-2.5 text-small text-ink-soft hover:bg-hover hover:text-ink aria-pressed:border-accent aria-pressed:bg-accent-wash aria-pressed:font-medium aria-pressed:text-ink"
    >
      {children}
    </button>
  );
}

/** The top of a project's page: what it is, a line on what it is for, and what can be done. */
export function PageHead({ title, hint, children }: { title: string; hint: string; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start gap-x-4 gap-y-2 pb-3 pt-5">
      <div className="min-w-0 flex-1 basis-64">
        <h1 className="text-title font-semibold">{title}</h1>
        <p className="mt-1 max-w-[70ch] text-ink-soft">{hint}</p>
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}

/** One of a few choices, with a line on what it means. */
export function Choice({
  name,
  checked,
  onPick,
  title,
  hint,
}: {
  name: string;
  checked: boolean;
  onPick: () => void;
  title: string;
  hint: string;
}) {
  return (
    <label
      className={`flex cursor-pointer gap-2.5 rounded-lg border px-3 py-2 ${
        checked ? "border-accent bg-accent-wash" : "border-line-strong bg-raised hover:bg-hover"
      }`}
    >
      <input type="radio" name={name} checked={checked} onChange={onPick} className="mt-0.5 shrink-0 accent-[var(--accent-solid)]" />
      <span className="min-w-0">
        <span className="block font-medium">{title}</span>
        <span className="block text-small text-ink-soft">{hint}</span>
      </span>
    </label>
  );
}

/** A failure said in place, with the way to try again when there is one. */
export function Problem({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <p role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-fail/40 bg-fail-wash px-3 py-2 text-fail">
      <span className="min-w-0 flex-1 basis-48 break-words">{typeof error === "string" ? error : errorMessage(error)}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="shrink-0 cursor-pointer font-medium underline">
          {t("conn.retry")}
        </button>
      )}
    </p>
  );
}

/**
 * Something read from the backend for a page: the value once it has come,
 * the error if it did not, and a way to read it again. `key` names what is
 * read; when it changes, the old value is dropped and the new one fetched.
 */
export function useLoaded<T>(key: string, load: () => Promise<T>) {
  const api = useStore((s) => s.api);
  const [state, setState] = useState<{ key: string; value?: T; error?: unknown }>({ key });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!api) return;
    let live = true;
    load().then(
      (value) => live && setState({ key, value }),
      (error) => live && setState((s) => ({ key, value: s.key === key ? s.value : undefined, error })),
    );
    return () => {
      live = false;
    };
    // `load` is a fresh closure each render; what it reads is named by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key, turn]);
  const current = state.key === key ? state : { key };
  // What failed while the backend was away is read again when it is back.
  const reconnects = useStore((s) => s.reconnects);
  const failed = current.error != null;
  useEffect(() => {
    if (failed) setTurn((n) => n + 1);
    // Only a return of the backend asks again; the failure itself does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reconnects]);
  return {
    value: current.value,
    error: current.error,
    reload: () => setTurn((n) => n + 1),
    set: (value: T) => setState({ key, value }),
  };
}

/** "2 hours ago", in the app's language. */
export function relativeTime(iso: string, lang: string): string {
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86400], ["hour", 3600], ["minute", 60],
  ];
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(Math.min(seconds, 0), "second");
}

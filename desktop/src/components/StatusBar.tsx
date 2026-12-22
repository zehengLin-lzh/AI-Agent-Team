import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import { isActive } from "../types";
import { ModelPicker } from "./ModelPicker";

const DOT = {
  ok: "text-done",
  connecting: "text-run",
  offline: "text-fail",
  unauthorized: "text-fail",
  failed: "text-fail",
} as const;

/** The strip along the bottom: is the backend there, which model, how much is going on. */
export function StatusBar() {
  const { t } = useTranslation();
  const connection = useStore((s) => s.connection);
  const running = useStore((s) => s.tasks.filter((task) => isActive(task.status)).length);
  const tokens = useStore((s) => (s.selected ? s.timelines[s.selected]?.totalTokens : null));

  return (
    <footer className="flex h-7 shrink-0 items-center gap-3 overflow-hidden border-t border-line bg-surface px-3 text-small text-ink-soft">
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <span
          aria-hidden
          className={`inline-block size-[0.4375rem] rounded-full bg-current ${DOT[connection]} ${
            connection === "connecting" ? "breathe" : ""
          }`}
        />
        {t(`bar.${connection}`)}
      </span>
      <ModelPicker />
      {running > 0 && <span className="shrink-0">{t("bar.running", { count: running })}</span>}
      {tokens != null && (
        <span className="ml-auto shrink-0 font-mono">
          {t("bar.tokens", { count: tokens, formatParams: { count: {} } })}
        </span>
      )}
    </footer>
  );
}

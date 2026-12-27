import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOnboarding } from "../state/onboarding";
import { Button } from "./ui";

type Side = "below" | "above" | "right";
/** What is pointed at, in order, by its `data-tour` name. One that is not in view is passed over. */
const STOPS: { name: string; side: Side }[] = [
  { name: "folder", side: "above" },
  { name: "request", side: "below" },
  { name: "start", side: "below" },
  { name: "list", side: "right" },
  { name: "chats", side: "right" },
  { name: "model", side: "above" },
  { name: "help", side: "right" },
  { name: "settings", side: "right" },
];
const GAP = 12;
const EDGE = 12;
/** Room between what is pointed at and the ring around it. */
const PAD = 5;

interface Box { left: number; top: number; width: number; height: number }

/** Where a stop is in the window; null while it is hidden or slid out of view. */
function boxOf(name: string): Box | null {
  for (const el of document.querySelectorAll(`[data-tour="${name}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight) {
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
  }
  return null;
}

const clamp = (value: number, max: number) => Math.max(EDGE, Math.min(value, max - EDGE));

/** Where the note goes: the side asked for if it fits there, else the first that does. */
export function placeNote(target: Box, note: { width: number; height: number }, side: Side, view: { width: number; height: number }) {
  const at: Record<Side, { left: number; top: number; fits: boolean }> = {
    below: {
      left: target.left, top: target.top + target.height + GAP,
      fits: target.top + target.height + GAP + note.height + EDGE <= view.height,
    },
    above: { left: target.left, top: target.top - GAP - note.height, fits: target.top - GAP - note.height >= EDGE },
    right: {
      left: target.left + target.width + GAP, top: target.top,
      fits: target.left + target.width + GAP + note.width + EDGE <= view.width,
    },
  };
  const found = [side, "below" as const, "above" as const, "right" as const].map((s) => at[s]).find((p) => p.fits) ?? at[side];
  return { left: clamp(found.left, view.width - note.width), top: clamp(found.top, view.height - note.height) };
}

/** Points at each part of the window in turn, with a line on what it is for. */
export function Tour() {
  const { t } = useTranslation();
  const finish = useOnboarding((s) => s.finish);
  // Settled when the tour begins, so the count does not change on the way; and only once
  // it is on the page, since the window may be appearing in the same moment.
  const [stops, setStops] = useState<typeof STOPS | null>(null);
  useLayoutEffect(() => setStops(STOPS.filter((stop) => boxOf(stop.name))), []);
  const [at, setAt] = useState(0);
  const [target, setTarget] = useState<Box | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const note = useRef<HTMLDivElement>(null);
  const forward = useRef<HTMLButtonElement>(null);
  const stop = stops?.[at];
  const last = at === (stops?.length ?? 0) - 1;

  const end = () => {
    finish();
    // The window can be reached again once this is off the page; its request box is where to go on.
    setTimeout(() => document.querySelector<HTMLElement>('[data-tour="request"]')?.focus());
  };

  useEffect(() => {
    if (stops?.length === 0) finish();
  }, [stops, finish]);
  // The window can change under the tour: resized, or a notice pushing it down.
  useLayoutEffect(() => {
    if (!stop) return;
    const measure = () => {
      const box = boxOf(stop.name);
      setTarget((old) => (JSON.stringify(old) === JSON.stringify(box) ? old : box));
    };
    measure();
    const timer = setInterval(measure, 250);
    window.addEventListener("resize", measure);
    return () => {
      clearInterval(timer);
      window.removeEventListener("resize", measure);
    };
  }, [stop]);
  useLayoutEffect(() => {
    if (!stop || !target || !note.current) return;
    const { width, height } = note.current.getBoundingClientRect();
    setPlace(placeNote(target, { width, height }, stop.side, { width: innerWidth, height: innerHeight }));
  }, [stop, target]);
  useEffect(() => forward.current?.focus({ preventScroll: true }), [at, stops]);

  // Heard on the window: a click beside the note takes the focus out of it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") end();
      else if (e.key === "ArrowRight" && !last) setAt(at + 1);
      else if (e.key === "ArrowLeft" && at > 0) setAt(at - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!stops || !stop) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("tour.label")}
      className="fixed inset-0 z-40"
    >
      {target ? (
        <div
          aria-hidden
          // It slides from stop to stop, but is simply there at the first.
          className={`tour-hole pointer-events-none fixed rounded-lg ring-2 ring-accent ${place ? "tour-hole-slides" : ""}`}
          style={{ left: target.left - PAD, top: target.top - PAD, width: target.width + 2 * PAD, height: target.height + 2 * PAD }}
        />
      ) : (
        <div aria-hidden className="fixed inset-0 bg-black/55" />
      )}
      <div
        ref={note}
        className="fixed w-[min(21rem,calc(100vw-1.5rem))] rounded-xl border border-line-strong bg-raised p-4 shadow-pop"
        style={place ?? { left: EDGE, top: EDGE, opacity: 0 }}
      >
        <div aria-live="polite">
          <h2 className="text-[0.9375rem] font-semibold">{t(`tour.${stop.name}.title`)}</h2>
          <p className="mt-1 text-read">{t(`tour.${stop.name}.text`, { waiting: t("status.waiting_for_user") })}</p>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <span className="text-small text-ink-soft">{t("tour.count", { n: at + 1, total: stops.length })}</span>
          <span className="flex-1" />
          {!last && (
            <button type="button" onClick={end} className="cursor-pointer px-1 text-small text-ink-soft underline hover:text-ink">
              {t("tour.skip")}
            </button>
          )}
          {at > 0 && <Button onClick={() => setAt(at - 1)}>{t("tour.back")}</Button>}
          <Button ref={forward} variant="primary" onClick={() => (last ? end() : setAt(at + 1))}>
            {t(last ? "tour.done" : "tour.next")}
          </Button>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FilterChip } from "./pageParts";

/** Below this share of its drawn size a diagram's labels are too small to read. */
const READABLE = 0.7;

/** The width a diagram was laid out at, from the SVG mermaid drew; 0 when it does not say. */
export function naturalWidth(svg: string): number {
  const box = svg.match(/viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+[\d.]+\s*"/);
  return box ? Math.ceil(Number(box[1])) : 0;
}

/**
 * How a diagram is shown in a frame of a given width. One that fits is left
 * as drawn. One that is wider can be shrunk to the frame ("fit") or kept at
 * its drawn size and scrolled ("actual"); it starts shrunk only while its
 * labels would still be readable. `choice` is false when there is nothing
 * to choose, because the diagram fits (or the frame could not be measured).
 */
export function diagramSizing(natural: number, frame: number): { choice: boolean; start: "fit" | "actual" } {
  if (!natural || !frame || natural <= frame) return { choice: false, start: "fit" };
  return { choice: true, start: frame / natural < READABLE ? "actual" : "fit" };
}

/**
 * A Mermaid diagram, drawn as SVG. The library is large, so it is loaded only
 * when a diagram is first shown; and a diagram it cannot draw (the source is
 * written by a model) is shown as its source instead of an error.
 *
 * A large diagram is never squeezed until it cannot be read: it keeps its
 * drawn size and scrolls inside its frame, with a switch to see it whole.
 */
export function Mermaid({ source, title }: { source: string; title: string }) {
  const { t } = useTranslation();
  const id = useId().replace(/[^\w-]/g, "");
  const frame = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [room, setRoom] = useState(0);
  const [picked, setPicked] = useState<"fit" | "actual" | null>(null);

  useEffect(() => {
    let live = true;
    setSvg(null);
    setFailed(false);
    setPicked(null);
    (async () => {
      try {
        const { default: mermaid } = await import("mermaid");
        const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
        // "strict" keeps scripts and links in a diagram's labels from being live.
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "neutral" });
        const drawn = await mermaid.render(`mermaid-${id}`, source);
        if (live) setSvg(drawn.svg);
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [source, id]);

  // How much room the frame gives, now and as the window or a side panel changes it.
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      setRoom(Math.max(0, el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watcher = new ResizeObserver(measure);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [svg]);

  if (failed) {
    return (
      <pre className="selectable overflow-x-auto rounded-md border border-line bg-code p-3 font-mono text-small leading-relaxed">
        {source}
      </pre>
    );
  }
  const natural = svg ? naturalWidth(svg) : 0;
  const sizing = diagramSizing(natural, room);
  const size = picked ?? sizing.start;
  const actual = sizing.choice && size === "actual";
  return (
    <div data-size={sizing.choice ? size : undefined}>
      {sizing.choice && (
        <div role="group" aria-label={t("docs.diagram.size")} className="mb-2 flex flex-wrap gap-1.5">
          <FilterChip pressed={size === "fit"} onClick={() => setPicked("fit")}>{t("docs.diagram.fit")}</FilterChip>
          <FilterChip pressed={size === "actual"} onClick={() => setPicked("actual")}>{t("docs.diagram.actual")}</FilterChip>
        </div>
      )}
      <div
        ref={frame}
        // Scrolled with the keyboard too, when the diagram is larger than its frame.
        tabIndex={actual ? 0 : undefined}
        className={`min-h-24 rounded-md border border-line bg-raised p-3 ${actual ? "max-h-[75vh] overflow-auto" : "overflow-x-auto"}`}
      >
        <div
          role="img"
          aria-label={title}
          aria-busy={svg === null}
          style={actual ? { width: natural } : undefined}
          className={`[&_svg]:h-auto ${actual ? "[&_svg]:w-full [&_svg]:max-w-none" : "flex justify-center [&_svg]:max-w-full"}`}
          // The SVG comes from mermaid's own renderer, in strict mode.
          dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
        />
      </div>
    </div>
  );
}

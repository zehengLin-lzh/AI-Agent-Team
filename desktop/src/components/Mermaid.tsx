import { useEffect, useId, useState } from "react";

/**
 * A Mermaid diagram, drawn as SVG. The library is large, so it is loaded only
 * when a diagram is first shown; and a diagram it cannot draw (the source is
 * written by a model) is shown as its source instead of an error.
 */
export function Mermaid({ source, title }: { source: string; title: string }) {
  const id = useId().replace(/[^\w-]/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setSvg(null);
    setFailed(false);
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

  if (failed) {
    return (
      <pre className="selectable overflow-x-auto rounded-md border border-line bg-code p-3 font-mono text-small leading-relaxed">
        {source}
      </pre>
    );
  }
  return (
    <div
      role="img"
      aria-label={title}
      aria-busy={svg === null}
      className="flex min-h-24 justify-center overflow-x-auto rounded-md border border-line bg-raised p-3 [&_svg]:h-auto [&_svg]:max-w-full"
      // The SVG comes from mermaid's own renderer, in strict mode.
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    />
  );
}

import { useRef } from "react";

/**
 * The line between two panes. Drag it, or focus it and use the arrow keys.
 * `grows` is the direction that makes the pane it belongs to wider.
 *
 * `shown` is how wide the pane is on screen. A window too narrow for the
 * saved widths draws a pane narrower than `value`; a drag then starts from
 * what is drawn, so the line follows the pointer at once, and it ends by
 * saving what is drawn, so the saved width is never one nobody saw.
 */
export function Resizer({
  label,
  value,
  limits,
  grows,
  onChange,
  shown,
  className = "",
}: {
  label: string;
  value: number;
  limits: readonly [number, number];
  grows: "left" | "right";
  onChange: (value: number) => void;
  shown?: () => number | undefined;
  className?: string;
}) {
  const start = useRef<{ x: number; value: number } | null>(null);
  const sign = grows === "right" ? 1 : -1;
  const drawn = () => {
    const width = shown?.();
    return width && width > 0 ? Math.round(width) : value;
  };
  const settle = () => {
    if (!start.current) return;
    start.current = null;
    document.documentElement.classList.remove("dragging-divider");
    const width = shown?.();
    if (width && width > 0 && Math.round(width) !== value) onChange(Math.round(width));
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={limits[0]}
      aria-valuemax={limits[1]}
      tabIndex={0}
      onPointerDown={(e) => {
        // Without this the browser starts selecting the text the pointer
        // passes over. Focus is part of what it would have done, so it is
        // given back: the arrow keys still work after a click.
        e.preventDefault();
        e.currentTarget.focus();
        document.documentElement.classList.add("dragging-divider");
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, value: drawn() };
      }}
      onPointerMove={(e) => {
        if (start.current) onChange(start.current.value + sign * (e.clientX - start.current.x));
      }}
      onPointerUp={settle}
      onPointerCancel={settle}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") onChange(drawn() + sign * 24);
        else if (e.key === "ArrowLeft") onChange(drawn() - sign * 24);
      }}
      className={`relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-line after:absolute after:inset-y-0 after:-left-1 after:w-2.5 hover:bg-accent active:bg-accent ${className}`}
    />
  );
}

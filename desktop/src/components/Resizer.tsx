import { useRef } from "react";

/**
 * The line between two panes. Drag it, or focus it and use the arrow keys.
 * `grows` is the direction that makes the pane it belongs to wider.
 */
export function Resizer({
  label,
  value,
  limits,
  grows,
  onChange,
  className = "",
}: {
  label: string;
  value: number;
  limits: readonly [number, number];
  grows: "left" | "right";
  onChange: (value: number) => void;
  className?: string;
}) {
  const start = useRef<{ x: number; value: number } | null>(null);
  const sign = grows === "right" ? 1 : -1;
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
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, value };
      }}
      onPointerMove={(e) => {
        if (start.current) onChange(start.current.value + sign * (e.clientX - start.current.x));
      }}
      onPointerUp={() => (start.current = null)}
      onPointerCancel={() => (start.current = null)}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") onChange(value + sign * 24);
        else if (e.key === "ArrowLeft") onChange(value - sign * 24);
      }}
      className={`relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-line after:absolute after:inset-y-0 after:-left-1 after:w-2.5 hover:bg-accent active:bg-accent ${className}`}
    />
  );
}

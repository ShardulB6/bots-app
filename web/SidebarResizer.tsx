import { useLayoutEffect, useRef, useState } from "react";

const MIN = 220;
const MAX = 480;
const DEFAULT = 288;
const clamp = (width: number) => Math.round(Math.min(MAX, Math.max(MIN, width)));

/** The sidebar's right edge. Owns its width, so dragging doesn't re-render the open chat. */
export function SidebarResizer() {
  const handle = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem("sidebar")) || DEFAULT));
  useLayoutEffect(() => {
    handle.current!.parentElement!.style.setProperty("--sidebar", width + "px");
    localStorage.setItem("sidebar", String(width));
  }, [width]);
  return (
    <div
      ref={handle}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={width}
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      className="absolute inset-y-0 -right-1 z-10 hidden w-2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 hover:after:bg-stone-400 focus-visible:after:bg-stone-500 active:after:bg-stone-500 md:block"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // Keeps the drag from selecting text.
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const el = e.currentTarget;
        if (el.hasPointerCapture(e.pointerId))
          setWidth(clamp(e.clientX - el.parentElement!.getBoundingClientRect().left));
      }}
      onDoubleClick={() => setWidth(DEFAULT)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
        if (!step) return;
        e.preventDefault();
        setWidth(clamp(width + step));
      }}
    />
  );
}

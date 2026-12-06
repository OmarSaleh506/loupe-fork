import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Anchored popover, kept inside the window as its content changes size. Closes on outside press and Escape. Without
 *  a `width` it takes its content's width (CSS bounds it), never narrower than the control that opened it. */
export function Popover({ at, onClose, children, align = "start", width, className }: { at: DOMRect; onClose: () => void; children: ReactNode; align?: "start" | "end"; width?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: at.bottom + 4, left: at.left });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      let left = align === "end" ? at.right - w : at.left;
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
      let top = at.bottom + 4;
      if (top + h > window.innerHeight - 8) top = Math.max(8, at.top - h - 4);
      setPos((p) => (p.top === top && p.left === left ? p : { top, left }));
    };
    place();
    // Choices that arrive later (a query's options) can widen or lengthen it.
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [at, align]);
  useEffect(() => {
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [onClose]);
  return createPortal(
    <div ref={ref} className={className ? `pop ${className}` : "pop"} style={{ ...pos, width, minWidth: width ? undefined : Math.max(200, at.width) }}>
      {children}
    </div>,
    document.body,
  );
}

/** One tooltip for the whole app: any element with data-tip gets one. */
export function TipLayer() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  useEffect(() => {
    let timer = 0;
    let current: Element | null = null;
    const over = (e: PointerEvent) => {
      const el = (e.target as Element).closest?.("[data-tip], .gc, .rl-c, .jtable td, .fval, .trunc");
      if (el === current) return;
      current = el;
      clearTimeout(timer);
      setTip(null);
      if (!el) return;
      timer = window.setTimeout(
        () => {
          // Truncated values get their full text, the way Finder does for long names.
          const text = el.getAttribute("data-tip") ?? truncatedText(el);
          if (!text) return;
          const r = el.getBoundingClientRect();
          setTip({ text, x: r.left, y: r.bottom + 6 });
        },
        el.hasAttribute("data-tip") ? 420 : 600,
      );
    };
    const hide = () => {
      clearTimeout(timer);
      current = null;
      setTip(null);
    };
    window.addEventListener("pointerover", over);
    window.addEventListener("pointerdown", hide);
    window.addEventListener("wheel", hide, { passive: true });
    return () => {
      window.removeEventListener("pointerover", over);
      window.removeEventListener("pointerdown", hide);
      window.removeEventListener("wheel", hide);
    };
  }, []);
  if (!tip || !tip.text) return null;
  const left = Math.min(tip.x, window.innerWidth - 380);
  const top = tip.y + 40 > window.innerHeight ? tip.y - 60 : tip.y;
  return (
    <div className="tip" style={{ left, top, whiteSpace: "pre-line" }} dir="auto">
      {tip.text}
    </div>
  );
}

function truncatedText(el: Element): string | null {
  const box = (el.firstElementChild as HTMLElement | null) ?? (el as HTMLElement);
  const clipped = (n: HTMLElement) => n.scrollWidth > n.clientWidth + 1;
  if (!clipped(box) && !clipped(el as HTMLElement)) return null;
  const text = (el as HTMLElement).innerText.trim();
  return text.length > 400 ? text.slice(0, 400) + "…" : text || null;
}

/** Popover state bound to the element that opened it. */
export function usePop() {
  const [at, setAt] = useState<DOMRect | null>(null);
  return {
    at,
    open: (e: { currentTarget: Element }) => setAt(e.currentTarget.getBoundingClientRect()),
    close: () => setAt(null),
  };
}

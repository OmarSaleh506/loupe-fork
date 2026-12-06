// One way to drag a divider or a resize handle. The press never reaches what lies around it: its default (focusing,
// starting a text selection) is prevented, so a code editor next to the handle keeps its caret, selection and focus.
// The pointer is captured, so the drag follows it outside the handle and the window; it ends on release, cancel or
// lost capture, whichever comes first, and always cleans up. While it lasts, `resizing-x|y` on <body> holds the cursor
// and suspends text selection (styles/inspector.css); moves are applied once per frame.
import type { PointerEvent as RPointerEvent } from "react";

export function startDrag(
  e: RPointerEvent<HTMLElement>,
  axis: "x" | "y",
  move: (ev: PointerEvent) => void,
  end?: () => void,
) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const el = e.currentTarget;
  const id = e.pointerId;
  el.setPointerCapture(id);
  const cls = `resizing-${axis}`;
  document.body.classList.add(cls);
  let frame = 0;
  let last: PointerEvent | null = null;
  const flush = () => {
    frame = 0;
    if (last) move(last);
    last = null;
  };
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    ev.preventDefault();
    last = ev;
    if (!frame) frame = requestAnimationFrame(flush);
  };
  const done = (ev: Event) => {
    if ("pointerId" in ev && (ev as PointerEvent).pointerId !== id) return;
    cancelAnimationFrame(frame);
    if (ev.type === "pointerup") flush();
    el.removeEventListener("pointermove", onMove);
    for (const t of ["pointerup", "pointercancel", "lostpointercapture"])
      el.removeEventListener(t, done);
    window.removeEventListener("blur", done);
    if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    document.body.classList.remove(cls);
    end?.();
  };
  el.addEventListener("pointermove", onMove);
  for (const t of ["pointerup", "pointercancel", "lostpointercapture"])
    el.addEventListener(t, done);
  window.addEventListener("blur", done);
}

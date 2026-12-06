// The status bar has three parts: the connection (App), what the page in front shows (its view fills it), and the
// keys that work right now (the view, or the grid that has the keyboard, fills it; App's workspace keys otherwise).
// Views render into them through a portal, so the numbers stay next to the code that knows them.
import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Slot = "context" | "keys";
const els: Record<Slot, HTMLElement | null> = { context: null, keys: null };
const subs = new Set<() => void>();
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));

/** A slot's place in the status bar, set by the bar's ref. Plain functions made once, so a re-render of the bar does not
 *  detach and re-attach its slots (each time would re-render every view that fills them). */
const attach = (slot: Slot) => (el: HTMLElement | null) => {
  if (els[slot] === el) return;
  els[slot] = el;
  subs.forEach((f) => f());
};
const refs: Record<Slot, (el: HTMLElement | null) => void> = { context: attach("context"), keys: attach("keys") };
export const slotRef = (slot: Slot) => refs[slot];

/** Content for a slot of the status bar; nothing while there is no status bar. */
export function StatusSlot({ slot, children }: { slot: Slot; children: ReactNode }) {
  const el = useSyncExternalStore(subscribe, () => els[slot]);
  return el ? createPortal(children, el) : null;
}

/** One key and what it does. `off`: shown dimmed, with why on hover, when the key does something else here. `minor`:
 *  the first to go when the window narrows. */
export function Key({ k, children, tip, off, minor }: { k: string; children: ReactNode; tip?: string; off?: boolean; minor?: boolean }) {
  return (
    <span className={`st-hint${off ? " off" : ""}${minor ? " minor" : ""}`} data-tip={tip}>
      <kbd>{k}</kbd> {children}
    </span>
  );
}

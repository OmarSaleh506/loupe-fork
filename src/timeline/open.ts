// Opening a timeline, kept apart from its view (which loads on first use, see lazy.tsx): the record inspector and
// page bookkeeping need only this.
import { api } from "../data/api";
import { PAGE_CLOSED, useStore, type Loc } from "../store";
import { forget, timelineKey } from "./run";

/** Timelines asked for by a click (they start at once); a page restored after a restart waits for Reconstruct. */
export const requested = new Set<string>();

/** Open (or bring forward) the timeline of a record of the active tab, and start reading it. */
export function openTimeline(table: string, pk: string) {
  const s = useStore.getState();
  const cur = s.history[s.cursor];
  requested.add(timelineKey(s.active, cur.db, table, pk));
  s.openPage({ ws: "timeline", table, pk });
}

// A closed page takes its timeline with it (unless another page shows the same record).
window.addEventListener(PAGE_CLOSED, (e) => {
  const l = (e as CustomEvent<Loc>).detail;
  if (l.ws !== "timeline" || l.pk == null) return;
  const s = useStore.getState();
  const still = s.pages.some((p) => {
    const w = p.id === s.page ? s : p.work;
    const x = w?.history[w.cursor];
    return x?.ws === "timeline" && x.table === l.table && x.pk === l.pk && x.db === l.db;
  });
  if (!still) forget(timelineKey(l.conn, l.db, l.table, l.pk), (rid) => api.cancel(rid));
});

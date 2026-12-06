// Pinned tables: per connection and database, in the order the person arranged them, kept in localStorage. A pin names
// a table by schema and name (not its id, which joins them with a dot that either may contain), so it survives a
// refresh of the catalog and comes back if the table does after being renamed or dropped.
import { create } from "zustand";

export interface Pin {
  schema: string;
  name: string;
}

const KEY = "loupe.pins.v1";

function read(): Record<string, Pin[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const out: Record<string, Pin[]> = {};
    for (const [k, v] of Object.entries(raw)) if (Array.isArray(v)) out[k] = v.filter((p): p is Pin => typeof p?.schema === "string" && typeof p?.name === "string");
    return out;
  } catch {
    return {};
  }
}

export const usePins = create<Record<string, Pin[]>>(read);

/** Pins are kept per connection and database. */
export const pinKey = (conn: string, db: string) => `${conn}/${db}`;
export const samePin = (a: Pin, b: Pin) => a.schema === b.schema && a.name === b.name;

function save(key: string, pins: Pin[]) {
  usePins.setState((s) => {
    const next = { ...s, [key]: pins };
    if (!pins.length) delete next[key];
    return next;
  }, true);
  localStorage.setItem(KEY, JSON.stringify(usePins.getState()));
}

export const isPinned = (key: string, p: Pin) => (usePins.getState()[key] ?? []).some((x) => samePin(x, p));

export function togglePin(key: string, p: Pin) {
  const cur = usePins.getState()[key] ?? [];
  save(key, cur.some((x) => samePin(x, p)) ? cur.filter((x) => !samePin(x, p)) : [...cur, { schema: p.schema, name: p.name }]);
}

/** Moves the pin at `from` to `to` (indexes into the current list). */
export function movePin(key: string, from: number, to: number) {
  const cur = [...(usePins.getState()[key] ?? [])];
  if (from === to || from < 0 || from >= cur.length) return;
  const [p] = cur.splice(from, 1);
  cur.splice(Math.max(0, Math.min(cur.length, to)), 0, p);
  save(key, cur);
}

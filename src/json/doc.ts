import { KEY, type Row, type Table } from "../data/model";
import { useStore, type DocRef } from "../store";

/** `resultTable().id`: rows of a SQL result have no table identity, so a document opened from one is kept by value. */
export const RESULT = "result";

const held = new Map<string, { value: unknown; label: string }>();
let seq = 0;

/** The value behind a DocRef that points into a SQL result; undefined once it has been forgotten (the 60 most recent are kept). */
export const heldDoc = (ref: DocRef) => (ref.table === RESULT ? held.get(ref.pk) : undefined);

function refOf(t: Table, row: Row, col: string): DocRef {
  if (t.id !== RESULT) return { table: t.id, pk: String(row[KEY]), col };
  const id = `r${++seq}`;
  const n = Number(String(row[KEY]).slice(1)); // result rows are keyed "#<position>"
  held.set(id, { value: row[col], label: Number.isFinite(n) ? `row ${n + 1}` : "row" });
  if (held.size > 60) held.delete(held.keys().next().value!);
  return { table: RESULT, pk: id, col };
}

/** Open a JSON cell in the focused view, an overlay that leaves the workspace underneath as it was. `compareWith`: another row of the same table, same column. */
export function openJson(t: Table, row: Row, col: string, compareWith?: Row) {
  useStore.getState().go({ doc: refOf(t, row, col), path: [], compare: compareWith ? refOf(t, compareWith, col) : null });
}

export const closeJson = () => useStore.getState().go({ doc: null, path: [], compare: null });

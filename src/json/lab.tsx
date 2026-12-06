import { createContext, useContext, type ReactNode } from "react";
import type { Engine, Table } from "../data/model";
import { appendCondition } from "../browse/FilterBar";
import { useStore } from "../store";
import { categoryKey, fieldsOf, getAt, isObj, isRecordArray, timeKey, type FieldStat, type Json, type Path, type Seg } from "../lib/json";
import { hue } from "../lib/format";

export interface Lab {
  doc: unknown;
  col: string;
  /** Null for a cell of a SQL result: it has no table to filter, query or compare. */
  table: Table | null;
  type: string; // the column's declared type, e.g. jsonb
  pk: string;
  engine: Engine;
  path: Path;
  nav: (path: Path, mode?: "push" | "replace") => void;
  query: string;
  flash: string | null; // JSON-encoded path to pulse after a jump
}
export const LabCtx = createContext<Lab>(null!);
export const useLab = () => useContext(LabCtx);
export const pkey = (p: Path) => JSON.stringify(p);

const LABEL_KEYS = ["type", "event", "code", "status", "name", "title", "description", "sku", "kind", "id", "seq", "question_id"];

/** What a person would call this array item: its type, code, or name. */
export function itemLabel(v: unknown): string | null {
  if (!isObj(v)) return null;
  for (const k of LABEL_KEYS) if (typeof v[k] === "string" || typeof v[k] === "number") return String(v[k]);
  return null;
}

/** Categories cycle through six muted tones defined by the theme; the same value keeps its tone. */
export function catColor(v: string) {
  return `var(--cat-${(hue(v) % 6) + 1})`;
}

/** Plain text with the search match marked. */
export function highlight(text: string, query: string): ReactNode {
  const q = query.trim().toLowerCase();
  const i = q ? text.toLowerCase().indexOf(q) : -1;
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

/** Highlights search matches inside plain text. */
export function Hl({ text, className }: { text: string; className?: string }) {
  const { query } = useLab();
  return <span className={className}>{highlight(text, query)}</span>;
}

/** Show the rows of `t` whose JSON satisfies `cond`, leaving any open JSON view. */
export function filterRows(t: Table, pk: string | null, cond: string) {
  appendCondition(t.id, cond);
  useStore.getState().go({ ws: "browse", table: t.id, pk, doc: null, path: [], compare: null });
}

/**
 * Cross-references between sibling arrays, discovered from naming alone:
 * flags[].event_seq points at events[].seq, so an event can show the flags raised against it.
 */
export function backrefs(parent: unknown, arrayKey: Seg): Map<unknown, { path: Path; label: string }[]> {
  const out = new Map<unknown, { path: Path; label: string }[]>();
  if (!isObj(parent) || typeof arrayKey !== "string") return out;
  const arr = parent[arrayKey];
  if (!isRecordArray(arr)) return out;
  const singular = arrayKey.replace(/ies$/, "y").replace(/s$/, "");
  const idKey = ["seq", "id", "key", "number"].find((k) => arr.every((x) => x[k] != null));
  if (!idKey) return out;
  const fk = `${singular}_${idKey}`;
  for (const [k, other] of Object.entries(parent)) {
    if (k === arrayKey || !isRecordArray(other)) continue;
    other.forEach((o, i) => {
      if (o[fk] == null) return;
      const list = out.get(o[fk]) ?? [];
      list.push({ path: [k, i], label: itemLabel(o) ?? `${k}[${i}]` });
      out.set(o[fk], list);
    });
  }
  return out;
}

export interface CollectionInfo {
  arr: Record<string, Json>[];
  time: string | null;
  cat: string | null;
  fields: FieldStat[];
  idKey: string | null;
}
export function collectionInfo(arr: unknown): CollectionInfo | null {
  if (!isRecordArray(arr)) return null;
  const fields = fieldsOf(arr);
  return { arr, time: timeKey(arr), cat: categoryKey(arr), fields, idKey: ["seq", "id", "key"].find((k) => arr.every((x) => x[k] != null)) ?? null };
}

/** Map a shape pattern to a concrete path, staying on the array item you are already looking at. */
export function concrete(doc: unknown, pattern: (Seg | "[]")[], cur: Path, fallback: Path): Path {
  const out: Path = [];
  for (let i = 0; i < pattern.length; i++) {
    const s = pattern[i];
    if (s !== "[]") {
      out.push(s);
      continue;
    }
    const same = cur.length > i && typeof cur[i] === "number" && pkey(cur.slice(0, i)) === pkey(out);
    out.push(same ? (cur[i] as number) : 0);
  }
  return getAt(doc, out) !== undefined ? out : fallback;
}

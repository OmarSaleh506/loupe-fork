import { useEffect, useMemo, useRef, useState } from "react";
import { CaretRight, Table as TableIcon } from "@phosphor-icons/react";
import { getAt, isContainer, isObj, isRecordArray, kindOf, numText, pathText, size, type Json, type Path, type Seg } from "../lib/json";
import { useStore } from "../store";
import { Peek, Scalar } from "../ui/Value";
import { collectionInfo, Hl, pkey, useLab } from "./lab";

/* Tree ---------------------------------------------------------------------- */
export function TreeView() {
  const { doc, path, nav } = useLab();
  const [open, setOpen] = useState<Set<string>>(() => new Set([pkey([])]));
  useEffect(() => {
    setOpen((o) => {
      const n = new Set(o);
      for (let i = 0; i <= path.length; i++) n.add(pkey(path.slice(0, i)));
      return n;
    });
  }, [path]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector(".tr.cur")?.scrollIntoView({ block: "nearest" });
  }, [path]);

  const toggleAll = (v: unknown, p: Path, on: boolean) => {
    const n = new Set(open);
    const walk = (x: unknown, q: Path) => {
      if (!isContainer(x)) return;
      on ? n.add(pkey(q)) : n.delete(pkey(q));
      for (const [k, c] of Object.entries(x)) walk(c, [...q, Array.isArray(x) ? Number(k) : k]);
    };
    walk(v, p);
    setOpen(n);
  };

  const rows: React.ReactNode[] = [];
  const walk = (k: Seg | null, v: unknown, p: Path, depth: number) => {
    const container = isContainer(v);
    const isOpen = open.has(pkey(p));
    const cur = pkey(p) === pkey(path);
    rows.push(
      <div
        key={pkey(p)}
        className={`tr ${cur ? "cur" : ""}`}
        style={{ ["--d" as string]: depth }}
        onClick={(e) => {
          if (container && e.altKey) toggleAll(v, p, !isOpen);
          else if (container) setOpen((o) => (o.has(pkey(p)) ? (o.delete(pkey(p)), new Set(o)) : new Set(o).add(pkey(p))));
          nav(p, "replace");
        }}
      >
        <span className="tr-guides" />
        <span className="tr-car">{container && <CaretRight size={9} weight="bold" style={{ transform: isOpen ? "rotate(90deg)" : "none" }} />}</span>
        {k !== null && (typeof k === "number" ? <span className="kidx">{k}</span> : <Hl text={k} className="kname" />)}
        {k === null && <span className="kname dim">$</span>}
        {container ? (
          <span className="tr-sum">
            <span className="mono n">{Array.isArray(v) ? `[${v.length}]` : `{${size(v)}}`}</span>
            {!isOpen && <Peek v={v} max={4} />}
          </span>
        ) : (
          <span className="tr-val">
            <Scalar v={v} />
          </span>
        )}
      </div>,
    );
    if (container && isOpen) for (const [ck, cv] of Object.entries(v as object)) walk(Array.isArray(v) ? Number(ck) : ck, cv, [...p, Array.isArray(v) ? Number(ck) : ck], depth + 1);
  };
  walk(null, doc, [], 0);
  return (
    <div className="tree" ref={ref}>
      <div className="view-hint dim">Click to expand · ⌥ click to expand everything below</div>
      {rows}
    </div>
  );
}

/* Raw ----------------------------------------------------------------------- */
type Tok = { t: "key" | "str" | "num" | "bool" | "null" | "p"; s: string };
type Line = { toks: Tok[]; depth: number; path: Path };

function print(v: unknown): { lines: Line[]; ranges: Map<string, [number, number]> } {
  const lines: Line[] = [];
  const ranges = new Map<string, [number, number]>();
  const scalar = (x: unknown): Tok => (x === null ? { t: "null", s: "null" } : typeof x === "string" ? { t: "str", s: JSON.stringify(x) } : kindOf(x) === "number" ? { t: "num", s: numText(x) } : { t: "bool", s: String(x) });
  const walk = (x: unknown, p: Path, depth: number, key: Tok[] | null, comma: boolean) => {
    const start = lines.length;
    const pre = key ?? [];
    const end = comma ? [{ t: "p" as const, s: "," }] : [];
    if (isContainer(x)) {
      const arr = Array.isArray(x);
      const entries = Object.entries(x);
      if (!entries.length) lines.push({ toks: [...pre, { t: "p", s: arr ? "[]" : "{}" }, ...end], depth, path: p });
      else {
        lines.push({ toks: [...pre, { t: "p", s: arr ? "[" : "{" }], depth, path: p });
        entries.forEach(([k, c], i) => {
          const seg = arr ? Number(k) : k;
          walk(c, [...p, seg], depth + 1, arr ? null : [{ t: "key", s: JSON.stringify(k) }, { t: "p", s: ": " }], i < entries.length - 1);
        });
        lines.push({ toks: [{ t: "p", s: arr ? "]" : "}" }, ...end], depth, path: p });
      }
    } else lines.push({ toks: [...pre, scalar(x), ...end], depth, path: p });
    ranges.set(pkey(p), [start, lines.length - 1]);
  };
  walk(v, [], 0, null, false);
  return { lines, ranges };
}

export function RawView() {
  const { doc, path, nav, query } = useLab();
  const { lines, ranges } = useMemo(() => print(doc), [doc]);
  const [a, b] = ranges.get(pkey(path)) ?? [0, 0];
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current?.children[a + 1] as HTMLElement | undefined;
    if (el && a > 0) el.scrollIntoView({ block: "start" });
  }, [a]);
  const q = query.trim().toLowerCase();
  return (
    <div className="raw" ref={ref}>
      <div className="view-hint dim">
        {lines.length} lines · selection follows the focused path · click a line to focus it
      </div>
      {lines.map((l, i) => (
        <div key={i} className={`rl ${path.length && i >= a && i <= b ? "in" : ""} ${i === a && path.length ? "first" : ""}`} onClick={() => nav(l.path, "replace")}>
          <span className="ln">{i + 1}</span>
          <span className="code" style={{ paddingLeft: l.depth * 16 }}>
            {l.toks.map((t, k) => (
              <span key={k} className={`tk-${t.t}`}>
                {q && t.t !== "p" && t.s.toLowerCase().includes(q) ? <mark>{t.s}</mark> : t.s}
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

/* Table ---------------------------------------------------------------------- */
function tabularArrays(v: unknown, base: Path, depth = 0, out: { path: Path; rows: number; cols: number }[] = []) {
  if (depth > 5 || !isContainer(v)) return out;
  if (isRecordArray(v)) out.push({ path: base, rows: v.length, cols: collectionInfo(v)!.fields.length });
  for (const [k, c] of Object.entries(v)) if (!isRecordArray(v) || depth < 1) tabularArrays(c, [...base, Array.isArray(v) ? Number(k) : k], depth + 1, out);
  return out;
}

export function TableView() {
  const { doc, path, nav } = useLab();
  const set = useStore((s) => s.set);
  const v = getAt(doc, path);
  const info = collectionInfo(v);
  if (!info) {
    const here = tabularArrays(v, path).slice(0, 12);
    const anywhere = here.length ? [] : tabularArrays(doc, []).slice(0, 12);
    const list = here.length ? here : anywhere;
    return (
      <div className="table-pick">
        <TableIcon size={22} className="dim" />
        <div className="tp-title">{kindOf(v) === "array" ? "These items are not records" : "This node is not a collection"}</div>
        <div className="dim">{list.length ? (here.length ? "Collections of records inside it:" : "Collections of records elsewhere in this document:") : "This document has no arrays of objects."}</div>
        <div className="tp-list">
          {list.map((x) => (
            <button key={pkey(x.path)} className="tp-item" onClick={() => nav(x.path)}>
              <span className="mono">{pathText(x.path)}</span>
              <span className="dim mono">
                {x.rows} × {x.cols}
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }
  // Flatten one level of nested objects so sparse sub-fields become visible columns.
  const cols: { key: string; sub?: string; present: number }[] = [];
  for (const f of info.fields) {
    const objs = info.arr.map((x) => x[f.key]).filter(isObj) as Record<string, Json>[];
    if (objs.length && objs.length >= f.present * 0.8) {
      const subs: string[] = [];
      for (const o of objs) for (const k of Object.keys(o)) if (!subs.includes(k)) subs.push(k);
      for (const s of subs) cols.push({ key: f.key, sub: s, present: info.arr.filter((x) => isObj(x[f.key]) && s in (x[f.key] as object)).length });
    } else cols.push({ key: f.key, present: f.present });
  }
  const n = info.arr.length;
  return (
    <div className="jtable">
      <table>
        <thead>
          <tr>
            <th className="ix">#</th>
            {cols.map((c) => (
              <th key={c.key + (c.sub ?? "")} data-tip={`${c.sub ? `${c.key}.${c.sub}` : c.key}\npresent in ${c.present} of ${n}`}>
                {c.sub ? (
                  <>
                    <span className="dim">{c.key}.</span>
                    <Hl text={c.sub} />
                  </>
                ) : (
                  <Hl text={c.key} />
                )}
                <i className="pres" style={{ width: `${(c.present / n) * 100}%` }} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {info.arr.map((x, i) => (
            <tr key={i} onClick={() => (nav([...path, i]), set({ jsonView: "inspect" }))}>
              <td className="ix">{i}</td>
              {cols.map((c) => {
                const holder = c.sub ? (isObj(x[c.key]) ? (x[c.key] as Record<string, Json>) : null) : x;
                const k = c.sub ?? c.key;
                const has = holder && k in holder;
                const val = has ? holder![k] : undefined;
                return <td key={c.key + (c.sub ?? "")} className={has ? "" : "absent"}>{has ? isContainer(val) ? <Peek v={val} max={2} /> : <Scalar v={val} /> : null}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

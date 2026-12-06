import { useMemo, useState } from "react";
import { CaretRight, ArrowRight } from "@phosphor-icons/react";
import { KEY, shortId, titleOf, type Row, type Table } from "../data/model";
import { loadedRows } from "../browse/usePages";
import { changesOf, isContainer, kindOf, pathText, semOf, size, type DiffNode } from "../lib/json";
import { duration, timeParts } from "../lib/format";
import { recordOf, useDb, useStore, type DocRef } from "../store";
import { Popover } from "../ui/Popover";
import { Peek, Scalar } from "../ui/Value";
import { itemLabel, pkey } from "./lab";

function Delta({ a, b }: { a: unknown; b: unknown }) {
  const ka = kindOf(a);
  const kb = kindOf(b);
  if (ka !== kb) return <span className="delta type">{ka} → {kb}</span>;
  // Exact numbers (beyond a double) get no arithmetic delta: a rounded difference would be wrong.
  if (typeof a === "number" && typeof b === "number") {
    const d = Math.round((b - a) * 1e6) / 1e6;
    return <span className={`delta ${d > 0 ? "up" : "down"}`}>{d > 0 ? "+" : ""}{d}</span>;
  }
  if (semOf(a) === "time" && semOf(b) === "time") {
    const d = timeParts(b as string)!.ms - timeParts(a as string)!.ms;
    return <span className="delta">{d >= 0 ? "+" : "−"}{duration(d)}</span>;
  }
  return null;
}

function Val({ v }: { v: unknown }) {
  return isContainer(v) ? <Peek v={v} max={4} /> : <Scalar v={v} />;
}

function Expandable({ v }: { v: unknown }) {
  const [open, setOpen] = useState(false);
  if (!isContainer(v)) return <Scalar v={v} wrap />;
  return (
    <span className="exp">
      <button className="exp-t" onClick={() => setOpen(!open)}>
        <CaretRight size={8} weight="bold" style={{ transform: open ? "rotate(90deg)" : "none" }} />
        <Peek v={v} max={4} />
      </button>
      {open && <pre className="exp-body mono">{JSON.stringify(v, null, 2)}</pre>}
    </span>
  );
}

function keyLabel(n: DiffNode) {
  if (typeof n.key !== "number") return <span className="kname">{n.key}</span>;
  const label = itemLabel(n.b ?? n.a);
  return (
    <>
      <span className="kidx">[{n.key}]</span>
      {label && <span className="ilabel">{label}</span>}
    </>
  );
}

function Node({ n, showSame, flash }: { n: DiffNode; showSame: boolean; flash: string | null }) {
  const [open, setOpen] = useState(true);
  const id = pkey(n.path);
  const moved = n.moved && <span className="moved">moved {n.moved[0]} → {n.moved[1]}</span>;
  if (n.kind === "nested") {
    return (
      <div className={`dn nested ${flash === id ? "flash" : ""}`} data-path={id}>
        <button className="dn-head" onClick={() => setOpen(!open)}>
          <CaretRight size={9} weight="bold" style={{ transform: open ? "rotate(90deg)" : "none" }} className="dim" />
          {keyLabel(n)}
          <span className="mono dim">{Array.isArray(n.b) ? `[${(n.b as unknown[]).length}]` : "{}"}</span>
          <span className="counts">
            {n.count.added > 0 && <span className="c-add">+{n.count.added}</span>}
            {n.count.removed > 0 && <span className="c-rem">−{n.count.removed}</span>}
            {n.count.changed > 0 && <span className="c-chg">~{n.count.changed}</span>}
          </span>
          {moved}
        </button>
        {open && (
          <div className="dn-kids">
            <Children nodes={n.children ?? []} showSame={showSame} flash={flash} />
          </div>
        )}
      </div>
    );
  }
  if (n.kind === "same")
    return (
      <div className={`dn same ${flash === id ? "flash" : ""}`} data-path={id}>
        <span className="dn-k">{keyLabel(n)}</span>
        <span className="dn-v">
          <Val v={n.b} />
        </span>
        {moved}
      </div>
    );
  if (n.kind === "changed")
    return (
      <div className={`dn changed ${flash === id ? "flash" : ""}`} data-path={id}>
        <span className="gutter-mark">~</span>
        <span className="dn-k">{keyLabel(n)}</span>
        <span className="dn-v">
          <span className="old">
            <Val v={n.a} />
          </span>
          <ArrowRight size={11} weight="bold" className="dim" />
          <span className="new">
            <Val v={n.b} />
          </span>
          <Delta a={n.a} b={n.b} />
        </span>
      </div>
    );
  const added = n.kind === "added";
  return (
    <div className={`dn ${n.kind} ${flash === id ? "flash" : ""}`} data-path={id}>
      <span className="gutter-mark">{added ? "+" : "−"}</span>
      <span className="dn-k">{keyLabel(n)}</span>
      <span className="dn-v">
        <Expandable v={added ? n.b : n.a} />
      </span>
    </div>
  );
}

/** Unchanged neighbours fold into one quiet line so the change is what you see. */
function Children({ nodes, showSame, flash }: { nodes: DiffNode[]; showSame: boolean; flash: string | null }) {
  const [unfolded, setUnfolded] = useState<Set<number>>(new Set());
  const out: React.ReactNode[] = [];
  let run: DiffNode[] = [];
  let runStart = 0;
  const flush = (i: number) => {
    if (!run.length) return;
    if (showSame || unfolded.has(runStart) || run.length === 1) for (const n of run) out.push(<Node key={pkey(n.path)} n={n} showSame={showSame} flash={flash} />);
    else {
      const start = runStart;
      const keys = run.map((n) => (typeof n.key === "number" ? `[${n.key}]` : n.key));
      out.push(
        <button key={`fold${i}`} className="fold" onClick={() => setUnfolded((u) => new Set(u).add(start))}>
          <span className="fold-line" />
          {run.length} unchanged
          <span className="fold-keys mono">{keys.slice(0, 5).join(", ")}{keys.length > 5 ? " …" : ""}</span>
        </button>,
      );
    }
    run = [];
  };
  nodes.forEach((n, i) => {
    if (n.kind === "same" && !n.moved) {
      if (!run.length) runStart = i;
      run.push(n);
    } else {
      flush(i);
      out.push(<Node key={pkey(n.path) + n.kind} n={n} showSame={showSame} flash={flash} />);
    }
  });
  flush(nodes.length);
  return <>{out}</>;
}

export function DiffView({ d, showSame, flash }: { d: DiffNode; showSame: boolean; flash: string | null }) {
  if (d.kind === "same")
    return (
      <div className="diff">
        <div className="diff-same">
          <div className="tp-title">Identical</div>
          <div className="dim">Both documents have the same structure and values.</div>
        </div>
      </div>
    );
  if (d.kind !== "nested")
    return (
      <div className="diff">
        <Node n={d} showSame={showSame} flash={flash} />
      </div>
    );
  return (
    <div className="diff">
      <Children nodes={d.children ?? []} showSame={showSame} flash={flash} />
    </div>
  );
}

export function ChangeIndex({ d, onPick }: { d: DiffNode; onPick: (path: string) => void }) {
  const list = useMemo(() => changesOf(d), [d]);
  return (
    <div className="chg-index">
      {list.map((c) => (
        <button key={pkey(c.path) + c.kind} className={`ci ${c.kind}`} onClick={() => onPick(pkey(c.path))}>
          <span className="ci-mark">{c.kind === "added" ? "+" : c.kind === "removed" ? "−" : c.kind === "changed" ? "~" : "↕"}</span>
          <span className="ci-path mono">{pathText(c.path)}</span>
        </button>
      ))}
    </div>
  );
}

/** What a document can be compared with: the marked rows, its own other JSON columns, then rows already loaded. */
export function ComparePicker({ doc, t, row, at, onPick, onClose }: { doc: DocRef; t: Table; row: Row; at: DOMRect; onPick: (d: DocRef) => void; onClose: () => void }) {
  const { db, conn } = useDb();
  const marks = useStore((s) => s.marks);
  const otherCols = t.columns.filter((c) => c.kind === "json" && c.name !== doc.col && row[c.name] != null);
  const marked = marks.filter((k) => k !== doc.pk).map((k) => ({ k, r: recordOf(conn.id, db, t.id, k)?.row })).filter((m) => !m.r || m.r[doc.col] != null);
  // Rows that share a parent with this one come first. Only rows already loaded are offered.
  const fk = t.columns.find((c) => c.fk);
  const peers = loadedRows(conn.id, t.id).filter((r) => r[KEY] !== doc.pk && r[doc.col] != null && !marks.includes(String(r[KEY])));
  peers.sort((a, b) => Number(fk ? b[fk.name] === row[fk.name] : 0) - Number(fk ? a[fk.name] === row[fk.name] : 0));
  const idOf = (r: Row) => shortId(t.pk.length === 1 ? r[t.pk[0]] : r[KEY]);
  return (
    <Popover at={at} onClose={onClose} width={360} align="end">
      {marked.length > 0 && (
        <>
          <div className="head label">Marked rows</div>
          {marked.map(({ k, r }) => (
            <button key={k} className="item" onClick={() => onPick({ ...doc, pk: k })}>
              <span className="grow">{r ? titleOf(t, r) : "Marked row"}</span>
              <span className="dim mono">{r ? idOf(r) : shortId(k)}</span>
            </button>
          ))}
          <hr />
        </>
      )}
      {otherCols.length > 0 && (
        <>
          <div className="head label">Same record</div>
          {otherCols.map((c) => (
            <button key={c.name} className="item" onClick={() => onPick({ ...doc, col: c.name })}>
              <span className="grow">
                <span className="mono">{doc.col}</span> <span className="dim">against</span> <span className="mono">{c.name}</span>
              </span>
              <span className="dim mono">{size(row[c.name])} keys</span>
            </button>
          ))}
          <hr />
        </>
      )}
      <div className="head label">{doc.col} of another loaded row</div>
      {!peers.length && <div className="head dim">Load rows of {t.name} in Browse to compare against them.</div>}
      {peers.slice(0, 14).map((r) => (
        <button key={String(r[KEY])} className="item" onClick={() => onPick({ ...doc, pk: String(r[KEY]) })}>
          <span className="grow">{titleOf(t, r)}</span>
          {fk && r[fk.name] === row[fk.name] && <span className="dim" style={{ fontSize: 11 }}>same {fk.name.replace(/_id$/, "")}</span>}
          <span className="dim mono">{idOf(r)}</span>
        </button>
      ))}
    </Popover>
  );
}

// Small pictures of how an operation works: rows as cells, the work as the accent. Drawn with the theme's inks.
import type { Diagram } from "./explain";

const W = 176;
const H = 60;
const row = (x: number, y: number, on: boolean, k: string | number) => <rect key={k} x={x} y={y} width={14} height={8} rx={1.5} className={on ? "dg-on" : "dg-row"} />;

const CAPTION: Record<Diagram, string> = {
  scan: "Every row is read, one after another; the filter keeps some.",
  lookup: "The index points straight at the matching rows.",
  bitmap: "The index marks pages; then those pages are read in order.",
  nested: "For each row on the left, the right side runs again.",
  hash: "One side becomes a hash table; the other side looks rows up in it.",
  merge: "Two sorted inputs are walked together, pairing equal keys.",
  sort: "All rows are collected, then put in order.",
  aggregate: "Many rows become one row per group.",
  limit: "Rows stop once there are enough.",
  store: "Rows are kept, so they can be read again cheaply.",
};

function Picture({ kind }: { kind: Diagram }) {
  switch (kind) {
    case "scan":
      return (
        <>
          {Array.from({ length: 10 }, (_, i) => row(8 + i * 16, 14, i === 3 || i === 7, i))}
          <path d="M8 34 H164" className="dg-arrow" markerEnd="url(#dg-head)" />
        </>
      );
    case "lookup":
      return (
        <>
          <path d="M22 8 L12 24 M22 8 L32 24 M32 24 L26 40 M32 24 L38 40" className="dg-line" />
          <circle cx={22} cy={8} r={3} className="dg-node" />
          <circle cx={12} cy={24} r={3} className="dg-node" />
          <circle cx={32} cy={24} r={3} className="dg-node" />
          <circle cx={38} cy={40} r={3} className="dg-hot" />
          <path d="M44 40 C 80 40, 90 30, 112 26" className="dg-arrow" markerEnd="url(#dg-head)" />
          {Array.from({ length: 4 }, (_, i) => row(118 + (i % 2) * 18, 12 + Math.floor(i / 2) * 14, i === 1, i))}
        </>
      );
    case "bitmap":
      return (
        <>
          {Array.from({ length: 8 }, (_, i) => <rect key={`b${i}`} x={8 + i * 10} y={10} width={8} height={8} rx={1} className={[1, 2, 5].includes(i) ? "dg-hot-fill" : "dg-row"} />)}
          <path d="M90 14 H104" className="dg-arrow" markerEnd="url(#dg-head)" />
          {Array.from({ length: 8 }, (_, i) => <rect key={`p${i}`} x={110 + (i % 4) * 15} y={8 + Math.floor(i / 4) * 20} width={12} height={14} rx={1.5} className={[1, 2, 5].includes(i) ? "dg-on" : "dg-row"} />)}
          <text x={8} y={36} className="dg-text">bitmap of pages</text>
        </>
      );
    case "nested":
      return (
        <>
          {Array.from({ length: 4 }, (_, i) => row(8, 6 + i * 13, i === 1, `o${i}`))}
          {Array.from({ length: 4 }, (_, i) => (
            <path key={`l${i}`} d={`M26 ${10 + i * 13} C 70 ${10 + i * 13}, 90 30, 128 30`} className={i === 1 ? "dg-arrow" : "dg-line"} />
          ))}
          <rect x={132} y={18} width={36} height={24} rx={3} className="dg-box" />
          <text x={150} y={33} textAnchor="middle" className="dg-text">inner</text>
        </>
      );
    case "hash":
      return (
        <>
          {Array.from({ length: 3 }, (_, i) => row(8, 8 + i * 13, false, `b${i}`))}
          <path d="M26 21 H48" className="dg-line" markerEnd="url(#dg-head)" />
          {Array.from({ length: 4 }, (_, i) => <rect key={`h${i}`} x={56 + i * 14} y={12} width={11} height={18} rx={2} className={i === 2 ? "dg-hot-fill" : "dg-box"} />)}
          {Array.from({ length: 3 }, (_, i) => row(150, 8 + i * 13, i === 1, `p${i}`))}
          <path d="M148 34 C 130 40, 110 38, 92 31" className="dg-arrow" markerEnd="url(#dg-head)" />
          <text x={78} y={48} textAnchor="middle" className="dg-text">hash table</text>
        </>
      );
    case "merge":
      return (
        <>
          {Array.from({ length: 4 }, (_, i) => row(30, 6 + i * 13, i === 2, `a${i}`))}
          {Array.from({ length: 4 }, (_, i) => row(132, 6 + i * 13, i === 2, `b${i}`))}
          {Array.from({ length: 4 }, (_, i) => <path key={`m${i}`} d={`M46 ${10 + i * 13} H130`} className={i === 2 ? "dg-arrow" : "dg-line"} />)}
          <text x={8} y={36} className="dg-text">1→</text>
        </>
      );
    case "sort":
      return (
        <>
          {[30, 12, 40, 22, 6].map((h, i) => <rect key={`u${i}`} x={8 + i * 12} y={50 - h} width={8} height={h} rx={1} className="dg-row" />)}
          <path d="M72 30 H96" className="dg-arrow" markerEnd="url(#dg-head)" />
          {[6, 12, 22, 30, 40].map((h, i) => <rect key={`s${i}`} x={106 + i * 12} y={50 - h} width={8} height={h} rx={1} className="dg-on" />)}
        </>
      );
    case "aggregate":
      return (
        <>
          {Array.from({ length: 6 }, (_, i) => row(8 + (i % 2) * 18, 6 + Math.floor(i / 2) * 15, false, `r${i}`))}
          <path d="M50 30 H96" className="dg-arrow" markerEnd="url(#dg-head)" />
          {Array.from({ length: 2 }, (_, i) => row(108, 16 + i * 15, true, `g${i}`))}
          <text x={130} y={27} className="dg-text">one per</text>
          <text x={130} y={39} className="dg-text">group</text>
        </>
      );
    case "limit":
      return (
        <>
          {Array.from({ length: 8 }, (_, i) => row(8 + i * 18, 22, i < 3, i))}
          <path d="M61 10 V50" className="dg-stop" />
        </>
      );
    case "store":
      return (
        <>
          {Array.from({ length: 3 }, (_, i) => row(8, 10 + i * 13, false, `i${i}`))}
          <path d="M26 30 H58" className="dg-line" markerEnd="url(#dg-head)" />
          <rect x={64} y={10} width={44} height={40} rx={4} className="dg-box" />
          {Array.from({ length: 3 }, (_, i) => row(79, 16 + i * 11, true, `s${i}`))}
          <path d="M112 22 H150 M112 38 H150" className="dg-arrow" markerEnd="url(#dg-head)" />
        </>
      );
  }
}

export function PlanDiagram({ kind }: { kind: Diagram }) {
  return (
    <figure className="dg">
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={CAPTION[kind]}>
        <defs>
          <marker id="dg-head" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0 0 L6 3 L0 6 z" className="dg-headfill" />
          </marker>
        </defs>
        <Picture kind={kind} />
      </svg>
      <figcaption>{CAPTION[kind]}</figcaption>
    </figure>
  );
}

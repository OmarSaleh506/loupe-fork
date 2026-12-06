import { useMemo, useState } from "react";
import { CaretRight } from "@phosphor-icons/react";
import { shapeOf, type JKind, type ShapeNode, type Seg } from "../lib/json";
import { JKindBadge } from "../ui/Value";
import { concrete, pkey, useLab } from "./lab";

const pattern = (n: ShapeNode): (Seg | "[]")[] => n.path.map((s) => (typeof s === "number" ? "[]" : s));

/** The document's structure, not its values: every key once, with how often it appears. */
export function Outline() {
  const { doc, path, nav } = useLab();
  const shape = useMemo(() => shapeOf(doc), [doc]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const cur = pkey(path.map((s) => (typeof s === "number" ? "[]" : s)));

  const rows: React.ReactNode[] = [];
  const walk = (n: ShapeNode, depth: number, label?: string) => {
    const kinds = [...n.kinds.keys()] as JKind[];
    const items = n.children.find((c) => c.key === "[]");
    // An array of objects folds its item level away: its children are the item's fields.
    const objItems = items && items.kinds.has("object") && items.kinds.size === 1;
    const kids = objItems ? items!.children : n.children;
    const p = pkey(pattern(n));
    const itemP = items ? pkey(pattern(items)) : null;
    const active = p === cur || (objItems && itemP === cur);
    const inside = !active && cur.startsWith(p.slice(0, -1));
    const isClosed = closed.has(p);
    const missing = n.seen < n.of;
    rows.push(
      <div key={p + depth} className={`ol-row ${active ? "on" : ""} ${inside && depth > 0 ? "anc" : ""}`} style={{ ["--d" as string]: depth }} onClick={() => nav(concrete(doc, pattern(n), path, n.path))}>
        <span
          className="ol-car"
          onClick={(e) => {
            if (!kids.length) return;
            e.stopPropagation();
            setClosed((c) => {
              const nx = new Set(c);
              nx.has(p) ? nx.delete(p) : nx.add(p);
              return nx;
            });
          }}
        >
          {kids.length > 0 && <CaretRight size={8} weight="bold" style={{ transform: isClosed ? "none" : "rotate(90deg)" }} />}
        </span>
        <span className={`ol-key ${label ? "items" : ""}`}>{label ?? String(n.key)}</span>
        <span className="ol-kinds">
          {kinds.map((k) => (
            <JKindBadge key={k} kind={k} />
          ))}
        </span>
        <span className="ol-meta mono">
          {n.lengths && (n.lengths[0] === n.lengths[1] ? `[${n.lengths[0]}]` : `[${n.lengths[0]}–${n.lengths[1]}]`)}
          {n.values && <span data-tip={[...n.values].map(([v, c]) => `${v}  ${c}`).join("\n")}>{n.values.size} values</span>}
          {missing && (
            <span className="ol-pres" data-tip={`present in ${n.seen} of ${n.of}`}>
              {n.seen}/{n.of}
            </span>
          )}
        </span>
      </div>,
    );
    if (isClosed) return;
    for (const c of kids) {
      if (c.key === "[]" && !objItems) walk(c, depth + 1, "items");
      else if (c.key !== "[]") walk(c, depth + 1);
    }
  };
  for (const c of shape.children) walk(c, 0, c.key === "[]" ? "items" : undefined);
  if (!shape.children.length)
    return (
      <div className="ol">
        <div className="ol-row on">
          <span className="ol-key">$</span>
          <span className="ol-kinds">{[...shape.kinds.keys()].map((k) => <JKindBadge key={k} kind={k as JKind} />)}</span>
        </div>
      </div>
    );
  return <div className="ol">{rows}</div>;
}

import type { Engine, Table } from "../data/model";
import { keyValues } from "../data/model";

/** Identifiers stay bare when that is unambiguous, quoted the engine's way otherwise. */
export function ident(engine: Engine, s: string) {
  if (/^[a-z_][a-z0-9_]*$/.test(s)) return s;
  return engine === "mysql" ? `\`${s.replace(/`/g, "``")}\`` : `"${s.replace(/"/g, '""')}"`;
}

export function tableRef(engine: Engine, t: Table) {
  return engine === "mysql" || t.schema === "public" ? ident(engine, t.name) : `${ident(engine, t.schema)}.${ident(engine, t.name)}`;
}

/** WHERE clause that selects exactly one row by primary key, with literals typed as the columns are. */
export function whereKey(engine: Engine, t: Table, key: string) {
  if (!t.pk.length || key.startsWith("#")) return null;
  const vals = keyValues(t, key);
  return t.pk
    .map((p, i) => {
      const c = t.columns.find((x) => x.name === p);
      const numeric = c && (c.kind === "int" || c.kind === "num") && /^-?\d+(\.\d+)?$/.test(vals[i]);
      return `${ident(engine, p)} = ${numeric ? vals[i] : `'${vals[i].replace(/'/g, "''")}'`}`;
    })
    .join(" AND ");
}

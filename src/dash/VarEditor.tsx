// Variables: the list on the left, one variable's settings on the right. Nothing is applied until Done, and Done refuses
// what would not run: a bad or reused name, a dropdown without choices, a dropdown that waits on itself.
import { useMemo, useRef, useState } from "react";
import { CircleNotch, Plus, Trash } from "@phosphor-icons/react";
import type { ConnConfig, DashResult, DbError } from "../data/api";
import { useLive } from "../data/live";
import type { Database } from "../data/model";
import { SqlEditor, type SqlEditorApi } from "../sql/SqlEditor";
import { newVar, VAR_TYPES, type Dashboard, type DashVar, type VarType } from "./model";
import { CANCELLED, type Runner } from "./run";
import { bind, namesOf, PRESETS, refs, usedVars, varProblems as problems, type Values } from "./vars";

const optionsText = (o: DashVar["options"]) => (o ?? []).map((x) => (x.label && x.label !== x.value ? `${x.value} | ${x.label}` : x.value)).join("\n");
const parseOptions = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf("|");
      const value = (i < 0 ? l : l.slice(0, i)).trim();
      return { value, label: i < 0 ? value : l.slice(i + 1).trim() || value };
    });

export function VarEditor({ d, conn, runner, values, onDone, onCancel }: { d: Dashboard; conn: ConnConfig; runner: Runner | null; values: Values; onDone: (vars: DashVar[]) => void; onCancel: () => void }) {
  const [vars, setVars] = useState<DashVar[]>(() => structuredClone(d.variables));
  const [sel, setSel] = useState<string | null>(vars[0]?.id ?? null);
  const v = vars.find((x) => x.id === sel) ?? null;
  const set = (p: Partial<DashVar>) => setVars((all) => all.map((x) => (x.id === sel ? { ...x, ...p } : x)));
  const bad = useMemo(() => problems(vars, conn.engine), [vars, conn.engine]);
  const add = () => {
    const n = newVar(vars.flatMap(namesOf));
    setVars([...vars, n]);
    setSel(n.id);
  };
  const remove = (id: string) => {
    const i = vars.findIndex((x) => x.id === id);
    const next = vars.filter((x) => x.id !== id);
    setVars(next);
    setSel(next[Math.min(i, next.length - 1)]?.id ?? null);
  };
  const original = v ? d.variables.find((x) => x.id === v.id) : undefined;
  const renamedFrom = original && original.name !== v!.name ? original : null;
  const users = (x: DashVar) => d.widgets.filter((w) => usedVars([x], w.sql, conn.engine).length).length;

  return (
    <div className="scrim we-scrim" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="cs ve" role="dialog" aria-modal="true" aria-label="Variables">
        <div className="cs-head">
          <div>
            <div className="cs-title">Variables</div>
            <div className="cs-sub">Values every widget can use as :name. The driver binds them; they are never written into the SQL.</div>
          </div>
        </div>
        <div className="ve-body">
          <nav className="ve-list" aria-label="Variables">
            {vars.map((x) => (
              <button key={x.id} className={`ve-item${x.id === sel ? " on" : ""}${bad[x.id] ? " bad" : ""}`} onClick={() => setSel(x.id)}>
                <span className="ve-n">{x.label || x.name}</span>
                <span className="ve-t mono">
                  {namesOf(x)
                    .map((n) => `:${n}`)
                    .join(" ")}
                </span>
              </button>
            ))}
            <button className="btn ve-add" onClick={add}>
              <Plus size={12} weight="bold" /> Add variable
            </button>
          </nav>
          <div className="ve-form">
            {!v ? (
              <div className="ve-none">
                <p>No variables yet.</p>
                <p className="dim">A variable is a filter at the top of the dashboard. Write it into any widget's SQL as :name — for example where created_at &gt;= :period_start.</p>
                <button className="btn primary" onClick={add}>
                  Add variable
                </button>
              </div>
            ) : (
              <>
                <div className="cs-two">
                  <label className="cs-f">
                    <span className="label">Label</span>
                    <span className="field">
                      <input value={v.label} onChange={(e) => set({ label: e.target.value })} aria-label="Label" />
                    </span>
                  </label>
                  <label className="cs-f">
                    <span className="label">Name in SQL</span>
                    <span className={`field${bad[v.id]?.includes("name") ? " bad" : ""}`}>
                      <span className="dim mono">:</span>
                      <input className="mono" value={v.name} onChange={(e) => set({ name: e.target.value.trim() })} aria-label="Name in SQL" spellCheck={false} />
                    </span>
                  </label>
                </div>
                {renamedFrom && users(renamedFrom) > 0 && (
                  <div className="cs-note">
                    {users(renamedFrom)} {users(renamedFrom) === 1 ? "widget uses" : "widgets use"} :{renamedFrom.name}; update {users(renamedFrom) === 1 ? "its" : "their"} SQL to the new name.
                  </div>
                )}
                <div className="cs-two">
                  <label className="cs-f">
                    <span className="label">Type</span>
                    <span className="field">
                      <select value={v.type} onChange={(e) => set({ type: e.target.value as VarType, default: null, valueKind: v.valueKind ?? "text" })}>
                        {VAR_TYPES.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </span>
                  </label>
                  <div className="cs-f">
                    <span className="label">When it has no value</span>
                    <div className="seg dseg we-seg" role="radiogroup" aria-label="When it has no value">
                      <button className={!v.required ? "on" : ""} onClick={() => set({ required: false })} role="radio" aria-checked={!v.required}>
                        Bind NULL
                      </button>
                      <button className={v.required ? "on" : ""} onClick={() => set({ required: true })} role="radio" aria-checked={v.required}>
                        Wait for one
                      </button>
                    </div>
                  </div>
                </div>
                {v.type === "daterange" && (
                  <div className="cs-note">
                    Use <b className="mono">:{v.name}_start</b> (the first day) and <b className="mono">:{v.name}_end</b> (the day after the last), as in <span className="mono">created_at &gt;= :{v.name}_start and created_at &lt; :{v.name}_end</span>.
                  </div>
                )}
                {(v.type === "select" || v.type === "query") && (
                  <div className="cs-f">
                    <span className="label">The value is</span>
                    <div className="seg dseg we-seg" role="radiogroup" aria-label="The value is">
                      {(["text", "number"] as const).map((k) => (
                        <button key={k} className={(v.valueKind ?? "text") === k ? "on" : ""} onClick={() => set({ valueKind: k })} role="radio" aria-checked={(v.valueKind ?? "text") === k}>
                          {k === "text" ? "Text" : "A number"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {v.type === "select" && (
                  <label className="cs-f">
                    <span className="label">Choices, one per line: value | label</span>
                    <textarea className="ve-opts mono" defaultValue={optionsText(v.options)} onChange={(e) => set({ options: parseOptions(e.target.value) })} spellCheck={false} aria-label="Choices" />
                  </label>
                )}
                {v.type === "query" && <QueryOptions key={v.id} v={v} vars={vars} set={set} conn={conn} runner={runner} values={values} />}
                <Default v={v} set={set} />
                {bad[v.id] && <div className="cs-result bad">{bad[v.id]}</div>}
                <div className="ve-foot">
                  <button className="btn" onClick={() => remove(v.id)}>
                    <Trash size={12} /> Remove variable
                  </button>
                  {users(v) > 0 && <span className="dim">Used by {users(v)} {users(v) === 1 ? "widget" : "widgets"}.</span>}
                </div>
              </>
            )}
          </div>
        </div>
        <div className="cs-foot">
          <div className="cs-left">{bad[""] && <span className="ve-err">{bad[""]}</span>}</div>
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn primary" disabled={Object.keys(bad).length > 0} onClick={() => onDone(vars)} data-tip={Object.values(bad)[0]}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function Default({ v, set }: { v: DashVar; set: (p: Partial<DashVar>) => void }) {
  const val = v.default ?? "";
  const put = (s: string) => set({ default: s === "" ? null : s });
  let input: React.ReactNode;
  switch (v.type) {
    case "boolean":
      input = (
        <span className="field">
          <select value={val} onChange={(e) => put(e.target.value)}>
            <option value="">No default</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        </span>
      );
      break;
    case "date":
      input = <input className="df-in date" type="date" value={val} onChange={(e) => put(e.target.value)} aria-label="Default" />;
      break;
    case "daterange":
      input = (
        <span className="field">
          <select value={PRESETS.some((p) => p.id === val) ? val : ""} onChange={(e) => put(e.target.value)}>
            <option value="">No default</option>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </span>
      );
      break;
    case "select":
      input = (
        <span className="field">
          <select value={val} onChange={(e) => put(e.target.value)}>
            <option value="">No default</option>
            {(v.options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </span>
      );
      break;
    default:
      input = (
        <span className="field">
          <input value={val} inputMode={v.type === "number" ? "decimal" : undefined} onChange={(e) => put(e.target.value)} placeholder={v.type === "query" ? "A value the query returns" : "No default"} aria-label="Default" className={v.type === "query" ? "mono" : undefined} />
        </span>
      );
  }
  return (
    <label className="cs-f ve-default">
      <span className="label">Default{v.type === "daterange" ? " (relative to the day the dashboard opens)" : ""}</span>
      {input}
    </label>
  );
}

function QueryOptions({ v, vars, set, conn, runner, values }: { v: DashVar; vars: DashVar[]; set: (p: Partial<DashVar>) => void; conn: ConnConfig; runner: Runner | null; values: Values }) {
  const db: Database = useLive((s) => s.sessions[conn.id]?.db) ?? { name: "", engine: conn.engine, schemas: [], tables: [] };
  const ed = useRef<SqlEditorApi>(null);
  const [t, setT] = useState<{ busy: boolean; r: DashResult | null; err: DbError | string | null }>({ busy: false, r: null, err: null });
  const others = vars.filter((x) => x.id !== v.id).flatMap(namesOf);
  const searchable = refs(v.sql ?? "", conn.engine).includes("search");
  const test = () => {
    if (!runner) return setT({ busy: false, r: null, err: "Connect to test the query." });
    const b = bind(vars, values, v.sql ?? "", conn.engine, searchable ? [{ name: "search", kind: "text", value: "" }] : []);
    if (b.unknown.length) return setT({ busy: false, r: null, err: `:${b.unknown[0]} is not a variable.` });
    if (b.missing.length) return setT({ busy: false, r: null, err: `Give ${b.missing.map((m) => m.label || m.name).join(" and ")} a value first.` });
    setT({ busy: true, r: null, err: null });
    runner
      .run(`vartest:${v.id}`, { sql: v.sql ?? "", params: b.params, purpose: "options", limit: v.maxOptions ?? null })
      .then(({ result }) => setT({ busy: false, r: result, err: null }))
      .catch((e: DbError) => {
        if (e === CANCELLED) return;
        setT({ busy: false, r: null, err: e });
        if (e.position) ed.current?.mark(e.position - 1, e.position, e.message);
      });
  };
  const cols = t.r?.columns.map((c) => c.name.toLowerCase()) ?? [];
  return (
    <div className="cs-f">
      <span className="label">
        Query returning <span className="mono">value</span> and <span className="mono">label</span>
      </span>
      <div className="ve-sql">
        <SqlEditor value={v.sql ?? ""} onChange={(sql) => set({ sql })} db={db} vars={[...others, "search"]} apiRef={ed} onRun={test} ariaLabel="Dropdown query" />
      </div>
      <div className="ve-qbar">
        <button className="btn" onClick={test} disabled={t.busy || !v.sql?.trim()}>
          {t.busy ? <CircleNotch size={12} className="spin" /> : null} Test
        </button>
        <label className="ve-max">
          <span className="dim">At most</span>
          <span className="field">
            <input inputMode="numeric" value={v.maxOptions ?? ""} placeholder="100" onChange={(e) => set({ maxOptions: /^\d+$/.test(e.target.value) ? Math.min(1000, Math.max(1, +e.target.value)) : undefined })} aria-label="Most options" />
          </span>
          <span className="dim">choices (1,000 at most)</span>
        </label>
      </div>
      <div className="cs-note">{searchable ? "Searchable: the text typed into the list is bound as :search, so the database does the filtering." : "Add :search to make the list searchable on the server, e.g. where name ilike '%' || :search || '%'."} A query without LIMIT is limited by the server; one that cannot be is refused.</div>
      {t.err && <div className="cs-result bad">{typeof t.err === "string" ? t.err : t.err.message}</div>}
      {t.r && (
        <div className="cs-result ok">
          <div>
            <b>
              {t.r.rows.length.toLocaleString("en-US")} {t.r.rows.length === 1 ? "choice" : "choices"}
              {t.r.truncated ? ` (more exist; the first ${t.r.cap.toLocaleString("en-US")})` : ""}
            </b>
            {!cols.includes("value") && t.r.columns.length > 1 && <div className="cs-result-detail">No column is named value: the first column is used.</div>}
            <div className="cs-result-detail mono">
              {t.r.rows
                .slice(0, 6)
                .map((r) => String(r[Math.max(0, cols.indexOf("label"))] ?? "NULL"))
                .join(", ")}
              {t.r.rows.length > 6 ? ", …" : ""}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

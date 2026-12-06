// Copy and export text for rows. One implementation of the contract's format spec; src-tauri/src/export.rs writes the same bytes.
import type { ExportFormat, Value } from "../data/api";
import type { Column, Row } from "../data/model";

export const FORMAT_LABEL: Record<ExportFormat, string> = { tsv: "TSV", csv: "CSV", json: "JSON", jsonl: "JSON Lines" };
export const FORMAT_EXT: Record<ExportFormat, string> = { tsv: "tsv", csv: "csv", json: "json", jsonl: "jsonl" };
export const FORMATS: ExportFormat[] = ["tsv", "csv", "json", "jsonl"];

/**
 * A file name for an export, without its extension: the table or query title and the local time, like
 * `awards_2026-11-26_114300`. Letters, digits and _ are kept, any other run becomes one -, so the name never carries a
 * path, quotes or SQL. Only titles go in: never a filter or its values.
 */
export function exportName(title: string, at = new Date()): string {
  const slug = title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, "-").slice(0, 60).replace(/^-+|-+$/g, "") || "export";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${slug}_${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}_${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
}

export interface ExportColumn {
  name: string;
  /** ColumnMeta category; only "int" and "num" change how JSON writes a string value. */
  category: string;
}

/** One cell as CSV/TSV text: strings as they are, numbers and booleans as JSON, containers as compact JSON, NULL as nothing. */
export function cellText(v: Value | undefined): string {
  if (v === null || v === undefined) return "";
  return typeof v === "string" ? v : JSON.stringify(v);
}

// Leading or trailing whitespace forces quotes. The class is Unicode White_Space, the same set as Rust's char::is_whitespace.
const SPACE = "\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const EDGE = new RegExp(`^[${SPACE}]|[${SPACE}]$`);

/** A field for CSV or TSV (same rule for both). NULL is nothing at all; an empty string is "". */
function field(text: string | null): string {
  if (text === null) return "";
  return text === "" || /[",\n\r\t]/.test(text) || EDGE.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;

/** A value as JSON text. Exact numerics keep their digits; `pad` re-indents a nested container the way JSON.stringify(…, null, 2) would. */
function jsonValue(v: Value | undefined, category: string, pad: string | null): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return (category === "int" || category === "num") && NUMBER.test(v) ? v : JSON.stringify(v);
  return pad === null ? JSON.stringify(v) : JSON.stringify(v, null, 2).replace(/\n/g, `\n${pad}`);
}

/** Object keys for JSON: the column names, a repeated name gets _2, _3, … */
function keysOf(columns: ExportColumn[]): string[] {
  const seen = new Map<string, number>();
  return columns.map((c) => {
    const n = (seen.get(c.name) ?? 0) + 1;
    seen.set(c.name, n);
    return n === 1 ? c.name : `${c.name}_${n}`;
  });
}

/** Rows (values in column order) as CSV, TSV, JSON or JSON Lines. */
export function formatRows(columns: ExportColumn[], rows: Value[][], format: ExportFormat, opts: { headers: boolean }): string {
  if (format === "csv" || format === "tsv") {
    const sep = format === "csv" ? "," : "\t";
    const lines: string[] = [];
    if (opts.headers) lines.push(columns.map((c) => field(c.name)).join(sep) + "\n");
    for (const r of rows) lines.push(columns.map((_, i) => (r[i] == null ? "" : field(cellText(r[i])))).join(sep) + "\n");
    return lines.join("");
  }
  const keys = keysOf(columns).map((k) => JSON.stringify(k));
  if (format === "jsonl") return rows.map((r) => "{" + keys.map((k, i) => `${k}:${jsonValue(r[i], columns[i].category, null)}`).join(",") + "}\n").join("");
  if (!rows.length) return "[]\n";
  const object = (r: Value[]) => (keys.length ? "  {\n" + keys.map((k, i) => `    ${k}: ${jsonValue(r[i], columns[i].category, "    ")}`).join(",\n") + "\n  }" : "  {}");
  return "[\n" + rows.map(object).join(",\n") + "\n]\n";
}

/** Grid rows: the columns given (the caller decides which and in what order), values exactly as loaded. */
export function formatGrid(cols: Column[], rows: Row[], format: ExportFormat, headers: boolean): string {
  return formatRows(
    cols.map((c) => ({ name: c.name, category: c.kind })),
    rows.map((r) => cols.map((c) => r[c.name] as Value)),
    format,
    { headers },
  );
}

/* Export menus announce themselves so the grid knows where "Export selection…" can go. ----------- */
const exporters = new Map<string, () => void>();
export const registerExporter = (gridKey: string, run: () => void) => {
  exporters.set(gridKey, run);
  return () => {
    if (exporters.get(gridKey) === run) exporters.delete(gridKey);
  };
};
export const hasExporter = (gridKey: string) => exporters.has(gridKey);
export const openExporter = (gridKey: string) => exporters.get(gridKey)?.();

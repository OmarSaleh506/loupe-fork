// Numbers and dates for dashboards. Values arrive exactly as the server wrote them: a JSON number only where a double
// holds it exactly, otherwise its text. Formatting works on the decimal text (BigInt), so a KPI or a table never shows
// a digit the database did not return. Charts need doubles for geometry: `approx` converts, and says when it rounds.
import { settings } from "../data/settings";
import { timeParts } from "../lib/format";
import type { DateFormat, NumFormat } from "./model";

/** A decimal as digits and a scale: value = int / 10^scale. */
export interface Dec {
  int: bigint;
  scale: number;
}

const DEC = /^\s*([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$/;

/** The exact decimal behind a cell, or null for anything that is not a finite number. */
export function dec(v: unknown): Dec | null {
  if (typeof v === "boolean" || v == null) return null;
  const s = typeof v === "number" ? (Number.isFinite(v) ? String(v) : "") : typeof v === "string" ? v : "";
  const m = DEC.exec(s);
  if (!m || (!m[2] && !m[3])) return null;
  const [, sign, a = "", b = "", e = "0"] = m;
  let scale = b.length - Number(e);
  let digits = (a + b).replace(/^0+(?=\d)/, "") || "0";
  if (scale < 0) {
    digits += "0".repeat(-scale);
    scale = 0;
  }
  const int = BigInt(digits);
  return { int: sign === "-" ? -int : int, scale };
}

export const isNumeric = (v: unknown) => dec(v) !== null;

const pow = (n: number) => 10n ** BigInt(n);

export function decAdd(a: Dec, b: Dec): Dec {
  const s = Math.max(a.scale, b.scale);
  return { int: a.int * pow(s - a.scale) + b.int * pow(s - b.scale), scale: s };
}

export function decCmp(a: Dec, b: Dec): number {
  const s = Math.max(a.scale, b.scale);
  const x = a.int * pow(s - a.scale);
  const y = b.int * pow(s - b.scale);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Rounded half away from zero to `d` decimals. */
export function decRound(a: Dec, d: number): Dec {
  if (a.scale <= d) return a;
  const div = pow(a.scale - d);
  const neg = a.int < 0n;
  const abs = neg ? -a.int : a.int;
  const q = (abs + div / 2n) / div;
  return { int: neg ? -q : q, scale: d };
}

/** The decimal's text with grouped thousands and exactly `minFrac`…its own scale decimals. */
function decText(a: Dec, minFrac = 0): string {
  const neg = a.int < 0n;
  let s = (neg ? -a.int : a.int).toString().padStart(a.scale + 1, "0");
  let int = s.slice(0, s.length - a.scale);
  let frac = s.slice(s.length - a.scale);
  if (frac.length < minFrac) frac = frac.padEnd(minFrac, "0");
  int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  s = frac ? `${int}.${frac}` : int;
  return neg && /[1-9]/.test(s) ? `−${s}` : s;
}

/** Trailing zeros of a fraction dropped (1.50 → 1.5), unless decimals were asked for. */
const trim = (a: Dec): Dec => {
  let { int, scale } = a;
  while (scale > 0 && int % 10n === 0n) {
    int /= 10n;
    scale--;
  }
  return { int, scale };
};

/** A double for drawing. `lossy`: the value had more digits than a double keeps. */
export function approx(v: unknown): { n: number; lossy: boolean } | null {
  const d = dec(v);
  if (!d) return null;
  const n = Number(typeof v === "number" ? v : (v as string).trim());
  if (!Number.isFinite(n)) return null;
  const digits = d.int.toString().replace("-", "").replace(/0+$/, "").length;
  return { n, lossy: typeof v === "string" && digits > 15 };
}

export interface NumOpts {
  format: NumFormat;
  decimals: number | null;
  currency: string;
}

const COMPACT: [bigint, string][] = [
  [10n ** 12n, "T"],
  [10n ** 9n, "B"],
  [10n ** 6n, "M"],
  [10n ** 3n, "k"],
];

/** A number exactly as the database holds it, in the chosen format. Rounding only where decimals are asked for. */
export function fmtNum(v: unknown, o: NumOpts): string {
  const d = dec(v);
  if (!d) return v == null ? "" : String(v);
  switch (o.format) {
    case "percent": {
      const p = { int: d.int, scale: d.scale - 2 };
      const norm = p.scale < 0 ? { int: p.int * pow(-p.scale), scale: 0 } : p;
      return `${decText(o.decimals == null ? trim(decRound(norm, 2)) : decRound(norm, o.decimals), o.decimals ?? 0)}%`;
    }
    case "compact": {
      const abs = d.int < 0n ? -d.int : d.int;
      for (const [unit, suffix] of COMPACT) {
        if (abs >= unit * pow(d.scale)) {
          const scaled = { int: d.int, scale: d.scale + unit.toString().length - 1 };
          return `${decText(trim(decRound(scaled, o.decimals ?? (abs >= unit * 100n * pow(d.scale) ? 0 : 1))))}${suffix}`;
        }
      }
      return decText(o.decimals == null ? trim(decRound(d, 2)) : decRound(d, o.decimals), o.decimals ?? 0);
    }
    case "currency": {
      const r = decRound(d, o.decimals ?? 2);
      // A letter code ("SAR", "CHF") is kept apart from the digits; a sign ($, €) sits against them.
      const sym = currencySymbol(o.currency).replace(/([A-Za-z])$/, "$1 ");
      const t = decText(r, o.decimals ?? 2);
      return t.startsWith("−") ? `−${sym}${t.slice(1)}` : `${sym}${t}`;
    }
    case "number":
      return decText(o.decimals == null ? d : decRound(d, o.decimals), o.decimals ?? 0);
    default:
      // Auto: every digit the server returned, grouped.
      return decText(d);
  }
}

function currencySymbol(code: string) {
  try {
    return (0).toLocaleString("en-US", { style: "currency", currency: code || "USD", currencyDisplay: "narrowSymbol" }).replace(/[\d.,\s]/g, "") || `${code} `;
  } catch {
    return `${code} `;
  }
}

/** Short axis label for a double: 1.2k, 3.4M, 0.25 — never more digits than the axis needs. */
export function axisNum(n: number, o: NumOpts): string {
  if (o.format === "percent") return `${+(n * 100).toFixed(Math.abs(n) < 0.1 ? 1 : 0)}%`;
  const a = Math.abs(n);
  const short = a >= 1e12 ? `${+(n / 1e12).toFixed(1)}T` : a >= 1e9 ? `${+(n / 1e9).toFixed(1)}B` : a >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : a >= 1e4 ? `${+(n / 1e3).toFixed(1)}k` : String(+n.toFixed(a < 1 ? 3 : 2));
  const t = short.replace("-", "−");
  return o.format === "currency" ? (t.startsWith("−") ? `−${currencySymbol(o.currency)}${t.slice(1)}` : `${currencySymbol(o.currency)}${t}`) : t;
}

/* Dates ---------------------------------------------------------------------------------------------------------- */

/**
 * A time for charts: zoned values are instants (shown in the time-zone setting's zone, as everywhere in the app); values
 * without a zone are wall-clock times and are drawn as stored, never shifted by a zone they do not carry.
 */
export interface TimeVal {
  /** Position on a time axis: epoch ms of the instant, or of the wall-clock time read as UTC. */
  ms: number;
  zoned: boolean;
}

const ZONED = /(Z|[+-]\d{2}(:?\d{2})?)$/;

export function timeVal(v: unknown): TimeVal | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?\s?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(s);
  if (!m) return null;
  const [, y, mo, d, h = "00", mi = "00", sec = "00", frac = "", zone] = m;
  const wall = Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec, Math.round(Number(frac || "0") * 1000));
  if (!zone) return { ms: wall, zoned: false };
  const z = zone === "Z" ? 0 : (zone[0] === "-" ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.replace(":", "").slice(3, 5) || "0"));
  return { ms: wall - z * 60_000, zoned: ZONED.test(s) };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A time value as text in the chosen format: zoned values in the app's time-zone setting, others as stored (timeParts). */
export function fmtTime(v: unknown, f: DateFormat): string {
  if (typeof v !== "string") return v == null ? "" : String(v);
  const p = timeParts(v.trim());
  if (!p) return v;
  const hm = p.time.slice(0, 5);
  const zone = p.zone && p.zone !== "UTC" && settings().timeZone !== "local" ? ` ${p.zone}` : p.zone === "UTC" ? " UTC" : "";
  switch (f) {
    case "year":
      return p.year;
    case "month":
      return `${p.date.split(" ")[0]} ${p.year}`;
    case "date":
      return `${p.date}, ${p.year}`;
    case "datetime":
      return `${p.date}, ${p.year} ${hm || "00:00"}${zone}`;
    default:
      return hm && hm !== "00:00" ? `${p.date}, ${p.year} ${hm}${zone}` : `${p.date}, ${p.year}`;
  }
}

/** Labels for a time axis: zoned positions in the app's zone (unless it is UTC), wall-clock positions as stored. */
export const utcLabels = (zoned: boolean) => !zoned || settings().timeZone === "utc";

/** Axis tick for a time position, coarse or fine by the span it covers. */
export function axisTime(ms: number, utc: boolean, spanMs: number): string {
  const d = new Date(ms);
  const g = utc ? { y: d.getUTCFullYear(), mo: d.getUTCMonth(), da: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() } : { y: d.getFullYear(), mo: d.getMonth(), da: d.getDate(), h: d.getHours(), mi: d.getMinutes() };
  if (spanMs > 400 * 86_400_000) return g.mo === 0 ? String(g.y) : `${MONTHS[g.mo]} ’${String(g.y).slice(2)}`;
  if (spanMs > 2 * 86_400_000) return g.mo === 0 && g.da === 1 ? String(g.y) : `${MONTHS[g.mo]} ${g.da}`;
  return `${String(g.h).padStart(2, "0")}:${String(g.mi).padStart(2, "0")}`;
}

// Dates and times exactly as the database writes them, for the cell editor. Everything here works on the text:
// nothing goes through Date, so no value is shifted, rounded or given a time zone on the way. The shape checks are
// light on purpose; the database has the last word on what is a valid value.

/** What the text is made of: a calendar date, a clock time, both, a year, or a PostgreSQL interval. */
export type Base = "date" | "time" | "stamp" | "year" | "interval";

export interface Temporal {
  base: Base;
  /** The text carries an offset (timetz, timestamptz). */
  zoned: boolean;
  /** Fraction digits the column keeps. */
  digits: number;
  /** A value of this type, for the person to copy the shape of. */
  hint: string;
  ok: (s: string) => boolean;
}

const ZONE = String.raw`(?:Z|[+-]\d{2}(?::?\d{2}(?::?\d{2})?)?)`;
const CLOCK = String.raw`\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?`;
const STAMP = String.raw`\d{4,7}-\d{2}-\d{2}[ T]${CLOCK}`;
const INFINITE = /^-?infinity$/i;
const rx = (s: string) => new RegExp(`^${s}$`, "i");

function make(base: Base, zoned: boolean, digits: number, shape: RegExp, example: (f: string) => string, infinite = false): Temporal {
  const fraction = digits > 0 ? `.${"482117".slice(0, digits).padEnd(digits, "0")}` : "";
  return { base, zoned, digits, hint: example(fraction), ok: (s) => shape.test(s) || (infinite && INFINITE.test(s)) };
}

/** The editor for a column's type as the catalog spells it, or null when the type is not a date or time. */
export function temporalOf(engine: string, type: string): Temporal | null {
  const ty = type.toLowerCase().replace(/ generated$/, "");
  const p = /\((\d)\)/.exec(ty)?.[1];
  if (engine === "postgres") {
    const n = p === undefined ? 6 : Number(p);
    if (ty === "date") return make("date", false, 0, rx(String.raw`\d{4,7}-\d{2}-\d{2}(?: BC)?`), () => "2026-10-28", true);
    if (/^time(\(\d\))? with time zone$/.test(ty)) return make("time", true, n, rx(`${CLOCK}(?:\\s?${ZONE})?`), (f) => `14:42:03${f}+03`);
    if (/^time(\(\d\))? without time zone$/.test(ty)) return make("time", false, n, rx(CLOCK), (f) => `14:42:03${f}`);
    if (/^timestamp(\(\d\))? with time zone$/.test(ty)) return make("stamp", true, n, rx(`${STAMP}(?:\\s?${ZONE})?(?: BC)?`), (f) => `2026-10-28 14:42:03${f}+03`, true);
    if (/^timestamp(\(\d\))? without time zone$/.test(ty)) return make("stamp", false, n, rx(`${STAMP}(?: BC)?`), (f) => `2026-10-28 14:42:03${f}`, true);
    // An interval has too many spellings to take apart without approximating it: the text is all there is.
    if (/^interval\b/.test(ty)) return { base: "interval", zoned: false, digits: n, hint: "1 year 2 mons 3 days 04:05:06.789", ok: (s) => s.trim() !== "" };
    return null;
  }
  const n = p === undefined ? 0 : Number(p);
  switch (/^(date|time|datetime|timestamp|year)\b/.exec(ty)?.[1]) {
    case "date":
      return make("date", false, 0, rx(String.raw`\d{4}-\d{2}-\d{2}`), () => "2026-10-28");
    case "time":
      return make("time", false, n, rx(String.raw`-?\d{1,3}:\d{2}(?::\d{2}(?:\.\d+)?)?`), (f) => `14:42:03${f} (-838:59:59 to 838:59:59)`);
    case "datetime":
    case "timestamp":
      return make("stamp", false, n, rx(String.raw`\d{4}-\d{2}-\d{2}(?:[ T]${CLOCK})?`), (f) => `2026-10-28 14:42:03${f}`);
    case "year":
      return make("year", false, 0, rx(String.raw`\d{4}`), () => "2026 (1901 to 2155, or 0000)");
    default:
      return null;
  }
}

/* Taking the text apart without reading it as a moment -------------------------------------------- */

// head: the date and clock as written; zone: an offset as written (it may be half typed); era: " BC".
const TAIL = /^(.*?\d{2}:\d{2}(?::\d{2}(?:\.\d*)?)?)(\s?(?:Z|[+-][\d:]*))?(\s+BC)?$/i;

/** The offset as written, or "". */
export const zoneOf = (s: string) => TAIL.exec(s)?.[2]?.trim() ?? "";

/** The text with its offset replaced (or removed, for ""); everything else stays as it is. */
export function withZone(s: string, zone: string) {
  const m = TAIL.exec(s);
  return m ? m[1] + zone.trim() + (m[3] ?? "") : s + zone.trim();
}

/** Fraction digits typed beyond what the column keeps; the database rounds them away. */
export function extraDigits(t: Temporal, s: string) {
  if (t.base !== "time" && t.base !== "stamp") return 0;
  const m = TAIL.exec(s);
  const f = m && /\.(\d*)$/.exec(m[1]);
  return f ? Math.max(0, f[1].length - t.digits) : 0;
}

/* The native controls: they hold only what they can show, and the text keeps the rest ------------- */

export type Picker = { value: string } | { why: string };

const yearWhy = (y: string) => (y.length > 4 ? "a year past 9999" : y === "0000" ? "year 0000" : "");

/** What the native control shows for this text. `why` names the value it cannot hold (the control is then off);
 *  an empty value means the text is not a complete date or time yet. */
export function toPicker(t: Temporal, s: string): Picker {
  const text = s.trim();
  if (INFINITE.test(text)) return { why: "infinity" };
  if (t.base === "interval") return { value: "" };
  if (t.base === "year") {
    if (!/^\d{4}$/.test(text)) return { value: "" };
    const n = Number(text);
    return n >= 1901 && n <= 2155 ? { value: String(n) } : { why: text === "0000" ? "year 0000" : "a year outside 1901 to 2155" };
  }
  if (t.base === "date") {
    const m = /^(\d{4,7})-(\d{2})-(\d{2})( BC)?$/i.exec(text);
    if (!m) return { value: "" };
    const why = m[4] ? "a BC date" : yearWhy(m[1]);
    return why ? { why } : { value: `${m[1]}-${m[2]}-${m[3]}` };
  }
  const m = TAIL.exec(text);
  if (!m) return { value: "" };
  if (t.base === "time") {
    const c = /^(-?)(\d{1,3}):(\d{2})(?::(\d{2}))?(?:\.\d*)?$/.exec(m[1]);
    if (!c) return { value: "" };
    if (c[1]) return { why: "a negative time" };
    if (Number(c[2]) > 23) return { why: "a time past 23:59:59" };
    return { value: `${c[2].padStart(2, "0")}:${c[3]}:${c[4] ?? "00"}` };
  }
  const c = /^(\d{4,7})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d*)?$/.exec(m[1]);
  if (!c) return { value: "" };
  const why = m[3] ? "a BC date" : yearWhy(c[1]) || (Number(c[4]) > 23 ? "a time past 23:59:59" : "");
  return why ? { why } : { value: `${c[1]}-${c[2]}-${c[3]}T${c[4]}:${c[5]}:${c[6] ?? "00"}` };
}

/** The text after the native control changed to `v`: only the parts the control holds are replaced, so the
 *  fraction, the offset and the separator stay as they were. Null when the control holds no complete value. */
export function fromPicker(t: Temporal, s: string, v: string): string | null {
  if (v === "") return null;
  if (t.base === "year") return v.padStart(4, "0");
  if (t.base === "date") return v;
  const [clock] = v.split("T").pop()!.split(".");
  const hms = clock.length === 5 ? `${clock}:00` : clock;
  const m = TAIL.exec(s);
  const fraction = (m && /\.\d*$/.exec(m[1])?.[0]) || "";
  const zone = t.zoned && m ? (m[2] ?? "") : "";
  if (t.base === "time") return `${hms}${fraction}${zone}`;
  const sep = /^\d{4,7}-\d{2}-\d{2}([ T])/.exec(s)?.[1] ?? " ";
  return `${v.split("T")[0]}${sep}${hms}${fraction}${zone}${m?.[3] ?? ""}`;
}

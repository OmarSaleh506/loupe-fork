import { settings, type Settings } from "../data/settings";

const pad2 = (n: string) => n.padStart(2, "0");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface TimeParts {
  ms: number;
  date: string; // Oct 28
  year: string;
  time: string; // 14:42:03
  frac: string; // .482117 (whatever precision the source carried)
  zone: string; // +03, UTC, or "" when the value carries no zone (timestamp without time zone, DATETIME)
}

/** Parses without losing the source's fractional precision. A value that carries a zone shows in the zone the time-zone setting names (the Mac's by default); one that carries none shows as stored. */
export function timeParts(s: string, tz: Settings["timeZone"] = settings().timeZone): TimeParts | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(\.\d+)?)?\s?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(s);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec = "00", frac = "", zone = ""] = m;
  const z = zone === "Z" ? "Z" : zone ? `${zone.slice(0, 3)}:${pad2(zone.slice(3).replace(":", "") || "00")}` : "";
  // Zoneless values are interpreted in this Mac's time zone for relative math only; display keeps them as stored.
  const ms = Date.parse(`${y}-${mo}-${d}T${h ?? "00"}:${mi ?? "00"}:${sec}${frac.slice(0, 4)}${z}`);
  if (zone && tz !== "server" && Number.isFinite(ms)) {
    const t = new Date(ms);
    const utc = tz === "utc";
    const at = utc
      ? { y: t.getUTCFullYear(), mo: t.getUTCMonth(), d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds() }
      : { y: t.getFullYear(), mo: t.getMonth(), d: t.getDate(), h: t.getHours(), mi: t.getMinutes(), s: t.getSeconds() };
    const off = utc ? 0 : -t.getTimezoneOffset();
    const mins = Math.abs(off) % 60;
    return {
      ms,
      year: String(at.y),
      date: `${MONTHS[at.mo]} ${at.d}`,
      time: `${pad2(String(at.h))}:${pad2(String(at.mi))}:${pad2(String(at.s))}`,
      frac,
      zone: utc ? "UTC" : `${off < 0 ? "-" : "+"}${pad2(String(Math.floor(Math.abs(off) / 60)))}${mins ? ":" + pad2(String(mins)) : ""}`,
    };
  }
  return {
    ms,
    year: y,
    date: `${MONTHS[Number(mo) - 1]} ${Number(d)}`,
    time: h ? `${h}:${mi}:${sec}` : "",
    frac,
    zone: zone === "Z" ? "UTC" : zone ? zone.replace(/:00$/, "") : "",
  };
}

export function relative(ms: number) {
  const d = (ms - Date.now()) / 1000;
  const a = Math.abs(d);
  const v = a < 60 ? `${Math.round(a)}s` : a < 3600 ? `${Math.round(a / 60)}m` : a < 86400 ? `${Math.round(a / 3600)}h` : a < 86400 * 60 ? `${Math.round(a / 86400)}d` : a < 86400 * 730 ? `${Math.round(a / (86400 * 30))}mo` : `${Math.round(a / (86400 * 365))}y`;
  return d < 0 ? `${v} ago` : `in ${v}`;
}

export function duration(ms: number) {
  const s = Math.round(Math.abs(ms) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export function count(n: number) {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1)}M`;
  return `${(n / 1e9).toFixed(1)}B`;
}

export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export function grouped(n: number, digits?: number) {
  return n.toLocaleString("en-US", digits === undefined ? undefined : { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Stable hue per string. Same id, same tint, everywhere it appears. */
export function hue(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % 360;
}

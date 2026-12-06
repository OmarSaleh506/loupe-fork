/** A generated row, keyed by column name. */
export type Row = Record<string, unknown>;

// Deterministic mock-data helpers. Same seed, same database, every launch.
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)];
  const chance = (p: number) => next() < p;
  const weighted = <T,>(pairs: [T, number][]) => {
    const total = pairs.reduce((s, p) => s + p[1], 0);
    let r = next() * total;
    for (const [v, w] of pairs) if ((r -= w) <= 0) return v;
    return pairs[pairs.length - 1][0];
  };
  const hex = (n: number) => Array.from({ length: n }, () => "0123456789abcdef"[int(0, 15)]).join("");
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${"89ab"[int(0, 3)]}${hex(3)}-${hex(12)}`;
  const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
  return { next, int, pick, chance, weighted, hex, uuid, round };
}
export type Rng = ReturnType<typeof rng>;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** ISO 8601 with microseconds in Riyadh time, as PostgreSQL renders timestamptz. */
export function pgTime(ms: number, r?: Rng) {
  const d = new Date(ms + 3 * 3600_000);
  const micro = r ? pad(r.int(0, 999), 3) : "000";
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}${micro}+03:00`;
}

/** JSON-embedded timestamps (UTC, millisecond precision), as most apps serialize them. */
export function isoZ(ms: number) {
  return new Date(ms).toISOString();
}

/** MySQL DATETIME(3), no zone. */
export function myTime(ms: number) {
  const d = new Date(ms + 3 * 3600_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`;
}

export const NOW = Date.UTC(2026, 9, 28, 11, 42, 0); // 28 Oct 2026, 14:42 Riyadh

export const FIRST = ["Noura", "Faisal", "Lina", "Omar", "Sara", "Daniel", "Mei", "Yousef", "Rana", "Hessa", "Tariq", "Aisha", "Khalid", "Reem", "Ahmed", "Priya", "Lucas", "Abdulrahman", "Maha", "Ibrahim", "Jana", "Saud", "Layan", "Hamza", "Dana", "Nawaf", "Ruba", "Mateo", "Fatimah", "Ziad"];
export const LAST = ["Al-Harbi", "Al-Otaibi", "Haddad", "Farouk", "Al-Qahtani", "Okafor", "Lin", "Al-Shehri", "Khalil", "Al-Dossary", "Mansour", "Siddiqui", "Al-Mutairi", "Al-Zahrani", "Nasser", "Raman", "Moreau", "Al-Ghamdi", "Al-Subaie", "Saleh", "Bakr", "Al-Anazi", "Hijazi", "Rivera"];

export function person(r: Rng, domain = "mail.test") {
  const f = r.pick(FIRST);
  const l = r.pick(LAST);
  const email = `${f}.${l.replace("Al-", "")}`.toLowerCase() + (r.chance(0.3) ? r.int(1, 99) : "") + "@" + domain;
  return { name: `${f} ${l}`, email };
}

/** Generated names collide; unique email columns need distinct values. Rewrites repeats as local.N@domain. */
export function dedupeEmails(rows: Row[]) {
  const seen = new Set<string>();
  rows.forEach((row, i) => {
    let email = String(row.email);
    if (seen.has(email)) email = email.replace("@", `.${i}@`);
    seen.add(email);
    row.email = email;
  });
}

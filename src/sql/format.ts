// Format SQL for reading without changing what it does. sql-formatter lays the text out; Loupe then proves the result is
// the same statement: both texts are split into the tokens the server would see, and every token must match, in order,
// with the same text. Only layout (whitespace) and the case of keywords may differ. Anything else, and the original
// stays untouched with the reason. Nothing here runs SQL or talks to a database.
import type { format as Layout, FormatOptionsWithLanguage } from "sql-formatter";
import type { Engine } from "../data/api";

export type Formatted = { ok: true; text: string; caret: (pos: number) => number } | { ok: false; reason: string };

type Kind = "cm" | "str" | "qid" | "num" | "word" | "param" | "var" | "op" | "p";
interface Tok {
  k: Kind;
  s: string;
  from: number;
  to: number;
  open?: boolean;
  /** The whitespace (and comments) before this token held a line break. */
  nl: boolean;
}

/**
 * The server's view of the text, strict about the places where whitespace is significant: a string's prefix (E'…', X'…',
 * U&'…'), placeholders ($1, :name, ?), MySQL variables (@x, @@session.x), and runs of operator characters (PostgreSQL reads
 * `<-` differently from `< -`). A layout change that would split or join any of these shows up as a different token list.
 */
export function lex(text: string, engine: Engine): Tok[] {
  const my = engine === "mysql";
  const out: Tok[] = [];
  const n = text.length;
  let i = 0;
  let nl = false;
  const push = (k: Kind, to: number, open = false) => {
    out.push({ k, s: text.slice(i, to), from: i, to, nl, ...(open ? { open } : {}) });
    i = to;
    nl = false;
  };
  const at = (re: RegExp) => {
    re.lastIndex = i;
    return re.exec(text);
  };
  // From i, a quoted run opened by the character at `start`. `esc`: backslash escapes.
  const quoted = (start: number, esc: boolean): [number, boolean] => {
    const q = text[start];
    let j = start + 1;
    while (j < n) {
      const c = text[j];
      if (esc && c === "\\") j += 2;
      else if (c === q) {
        if (text[j + 1] === q) j += 2;
        else return [j + 1, false];
      } else j++;
    }
    return [n, true];
  };
  const OPCH = my ? "+-*/<>=~!%^&|:" : "+-*/<>=~!@#%^&|`?:";
  while (i < n) {
    const c = text[i];
    const d = text[i + 1] ?? "";
    let m: RegExpExecArray | null;
    if (/\s/.test(c)) {
      if (c === "\n") nl = true;
      i++;
    } else if ((c === "-" && d === "-" && (!my || /[\s\x00-\x1f]/.test(text[i + 2] ?? " "))) || (my && c === "#")) {
      const j = text.indexOf("\n", i);
      push("cm", j < 0 ? n : j);
    } else if (c === "/" && d === "*") {
      // PostgreSQL block comments nest; MySQL's do not.
      let depth = 1;
      let j = i + 2;
      while (j < n && depth) {
        if (text.startsWith("*/", j)) (depth--, (j += 2));
        else if (!my && text.startsWith("/*", j)) (depth++, (j += 2));
        else j++;
      }
      push("cm", j, depth > 0);
    } else if ((m = at(my ? /[xXbBnN]'/y : /(?:[eEbBxXnN]|[uU]&)'/y))) {
      const start = i + m[0].length - 1;
      const [to, open] = quoted(start, my || /^[eE]/.test(c));
      push("str", to, open);
    } else if (!my && (m = at(/[uU]&"/y))) {
      const [to, open] = quoted(i + 2, false);
      push("qid", to, open);
    } else if (c === "'") {
      const [to, open] = quoted(i, my);
      push("str", to, open);
    } else if (c === '"') {
      const [to, open] = quoted(i, my);
      push(my ? "str" : "qid", to, open);
    } else if (c === "`" && my) {
      const [to, open] = quoted(i, false);
      push("qid", to, open);
    } else if (!my && c === "$" && (m = at(/\$([A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y))) {
      const end = text.indexOf(m[0], i + m[0].length);
      push("str", end < 0 ? n : end + m[0].length, end < 0);
    } else if (!my && (m = at(/\$\d+/y))) {
      push("param", i + m[0].length);
    } else if (c === ":" && d !== ":" && text[i - 1] !== ":" && (m = at(/:[A-Za-z_][\w]*/y))) {
      push("param", i + m[0].length);
    } else if (my && c === "?") {
      push("param", i + 1);
    } else if (my && c === "@") {
      m = at(/@@?(?:[\w$.]+|'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*"|`(?:[^`]|``)*`)?/y)!;
      push("var", i + m[0].length);
    } else if ((m = at(/(?:0[xX][0-9a-fA-F]+|0[bB][01]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)[\w$\u0080-\uffff]*/y))) {
      push("num", i + m[0].length);
    } else if ((m = at(/[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/y))) {
      push("word", i + m[0].length);
    } else if ("(),;[]{}.".includes(c)) {
      push("p", i + 1);
    } else if (OPCH.includes(c)) {
      // A run of operator characters, stopped where a comment starts.
      let j = i;
      while (j < n && OPCH.includes(text[j]) && !text.startsWith("/*", j) && !(text.startsWith("--", j) && (!my || /\s/.test(text[j + 2] ?? " ")))) j++;
      push("op", Math.max(j, i + 1));
    } else push("op", i + 1);
  }
  return out;
}

/** MySQL reserved words: never an unquoted identifier (except after a dot), so changing their case is safe. A word not
 *  listed keeps the case it was typed in: in MySQL, table and alias names can be case-sensitive. */
const MYSQL_RESERVED = new Set(
  "ACCESSIBLE ADD ALL ALTER ANALYZE AND AS ASC ASENSITIVE BEFORE BETWEEN BIGINT BINARY BLOB BOTH BY CALL CASCADE CASE CHANGE CHAR CHARACTER CHECK COLLATE COLUMN CONDITION CONSTRAINT CONTINUE CONVERT CREATE CROSS CUBE CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER CURSOR DATABASE DATABASES DAY_HOUR DAY_MICROSECOND DAY_MINUTE DAY_SECOND DEC DECIMAL DECLARE DEFAULT DELAYED DELETE DESC DESCRIBE DETERMINISTIC DISTINCT DISTINCTROW DIV DOUBLE DROP DUAL EACH ELSE ELSEIF ENCLOSED ESCAPED EXCEPT EXISTS EXIT EXPLAIN FALSE FETCH FLOAT FOR FORCE FOREIGN FROM FULLTEXT FUNCTION GENERATED GRANT GROUP GROUPING HAVING HIGH_PRIORITY HOUR_MICROSECOND HOUR_MINUTE HOUR_SECOND IF IGNORE IN INDEX INFILE INNER INOUT INSENSITIVE INSERT INT INTEGER INTERSECT INTERVAL INTO IS ITERATE JOIN KEY KEYS KILL LATERAL LEADING LEAVE LEFT LIKE LIMIT LINEAR LINES LOAD LOCALTIME LOCALTIMESTAMP LOCK LONG LOOP LOW_PRIORITY MATCH MAXVALUE MOD MODIFIES NATURAL NOT NO_WRITE_TO_BINLOG NULL NUMERIC ON OPTIMIZE OPTION OPTIONALLY OR ORDER OUT OUTER OUTFILE OVER PARTITION PRECISION PRIMARY PROCEDURE PURGE RANGE READ READS REAL RECURSIVE REFERENCES REGEXP RELEASE RENAME REPEAT REPLACE REQUIRE RESIGNAL RESTRICT RETURN REVOKE RIGHT RLIKE ROWS SCHEMA SCHEMAS SELECT SENSITIVE SEPARATOR SET SHOW SIGNAL SMALLINT SPATIAL SPECIFIC SQL STARTING STORED STRAIGHT_JOIN TABLE TERMINATED THEN TINYINT TO TRAILING TRIGGER TRUE UNDO UNION UNIQUE UNLOCK UNSIGNED UPDATE USAGE USE USING UTC_DATE UTC_TIME UTC_TIMESTAMP VALUES VARBINARY VARCHAR VARYING VIRTUAL WHEN WHERE WHILE WINDOW WITH WRITE XOR YEAR_MONTH ZEROFILL".split(" "),
);

const OPTIONS: Record<Engine, FormatOptionsWithLanguage> = {
  postgres: { language: "postgresql", keywordCase: "upper", tabWidth: 2, linesBetweenQueries: 1, paramTypes: { numbered: ["$"], named: [":"] } },
  mysql: { language: "mysql", keywordCase: "upper", tabWidth: 2, linesBetweenQueries: 1, paramTypes: { positional: true, named: [":"] } },
};

const significant = (t: Tok) => t.k !== "cm";
/** What a token means, for comparing. A line comment's trailing spaces and the indentation of a plain block comment's lines
 *  mean nothing (the formatter re-indents them); MySQL's executable comments and optimizer hints are compared exactly. */
const body = (t: Tok) => {
  if (t.k !== "cm") return t.s;
  if (!t.s.startsWith("/*")) return t.s.trimEnd();
  return /^\/\*[!+]/.test(t.s) ? t.s : t.s.replace(/\n[ \t]*/g, "\n");
};

const describe = (t: Tok) => (t.k === "cm" ? "a comment" : t.k === "str" ? "a string" : t.k === "qid" ? "a quoted name" : `“${t.s.length > 24 ? t.s.slice(0, 24) + "…" : t.s}”`);

// sql-formatter is a quarter of the startup bundle and only formats: it loads the first time Format is used.
let layout: typeof Layout | null = null;
export async function loadFormatter() {
  layout ??= (await import("sql-formatter")).format;
}

/** `text` laid out for reading, or why it was left as it is. Needs loadFormatter() first. */
export function formatSql(text: string, engine: Engine): Formatted {
  if (!layout) throw new Error("formatSql before loadFormatter");
  const src = lex(text, engine);
  if (!src.some(significant)) return { ok: false, reason: "There is no SQL to format." };
  const open = src.find((t) => t.open);
  if (open) return { ok: false, reason: `Formatting skipped: ${describe(open)} is not closed yet. Finish it, then format.` };
  if (src.some((t, i) => t.k === "word" && /^delimiter$/i.test(t.s) && (i === 0 || t.nl))) {
    return { ok: false, reason: "Formatting skipped: DELIMITER is a client command, not SQL, and the formatter would change the statements around it." };
  }

  let out: string;
  try {
    out = layout(text, OPTIONS[engine]);
  } catch (e) {
    return { ok: false, reason: `Formatting skipped: the formatter does not understand this SQL (${String((e as Error).message).split("\n")[0]}). Nothing was changed.` };
  }

  // Proof: the same tokens, in the same order, with the same text.
  const got = lex(out, engine);
  if (got.length !== src.length) return { ok: false, reason: "Formatting skipped: the formatted text would not have the same tokens as the original. Nothing was changed." };
  const keep: { from: number; to: number; s: string }[] = [];
  for (let i = 0; i < src.length; i++) {
    const a = src[i];
    const b = got[i];
    if (a.k !== b.k) return { ok: false, reason: `Formatting skipped: it would have changed how ${describe(a)} is read. Nothing was changed.` };
    if (body(a) === body(b)) continue;
    // Only a word's case may differ: any word in PostgreSQL (unquoted names fold to lower case), only a reserved word in
    // MySQL. Another word keeps the case it was typed in.
    const sameWord = a.k === "word" && a.s.toLowerCase() === b.s.toLowerCase();
    if (!sameWord) return { ok: false, reason: `Formatting skipped: it would have changed ${describe(a)}. Nothing was changed.` };
    const afterDot = src[i - 1]?.k === "p" && src[i - 1].s === ".";
    if (engine === "mysql" && (afterDot || !MYSQL_RESERVED.has(a.s.toUpperCase()))) keep.push({ from: b.from, to: b.to, s: a.s });
  }
  // PostgreSQL joins adjacent string constants only across a line break ('a'\n'b'); on one line they are an error.
  if (engine === "postgres") {
    const strs = (ts: Tok[]) => ts.filter(significant);
    const [sa, sb] = [strs(src), strs(got)];
    for (let i = 1; i < sa.length; i++) {
      if (sa[i].k === "str" && sa[i - 1].k === "str" && sa[i].nl !== sb[i].nl) {
        return { ok: false, reason: "Formatting skipped: it would move adjacent strings onto one line, which PostgreSQL reads differently. Nothing was changed." };
      }
    }
  }
  for (const k of keep.reverse()) out = out.slice(0, k.from) + k.s + out.slice(k.to);

  // The caret stays with the token it was in (or the one after it); the text around the SQL is kept as it was.
  const lead = text.match(/^\s*/)![0];
  const trail = text.slice(lead.length).match(/\s*$/)![0];
  const final = lex(out, engine);
  const caret = (pos: number) => {
    const i = src.findIndex((t) => pos < t.to);
    if (i < 0) return lead.length + out.length + Math.min(trail.length, Math.max(0, pos - src[src.length - 1].to));
    const t = src[i];
    return lead.length + final[i].from + Math.max(0, Math.min(pos - t.from, final[i].to - final[i].from));
  };
  return { ok: true, text: lead + out + trail, caret };
}

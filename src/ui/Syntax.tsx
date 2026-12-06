// Structured values in colour: JSON and PostgreSQL arrays as tokens, coloured by the theme's value tokens
// (--t-key, --t-str, --t-num, --t-bool, --t-null, --t-punct), so every theme carries them.
import { forwardRef, useRef, type ReactNode, type TextareaHTMLAttributes } from "react";
import type { Kind } from "../data/model";
import { elemText } from "../lib/pgarray";

export type Tok = { t: "key" | "str" | "num" | "bool" | "null" | "p" | "x" | "kw" | "ph"; s: string };

/** JSON text as tokens. Tolerant: text that is not (yet) valid JSON still colours what it can. */
export function lexJson(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    let m: RegExpExecArray | null;
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"' && s[j] !== "\n") j += s[j] === "\\" ? 2 : 1;
      j = Math.min(s.length, j + 1);
      let k = j;
      while (k < s.length && (s[k] === " " || s[k] === "\t")) k++;
      out.push({ t: s[k] === ":" ? "key" : "str", s: s.slice(i, j) });
      i = j;
    } else if ("{}[]:,".includes(c)) out.push({ t: "p", s: c }), i++;
    else if ((m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(s.slice(i, i + 400)))) out.push({ t: "num", s: m[0] }), (i += m[0].length);
    else if ((m = /^(true|false|null)\b/.exec(s.slice(i, i + 6)))) out.push({ t: m[1] === "null" ? "null" : "bool", s: m[1] }), (i += m[1].length);
    else {
      let j = i + 1;
      while (j < s.length && !/["{}[\]:,\-\dtfn]/.test(s[j])) j++;
      out.push({ t: "x", s: s.slice(i, j) });
      i = j;
    }
  }
  return out;
}

const SQL_KW = new Set("update set where and or not select from as cast array with ordinality order by limit null is in insert into values delete returning for json".split(" "));

/** A generated statement as tokens: keywords, placeholders ($1, ?), quoted names, strings, numbers and punctuation. */
export function lexSql(s: string): Tok[] {
  const out: Tok[] = [];
  const re = /(\$\d+|\?)|("(?:[^"]|"")*"|`(?:[^`]|``)*`)|('(?:[^']|'')*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)|([(),.;=*\[\]])|(\s+|.)/gy;
  for (let m: RegExpExecArray | null; (m = re.exec(s)); ) {
    const [w, ph, id, str, num, word, p] = m;
    out.push({ t: ph ? "ph" : id ? "x" : str ? "str" : num ? "num" : word ? (SQL_KW.has(word.toLowerCase()) ? "kw" : "x") : p ? "p" : "x", s: w });
  }
  return out;
}

/** The token class of an element of this kind. */
const valueTok = (elem?: Kind): Tok["t"] => (elem === "int" || elem === "num" || elem === "money" ? "num" : elem === "bool" ? "bool" : "str");

/** PostgreSQL array syntax as tokens: braces, commas and bounds as punctuation, NULL as null, elements by their kind. */
export function lexPgArray(s: string, elem?: Kind): Tok[] {
  const out: Tok[] = [];
  const vt = valueTok(elem);
  let i = 0;
  const b = /^\s*(\[\s*[+-]?\d+\s*:\s*[+-]?\d+\s*\]\s*)+=/.exec(s);
  if (b) out.push({ t: "p", s: b[0] }), (i = b[0].length);
  while (i < s.length) {
    const c = s[i];
    if ("{},".includes(c)) out.push({ t: "p", s: c }), i++;
    else if (/\s/.test(c)) {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      out.push({ t: "x", s: s.slice(i, j) });
      i = j;
    } else if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
      j = Math.min(s.length, j + 1);
      out.push({ t: vt, s: s.slice(i, j) });
      i = j;
    } else {
      let j = i;
      while (j < s.length && !/[{},\s"]/.test(s[j])) j += s[j] === "\\" ? 2 : 1;
      j = Math.min(s.length, Math.max(j, i + 1));
      const w = s.slice(i, j);
      out.push({ t: /^null$/i.test(w) ? "null" : vt, s: w });
      i = j;
    }
  }
  return out;
}

export function Toks({ toks, className }: { toks: Tok[]; className?: string }) {
  return (
    <span className={className}>
      {toks.map((t, i) => (t.t === "x" ? t.s : <span key={i} className={`tk-${t.t}`}>{t.s}</span>))}
    </span>
  );
}

/**
 * A textarea whose text is coloured: the tokens are drawn underneath, in the same box and font, and the textarea on
 * top shows only its caret and selection. Typing, undo, selection and every key stay the textarea's own.
 */
export const HlArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string; lex: (s: string) => Tok[] }>(function HlArea({ lex, className, onScroll, ...rest }, ref) {
  const under = useRef<HTMLPreElement>(null);
  return (
    <>
      <pre ref={under} className={`${className ?? ""} hl-under`} aria-hidden>
        <Toks toks={lex(rest.value)} />
        {"\n"}
      </pre>
      <textarea
        ref={ref}
        className={`${className ?? ""} hl-over`}
        onScroll={(e) => {
          if (under.current) (under.current.scrollTop = e.currentTarget.scrollTop), (under.current.scrollLeft = e.currentTarget.scrollLeft);
          onScroll?.(e);
        }}
        {...rest}
      />
    </>
  );
});

/**
 * One array element: SQL NULL as the NULL token, numbers and booleans bare, text in quotes. `bare`: inside a chip,
 * where the box already marks the element, text is quoted only when it would otherwise be misread ("", "NULL", " x ").
 */
export function ElemTok({ v, elem, bare }: { v: unknown; elem?: Kind; bare?: boolean }) {
  const s = elemText(v);
  if (s === null) return <span className="tk-null ae-nul">NULL</span>;
  const t = typeof v === "number" ? "num" : typeof v === "boolean" ? "bool" : valueTok(elem);
  if (t !== "str") return <span className={`tk-${t}`}>{s}</span>;
  if (bare && s !== "" && !/^null$/i.test(s) && s.trim() === s) return <span className="tk-str">{s}</span>;
  return (
    <span className="tk-str">
      <span className="tk-p">"</span>
      {s}
      <span className="tk-p">"</span>
    </span>
  );
}

/** A PostgreSQL array as its elements, one chip each; a row of a multidimensional array as one chip in braces. */
export function ArrayChips({ v, elem, max = 24 }: { v: unknown[]; elem?: Kind; max?: number }) {
  if (!v.length) return <span className="chips"><span className="tk-p">{"{}"}</span></span>;
  const flat = (x: unknown): ReactNode =>
    Array.isArray(x) ? (
      <>
        <span className="tk-p">{"{"}</span>
        {x.map((y, i) => (
          <span key={i}>
            {i > 0 && <span className="tk-p">, </span>}
            {flat(y)}
          </span>
        ))}
        <span className="tk-p">{"}"}</span>
      </>
    ) : (
      <ElemTok v={x} elem={elem} bare />
    );
  return (
    <span className="chips">
      {v.slice(0, max).map((x, i) => (
        <span key={i} className={`chip${x === null ? " nul" : ""}`}>
          {flat(x)}
        </span>
      ))}
      {v.length > max && <span className="dim chip-more">+{v.length - max}</span>}
    </span>
  );
}

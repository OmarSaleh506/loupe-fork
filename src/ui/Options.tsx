// A searchable list of choices inside a popover: the dashboard dropdowns and the database switchers.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, CircleNotch, MagnifyingGlass } from "@phosphor-icons/react";

export interface Option {
  value: string;
  label: string;
}

/**
 * Choices. Each reads as its label: the value stays out of sight (a search still matches it). A label cut short shows
 * in full on hover. ↑ ↓ Home End move, ↵ chooses; Esc closes the popover. `any`: an "Any" row first, for a value that may
 * stay empty. `children`: a note in place of the choices. `onContext`: a right-click on a choice.
 */
export function OptionList({ opts, value, choose, filter = "", any, children, onContext }: { opts: Option[]; value: string | null; choose: (v: string | null) => void; filter?: string; any?: boolean; children?: ReactNode; onContext?: (e: React.MouseEvent, value: string) => void }) {
  const q = filter.trim().toLowerCase();
  const shown = q ? opts.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)) : opts;
  const rows: (Option | null)[] = [...(any ? [null] : []), ...shown];
  const chosen = Math.max(0, rows.findIndex((o) => (o?.value ?? null) === value));
  const [hot, setHot] = useState(chosen);
  // A new search or a new list starts again at the chosen row (or the first).
  useEffect(() => setHot(chosen), [q, opts.length]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => list.current?.children[hot]?.scrollIntoView({ block: "nearest" }), [hot]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!rows.length) return;
      const inField = (e.target as HTMLElement).tagName === "INPUT";
      const to = e.key === "ArrowDown" ? hot + 1 : e.key === "ArrowUp" ? hot - 1 : e.key === "Home" && !inField ? 0 : e.key === "End" && !inField ? rows.length - 1 : null;
      if (to != null) (e.preventDefault(), setHot(Math.max(0, Math.min(rows.length - 1, to))));
      else if (e.key === "Enter" && hot < rows.length) (e.preventDefault(), choose(rows[hot]?.value ?? null));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <>
      <div className="df-list" role="listbox" ref={list}>
        {rows.map((o, i) => {
          const on = (o?.value ?? null) === value;
          return (
            <button
              key={o ? `v:${o.value}` : "any"}
              type="button"
              role="option"
              aria-selected={on}
              className={`item${i === hot ? " hot" : ""}${on ? " on" : ""}`}
              onMouseMove={() => i !== hot && setHot(i)}
              onClick={() => choose(o?.value ?? null)}
              onContextMenu={o && onContext ? (e) => (e.preventDefault(), onContext(e, o.value)) : undefined}
            >
              {o ? (
                <span className="grow trunc" dir="auto">
                  {o.label}
                </span>
              ) : (
                <span className="grow dim">Any</span>
              )}
              {on && <Check size={12} weight="bold" color="var(--accent-mark)" />}
            </button>
          );
        })}
      </div>
      {children ?? (!shown.length && <div className="df-msg">{opts.length ? (q ? `Nothing matches “${filter.trim()}”.` : "Nothing matches.") : "No options."}</div>)}
    </>
  );
}

/** The search field above an OptionList; it takes the keyboard as the popover opens. */
export function SearchBox({ value, onChange, busy, placeholder = "Search" }: { value: string; onChange: (s: string) => void; busy?: boolean; placeholder?: string }) {
  return (
    <div className="field df-search">
      {busy ? <CircleNotch size={12} className="spin" /> : <MagnifyingGlass size={12} />}
      <input autoFocus value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off" />
    </div>
  );
}

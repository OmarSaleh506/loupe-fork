/**
 * What a render failure says in the log and on the crash screen (Crash.tsx). Only metadata the code itself defines:
 * the error's class (and React's error code), the functions and source files it went through, and the components
 * it was drawing. The message is never kept: it can carry SQL, values or credentials, quoted or not, and no
 * redaction of free text is reliable. Frames are rebuilt from parsed parts (identifier, file path without its query,
 * line, column), so nothing else in a stack line survives. Checked by dev/crash-check.ts.
 */
export interface CrashReport {
  /** "TypeError", "Error (React #130)". */
  kind: string;
  /** "Grid@/src/browse/Grid.tsx:120:14", innermost first. */
  frames: string[];
  /** "Grid", "BrowseView", …, innermost first. */
  components: string[];
}

const IDENT = /^[\w$.<>]{1,80}$/;

/** One stack line ("fn@url:1:2", "at fn (url:1:2)", "at url:1:2") as identifier@path:line:col, or null. */
function frame(line: string): string | null {
  const m = /^\s*(?:at\s+)?(?:([^\s@(]*)\s*[@(]\s*)?([a-z][\w+.-]*:\/\/[^\s)]+?|unknown|native code|\[native code\])(?::(\d+))?(?::(\d+))?\)?\s*$/i.exec(line);
  if (!m) return null;
  const name = m[1] && IDENT.test(m[1]) ? m[1] : "";
  let path = m[2];
  try {
    if (/^[a-z][\w+.-]*:\/\//i.test(path)) path = new URL(path).pathname;
  } catch {
    return null;
  }
  path = path.replace(/[?#].*$/, "");
  if (!/^[\w./\[\] -]{1,160}$/.test(path)) return null;
  return `${name || "?"}@${path}${m[3] ? `:${m[3]}` : ""}${m[4] ? `:${m[4]}` : ""}`;
}

export function crashReport(error: unknown, componentStack?: string): CrashReport {
  const e = error instanceof Error ? error : null;
  const name = e && /^[A-Za-z]\w{0,40}$/.test(e.name) ? e.name : e ? "Error" : `Thrown ${typeof error}`;
  const code = e && /^Minified React error #(\d{1,4})\b/.exec(e.message)?.[1];
  const parse = (text: string | undefined, max: number) => (text ?? "").split("\n").map(frame).filter((f): f is string => !!f).slice(0, max);
  return {
    kind: code ? `${name} (React #${code})` : name,
    frames: parse(e?.stack, 10),
    components: parse(componentStack, 12)
      .map((f) => f.slice(0, f.indexOf("@")))
      .filter((c) => c !== "?" && !/^[a-z]/.test(c)),
  };
}

/** One line for the crash screen: the kind and the components it was drawing. */
export const crashSummary = (r: CrashReport) => (r.components.length ? `${r.kind} in ${r.components.slice(0, 3).join(" › ")}` : r.kind);

/** createRoot's onCaughtError / onUncaughtError: the report instead of React's raw error object. */
export function logCrash(error: unknown, info: { componentStack?: string }) {
  const r = crashReport(error, info.componentStack);
  console.error(`Loupe could not draw the window: ${crashSummary(r)}\n${r.frames.map((f) => `  at ${f}`).join("\n")}\ncomponents: ${r.components.join(" < ")}`);
}

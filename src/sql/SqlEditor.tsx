// The SQL editor is CodeMirror, a fifth of what the app's first screen would otherwise wait for. Its code loads right
// after the first paint (loadEditor, started by App), so it is there before anyone types; until then a filter bar shows
// its text in the editor's own font and box, and a query editor its empty box, so nothing moves when it arrives.
import { Suspense, type CSSProperties } from "react";
import { useSettings } from "../data/settings";
import { lazyView } from "../lazy";
import type * as EditorModule from "./editor";
import type { SqlEditorProps } from "./editor";

export type { SqlEditorApi, SqlEditorProps, StmtStatus } from "./editor";

let mod: typeof EditorModule | null = null;
const Editor = lazyView(() =>
  import("./editor").then((m) => {
    mod = m;
    return m.SqlEditor;
  }),
);
export const loadEditor = Editor.load;

export function SqlEditor(props: SqlEditorProps) {
  const size = useSettings((s) => s.editorFontSize);
  const filter = props.mode === "filter";
  const waiting = (
    <div className={`sql-cm ${filter ? "filter" : "query"} ${props.className ?? ""}`} style={{ "--ed-size": `${size}px` } as CSSProperties}>
      {filter && <div className="sql-cm-wait">{props.value || <span className="ph">{props.placeholder}</span>}</div>}
    </div>
  );
  return (
    <Suspense fallback={waiting}>
      <Editor {...props} />
    </Suspense>
  );
}

/** A closed query takes its editor state with it (there is none before the editor has loaded). */
export const dropDocument = (key: string) => mod?.dropDocument(key);

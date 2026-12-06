// The real Sidebar in a browser, its backend mocked (dev/sidebar-check.ts drives it). Three connections: one schema of
// 75 tables, six schemas of 400, and 10 tables. window.__h is the driver's handle.
import { mockIPC } from "@tauri-apps/api/mocks";
import type { Catalog } from "../../src/data/api";

const catalog = (schemas: string[], per: number): Catalog => ({
  schemas,
  tables: schemas.flatMap((s) =>
    Array.from({ length: per }, (_, i) => ({ schema: s, name: `${s}_t${String(i).padStart(4, "0")}`, kind: "table", comment: null, estimate: i, sizeBytes: null, primaryKey: ["id"], columns: [{ name: "id", type: "integer", category: "int", nullable: false, default: null, comment: null, enumValues: null, elem: null }], foreignKeys: [], indexes: [], constraints: [] })),
  ),
});
const catalogs: Record<string, Catalog> = {
  c75: catalog(["public"], 75),
  c2400: catalog(["archive", "finance", "hr", "ops", "public", "sales"], 400),
  c10: catalog(["public"], 10),
};
let failIntrospect = false;
mockIPC((cmd, args) => {
  const a = args as Record<string, string>;
  if (cmd === "connect") return { id: a.id, serverVersion: "PostgreSQL 16.4", database: "app", databases: ["app"] };
  if (cmd === "introspect") {
    if (failIntrospect) throw { kind: "connection", message: "Connection refused (os error 61)", code: null, position: null, detail: null, hint: null };
    return catalogs[a.id];
  }
  return null;
});

const [{ createRoot }, { useState }, { useLive }, { useStore }, { connectTab }, pins, { Sidebar }] = await Promise.all([
  import("react-dom/client"),
  import("react"),
  import("../../src/data/live"),
  import("../../src/store"),
  import("../../src/data/tabs"),
  import("../../src/shell/pins"),
  import("../../src/shell/Sidebar"),
  import("../../src/styles/base.css"),
  import("../../src/styles/values.css"),
  import("../../src/styles/shell.css"),
]);
// The app's webview keeps scrollTop when content above the view grows (measured: 30 pins left the scroll at 1100 px);
// Playwright's WebKit anchors the scroll instead, which would hide a list that does not follow its own offset.
document.head.append(Object.assign(document.createElement("style"), { textContent: ".side-scroll { overflow-anchor: none; }" }));

useLive.setState({ loaded: true, configs: Object.keys(catalogs).map((id) => ({ id, name: id, engine: "postgres" as const, host: "127.0.0.1", port: 5432, database: "app", user: "loupe", ssl: "disable" as const, sslRootCert: null, environment: "local" as const, allowWrite: false })) });

let setShown: (v: boolean) => void = () => {};
function Harness() {
  const [shown, show] = useState(true);
  setShown = show;
  const loc = useStore((s) => s.history[s.cursor]);
  const ready = useLive((s) => !!s.sessions[loc.conn]?.db);
  return <div className="app">{shown && ready && <Sidebar />}</div>;
}
createRoot(document.getElementById("root")!).render(<Harness />);

const settle = () => new Promise((r) => setTimeout(r, 50));
Object.assign(window, {
  __h: {
    async open(id: string) {
      useStore.getState().openTab(id);
      await connectTab(id);
      await settle();
    },
    async mount(on: boolean) {
      setShown(on);
      await settle();
    },
    async togglePins(id: string, names: string[]) {
      for (const name of names) pins.togglePin(pins.pinKey(id, "app"), { schema: "public", name });
      await settle();
    },
    async failRefresh(id: string) {
      failIntrospect = true;
      await useLive.getState().refresh(id).catch(() => undefined);
      failIntrospect = false;
      await settle();
    },
    async refresh(id: string) {
      await useLive.getState().refresh(id);
      await settle();
    },
    /** What the view shows as the browser paints it: measured in an animation frame, after that frame's scroll events
     *  and before its paint (a scroll position is set at once, its scroll event only at the next frame). The part of
     *  the view no rendered row covers (px), and the rows at its top and bottom. */
    view() {
      return new Promise((done) => requestAnimationFrame(() => done(this.measure())));
    },
    measure() {
      const sc = document.querySelector<HTMLElement>(".side-scroll")!;
      const list = sc.querySelector<HTMLElement>(".side-list")!;
      const rows = [...list.children] as HTMLElement[];
      const top = sc.scrollTop - list.offsetTop;
      const bottom = Math.min(list.offsetHeight, top + sc.clientHeight);
      // Rows are 26 px; a schema starts 6 px below the one before.
      let cur = Math.max(0, top);
      for (const t of rows.map((r) => r.offsetTop).sort((x, y) => x - y)) {
        if (t + 26 <= cur) continue;
        if (t > cur + 6) break;
        cur = t + 26;
      }
      const seen = rows.filter((r) => r.offsetTop + 26 > top && r.offsetTop < bottom).sort((x, y) => x.offsetTop - y.offsetTop);
      return {
        uncovered: Math.max(0, Math.round(bottom - cur)),
        first: seen[0]?.querySelector(".nm, .label")?.textContent ?? null,
        last: seen.at(-1)?.querySelector(".nm, .label")?.textContent ?? null,
        rendered: rows.length,
        scrollTop: sc.scrollTop,
        maxScroll: sc.scrollHeight - sc.clientHeight,
        // Space below the list's end: the scroller's bottom padding, nothing more.
        below: sc.scrollHeight - (list.offsetTop + list.offsetHeight),
        failed: !!sc.querySelector(".cat-state.bad"),
      };
    },
  },
});
document.body.dataset.ready = "1";

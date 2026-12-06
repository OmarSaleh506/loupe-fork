// Browse's paging hook (usePages) in a browser, its backend mocked: every fetch_page waits until the driver answers it
// (dev/pages-check.ts). window.__h is the driver's handle.
import { mockIPC } from "@tauri-apps/api/mocks";
import type { Catalog, DbError } from "../../src/data/api";

type Pending = { rid: string; offset: number; limit: number; sort: unknown; resolve: (v: unknown) => void; reject: (e: DbError) => void };
const pending: Pending[] = [];
const cancelled: string[] = [];
const err = (kind: DbError["kind"], message: string): DbError => ({ kind, message, code: null, position: null, detail: null, hint: null });
mockIPC((cmd, args) => {
  const a = args as Record<string, unknown>;
  if (cmd === "fetch_page") {
    const req = a.req as { offset: number; limit: number; orderBy: unknown };
    return new Promise((resolve, reject) => pending.push({ rid: a.requestId as string, offset: req.offset, limit: req.limit, sort: req.orderBy, resolve, reject }));
  }
  if (cmd === "cancel") {
    cancelled.push(a.requestId as string);
    pending.find((p) => p.rid === a.requestId)?.reject(err("cancelled", "Cancelled"));
    return true;
  }
  return null;
});

// Imported only now: the app's modules must see the mocked IPC from their first call.
const [{ createRoot }, { useState }, { fromCatalog }, { usePages }] = await Promise.all([import("react-dom/client"), import("react"), import("../../src/data/model"), import("../../src/browse/usePages")]);

const cat = {
  schemas: ["public"],
  tables: [{ schema: "public", name: "items", kind: "table", comment: null, estimate: 10, sizeBytes: null, primaryKey: ["id"], columns: [{ name: "id", type: "integer", category: "int", nullable: false, default: null, comment: null, enumValues: null, elem: null }], foreignKeys: [], indexes: [], constraints: [] }],
} as Catalog;
const db = fromCatalog("app", "postgres", cat);
const t = db.tables[0];

type Sort = { col: string; dir: 1 | -1 } | undefined;
let page: ReturnType<typeof usePages> | null = null;
let setSort: (s: Sort) => void = () => {};
function Harness() {
  const [sort, set] = useState<Sort>(undefined);
  setSort = set;
  page = usePages("c1", db, t, [], sort, "");
  return null;
}
createRoot(document.getElementById("root")!).render(<Harness />);

const settle = () => new Promise((r) => setTimeout(r, 30));
Object.assign(window, {
  __h: {
    state: () => ({ ids: page!.rows.map((r) => r.id), loading: page!.loading, refreshing: page!.refreshing, error: page!.error?.kind ?? null }),
    requests: () => pending.map((p) => ({ offset: p.offset, limit: p.limit, sort: p.sort, cancelled: cancelled.includes(p.rid) })),
    async answer(i: number, ids: number[]) {
      pending[i].resolve({ columns: [{ name: "id", type: "int4", category: "int", origin: null }], rows: ids.map((n) => [n]), ms: 1, hasMore: false });
      await settle();
    },
    async fail(i: number) {
      pending[i].reject(err("db", "relation is gone"));
      await settle();
    },
    async sort(col: string, dir: 1 | -1) {
      setSort({ col, dir });
      await settle();
    },
    async reload() {
      page!.reload();
      await settle();
    },
    async retry() {
      page!.retry();
      await settle();
    },
  },
});
await settle();
document.body.dataset.ready = "1";

// Browse's paging (src/browse/usePages.ts) in a real browser, backend mocked (dev/browser/pages.tsx): the same table
// asked again keeps its rows, marked, until the answer; a superseded answer never lands; a failed reload never leaves
// the old rows looking current. Run: bun dev/pages-check.ts (needs Playwright's WebKit: npx playwright-core install webkit)
import assert from "node:assert/strict";
import { webkit } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: "vite.config.ts", logLevel: "error", server: { port: 0, strictPort: false, host: "127.0.0.1" } });
await server.listen();
const browser = await webkit.launch();
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${server.resolvedUrls!.local[0]}dev/browser/pages.html`);
  await page.waitForSelector("body[data-ready]", { state: "attached" });
  type State = { ids: number[]; loading: boolean; refreshing: boolean; error: string | null };
  type Req = { offset: number; limit: number; sort: unknown[]; cancelled: boolean };
  const h = (code: string) => page.evaluate(`window.__h.${code}`);
  const state = () => h("state()") as Promise<State>;
  const requests = () => h("requests()") as Promise<Req[]>;

  // First load: nothing to keep, so nothing is marked as refreshing.
  assert.deepEqual(await state(), { ids: [], loading: true, refreshing: false, error: null });
  await h("answer(0, [1, 2, 3])");
  assert.deepEqual(await state(), { ids: [1, 2, 3], loading: false, refreshing: false, error: null });

  // Another sort of the same table: the rows stay, marked, and the request is a first page.
  await h("sort('id', -1)");
  assert.deepEqual(await state(), { ids: [1, 2, 3], loading: true, refreshing: true, error: null });
  let rs = await requests();
  assert.equal(rs.length, 2);
  assert.deepEqual([rs[1].offset, rs[1].limit, rs[1].sort.length], [0, 200, 1]);

  // A reload meanwhile cancels that request; its late answer (here a rejection) changes nothing.
  await h("reload()");
  rs = await requests();
  assert.equal(rs.length, 3);
  assert.ok(rs[1].cancelled, "the superseded request is cancelled on the server");
  assert.deepEqual(await state(), { ids: [1, 2, 3], loading: true, refreshing: true, error: null });

  // A failed reload clears the rows it kept: the failure says so, and old rows never pass for the new answer.
  await h("fail(2)");
  assert.deepEqual(await state(), { ids: [], loading: false, refreshing: false, error: "db" });
  await h("retry()");
  assert.deepEqual(await state(), { ids: [], loading: true, refreshing: false, error: null });
  await h("answer(3, [3, 2, 1])");
  assert.deepEqual(await state(), { ids: [3, 2, 1], loading: false, refreshing: false, error: null });

  assert.deepEqual(errors, []);
  console.log("pages-check: ok");
} finally {
  await browser.close();
  await server.close();
}

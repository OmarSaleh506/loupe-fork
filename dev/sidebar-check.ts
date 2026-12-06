// The sidebar's virtual table list in a real browser (WebKit, the engine of the macOS app), backend mocked
// (dev/browser/sidebar.tsx): every scroll position shows rows, and the scroll ends at the last table. Run: bun dev/sidebar-check.ts
// Needs Playwright's WebKit once: npx playwright-core install webkit
import assert from "node:assert/strict";
import { webkit, type Page } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ configFile: "vite.config.ts", logLevel: "error", server: { port: 0, strictPort: false, host: "127.0.0.1" } });
await server.listen();
const browser = await webkit.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${server.resolvedUrls!.local[0]}dev/browser/sidebar.html`);
  await page.waitForSelector("body[data-ready]");

  type View = { uncovered: number; first: string | null; last: string | null; rendered: number; scrollTop: number; maxScroll: number; below: number; failed: boolean };
  const h = (code: string) => page.evaluate(`window.__h.${code}`);
  const view = () => page.evaluate("window.__h.view()") as Promise<View>;
  const shows = async (what: string) => {
    const v = await view();
    assert.equal(v.uncovered, 0, `${what}: ${v.uncovered}px of the view has no rows (${JSON.stringify(v)})`);
    return v;
  };
  // Real wheel input over the list, until the scroll position reaches `to` (px) or the end.
  const wheel = async (p: Page, to: number) => {
    const box = (await p.locator(".side-scroll").boundingBox())!;
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 400; i++) {
      const v = await view();
      if (v.scrollTop >= Math.min(to, v.maxScroll)) return;
      await p.mouse.wheel(0, Math.min(400, Math.min(to, v.maxScroll) - v.scrollTop));
      await p.waitForTimeout(16);
    }
    throw new Error(`the list did not scroll to ${to}`);
  };
  const toEnd = async (what: string, lastTable: string) => {
    await wheel(page, Infinity);
    const v = await shows(what);
    assert.equal(v.last, lastTable, `${what}: the view ends at ${v.last}`);
    assert.equal(v.scrollTop, v.maxScroll);
    assert.equal(v.below, 10, `${what}: ${v.below}px under the last table (the scroller's padding is 10)`);
  };

  // One schema of 75 tables: scrolled through and to the end.
  await h("open('c75')");
  await shows("c75 at the top");
  await wheel(page, 900);
  await shows("c75 scrolled");
  await toEnd("c75", "public_t0074");

  // The sidebar mounts again while the catalog is already loaded (back from Dashboards or Activity): its list must
  // follow the scroll, not keep the rows of its first window.
  await h("mount(false)");
  await h("mount(true)");
  await shows("remounted, at the top");
  await wheel(page, 900);
  await shows("remounted, scrolled");
  await toEnd("remounted", "public_t0074");

  // Pins above the list move it without a scroll; so does a failed catalog refresh's message.
  await page.evaluate(() => (document.querySelector(".side-scroll")!.scrollTop = 1100));
  await page.waitForTimeout(50);
  const many = Array.from({ length: 30 }, (_, i) => `public_t${String(i).padStart(4, "0")}`);
  await h(`togglePins('c75', ${JSON.stringify(many)})`);
  await shows("30 tables pinned without scrolling");
  await h(`togglePins('c75', ${JSON.stringify(many)})`);
  await shows("30 tables unpinned without scrolling");
  await h(`togglePins('c75', ${JSON.stringify(many.slice(0, 3))})`);
  await h("failRefresh('c75')");
  assert.ok((await shows("catalog refresh failed")).failed, "the failed refresh says so above the list");
  await toEnd("catalog refresh failed", "public_t0074");
  await h("refresh('c75')");
  assert.ok(!(await shows("catalog read again")).failed);
  await h(`togglePins('c75', ${JSON.stringify(many.slice(0, 3))})`);
  await shows("pins removed");

  // Six schemas of 400: deep in, then switching connections while scrolled, both ways.
  await h("open('c2400')");
  await wheel(page, 30_000);
  await shows("c2400 scrolled");
  await toEnd("c2400", "sales_t0399");
  await h("open('c75')");
  await shows("switched to c75 from deep in c2400");
  await h("open('c2400')");
  await shows("back to c2400");

  // Ten tables: nothing to scroll.
  await h("open('c10')");
  const v = await shows("c10");
  assert.equal(v.maxScroll, 0);
  assert.equal(v.last, "public_t0009");

  assert.deepEqual(errors, []);
  console.log("sidebar-check: ok");
} finally {
  await browser.close();
  await server.close();
}

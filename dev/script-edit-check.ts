// The editor's statements after an edit (src/sql/scope.ts scriptAfter): re-reading only around the edit must give exactly
// what reading the whole new text gives (script / scriptOf), whatever the edit opens or closes: strings, quoted names,
// comments, dollar quotes, semicolons, DELIMITER and routines. Thousands of random edits on both dialects.
// Run: bun dev/script-edit-check.ts
import assert from "node:assert/strict";
import { script, scriptAfter, scriptOf, type Script } from "../src/sql/scope";

const lineAt = (text: string) => (at: number) => text.slice(0, at).split("\n").length;
let seed = 7;
const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
const pick = <T,>(xs: T[]) => xs[rnd(xs.length)];

const START = {
  postgres: "-- first\nselect 1;\nselect 'a;b', \"c;d\" from t;\ncreate function f() returns int as $fn$ begin return 1; end; $fn$ language plpgsql;\nselect e'it\\'s; x', $$y;z$$ /* c; /* nested; */ */;\n\nupdate t set x = 1 where id = 2;\ncreate procedure p() begin atomic select 1; end;\nselect 3",
  mysql: "# first\nselect 1;\nselect 'a;b', \"c\\\";d\", `e;f` from t;\nselect /*! 1; */ 2 -- x\n;\nDELIMITER //\nselect 4 //\ncreate procedure p() begin select 1; end //\nDELIMITER ;\ncreate procedure q() begin if 1 then select 2; end if; end;\nselect 5--1;\nselect 6",
};
const BITS = ["'", '"', "`", "$$", "$fn$", ";", ";;", "--", "-- c\n", "#", "/*", "*/", "/*!", "\n", " ", "e'", "E'", "\\", "select 1", "from t", "begin", "begin atomic", "atomic", "end", "end if", "if x then", "loop", "case", "DELIMITER //", "DELIMITER ;", "\nDELIMITER $$\n", "//", "$$", "create procedure q() begin", "create trigger t before insert on x for each row ", "x", "5--1", "$1", "?"];

for (const engine of ["postgres", "mysql"] as const) {
  let text = START[engine];
  let s: Script = scriptOf(text, engine, lineAt(text));
  for (let step = 0; step < 6000; step++) {
    // Mostly small edits at one place, sometimes two places at once (multiple cursors) or a large paste.
    const edits: { from: number; to: number; insert: string }[] = [];
    const n = rnd(8) === 0 ? 2 : 1;
    for (let e = 0; e < n; e++) {
      const at = rnd(text.length + 1);
      const del = rnd(3) === 0 ? rnd(Math.min(40, text.length - at) + 1) : 0;
      edits.push({ from: at, to: at + del, insert: rnd(4) === 0 ? "" : rnd(20) === 0 ? START[engine] : pick(BITS) });
    }
    edits.sort((a, b) => a.from - b.from);
    for (let e = 1; e < edits.length; e++) if (edits[e].from < edits[e - 1].to) edits[e].from = edits[e].to = edits[e - 1].to;
    let next = text;
    for (const e of [...edits].reverse()) next = next.slice(0, e.from) + e.insert + next.slice(e.to);
    const fromA = edits[0].from;
    const toA = edits[edits.length - 1].to;
    const toB = toA + (next.length - text.length);
    s = scriptAfter(s, next, engine, fromA, toA, toB, lineAt(next));
    const want = scriptOf(next, engine, lineAt(next));
    assert.deepEqual(s.pieces, want.pieces, `${engine} step ${step}: ${JSON.stringify(edits)}\n${next}`);
    assert.deepEqual(s.slots, want.slots, `${engine} step ${step}: slots`);
    assert.deepEqual(s.open, want.open, `${engine} step ${step}: open token`);
    assert.deepEqual(s.pieces, script(next, engine));
    text = next.length > 4000 ? START[engine] : next;
    if (text !== next) s = scriptOf(text, engine, lineAt(text));
  }
}
console.log("script-edit-check: ok (12,000 edits)");

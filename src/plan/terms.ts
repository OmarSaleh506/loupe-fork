// Plan vocabulary, defined where it appears. Engine-specific where the engines differ.
import type { Engine } from "../data/model";

export type TermKey = "cost" | "startup" | "est-rows" | "act-rows" | "loops" | "time" | "process-time" | "self" | "removed" | "heap-fetches" | "buffers" | "temp" | "estimated" | "measured";

interface Term {
  term: string;
  text: string;
  postgres?: string;
  mysql?: string;
}

const TERMS: Record<TermKey, Term> = {
  cost: {
    term: "Cost",
    text: "The optimizer's estimate of the work an operation takes, used to compare possible plans. It is not milliseconds, and it includes everything below the operation.",
    postgres: "PostgreSQL's units are relative to reading one page sequentially (seq_page_cost = 1).",
    mysql: "MySQL uses its own cost units, derived from its cost model for reading rows and pages.",
  },
  startup: { term: "Startup cost", text: "The estimated cost before the operation can return its first row. A sort has a high startup cost: it must read all its input first." },
  "est-rows": { term: "Estimated rows", text: "How many rows the optimizer expects this operation to produce each time it runs. It comes from table statistics, so it can be wrong." },
  "act-rows": { term: "Actual rows", text: "How many rows the operation produced when the query ran, averaged per loop. Multiply by loops for the total. Compare it with estimated rows, which are also per loop." },
  loops: { term: "Loops", text: "How many times the operation ran. The inner side of a nested loop runs once per row from the outer side.", postgres: "Under a Gather, each parallel process that ran the operation counts as a loop too." },
  time: {
    term: "Time",
    text: "Elapsed time in the operation and everything below it: the engine measures it per loop, and the value shown is that times the number of loops.",
    postgres: "Under a Gather, several processes run the operation at the same time, and PostgreSQL averages their times over all loops. The time shown is the average process's time (≈), which is close to the time that passed on the clock when the work was shared evenly.",
  },
  "process-time": {
    term: "Process time",
    text: "The time of every parallel process added together. Three processes busy for 10 ms each make 30 ms of process time, but only about 10 ms passed on the clock. It measures how much work was done, not how long anyone waited.",
  },
  self: { term: "Self time", text: "Elapsed time in this operation alone: its time less the time of the operations below it. It is calculated from the plan; the engine reports only totals. For parallel steps it uses the average process's time, so every self time in the plan is on the same clock." },
  removed: { term: "Rows removed by filter", text: "Rows this operation read but rejected because they failed the filter, per loop. Many removed rows means it read much more than it kept." },
  "heap-fetches": { term: "Heap fetches", text: "Rows an index-only scan still had to read from the table, because the visibility map could not confirm they were visible. Vacuum keeps this low." },
  buffers: { term: "Buffers", text: "Pages (8 kB) the operation touched: hit means found in PostgreSQL's shared cache; read means fetched from the operating system or disk. Includes everything below it." },
  temp: { term: "Temp blocks", text: "Pages written to and read from temporary files, when a sort, hash or aggregate did not fit in memory." },
  estimated: { term: "Estimated plan", text: "The plan the optimizer would use, with its predictions. Nothing ran, so there are no actual rows or times." },
  measured: { term: "Measured plan", text: "The query ran, and the engine recorded what each operation actually did: rows, loops and time." },
};

export function term(k: TermKey, engine: Engine): { term: string; text: string } {
  const t = TERMS[k];
  const extra = engine === "postgres" ? t.postgres : t.mysql;
  return { term: t.term, text: extra ? `${t.text} ${extra}` : t.text };
}

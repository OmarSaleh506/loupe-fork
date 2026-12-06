// Work a big result needs after its first rows show (column profiles, JSON previews), done in slices between frames so
// the page keeps answering: no slice runs past SLICE_MS before input, the running timer and painting get their turn.
// A job is a step function that works until the deadline it is given and says whether it finished; cancelling (the grid
// left, new rows) drops it. Urgent jobs (a column in view) go first.

const SLICE_MS = 10;

interface Job {
  step: (deadline: number) => boolean;
  urgent: () => boolean;
}

const jobs = new Set<Job>();
let posted = false;
// A message, not setTimeout: WebKit throttles timers in a window that is not in front, a message runs at once.
const channel = new MessageChannel();
channel.port1.onmessage = () => {
  posted = false;
  const deadline = performance.now() + SLICE_MS;
  while (jobs.size && performance.now() < deadline) {
    let job: Job | undefined;
    for (const j of jobs)
      if (j.urgent()) {
        job = j;
        break;
      }
    job ??= jobs.values().next().value!;
    if (job.step(deadline)) jobs.delete(job);
  }
  if (jobs.size) post();
};
function post() {
  if (posted) return;
  posted = true;
  channel.port2.postMessage(0);
}

/** Queue a job; returns its cancel. */
export function inBackground(step: Job["step"], urgent: Job["urgent"] = () => false): () => void {
  const job: Job = { step, urgent };
  jobs.add(job);
  post();
  return () => void jobs.delete(job);
}

/** Whether an element is in its scrolling grid's view, left to right. */
export function inView(el: Element | null): boolean {
  const box = el?.closest(".grid");
  if (!el || !box) return false;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  return r.right > b.left && r.left < b.right;
}

/** Resolves in a task of its own: what follows does not lengthen the task running now (a large IPC answer's parse). One
 *  channel serves every call: each MessageChannel left open stays registered in WebKit and makes every later message
 *  slower, so a channel per call slowed a long session down (a 300-statement Run all took seconds longer each time). */
const tick = new MessageChannel();
const waiting: (() => void)[] = [];
tick.port1.onmessage = () => waiting.shift()?.();
export const nextTask = () =>
  new Promise<void>((resolve) => {
    waiting.push(resolve);
    tick.port2.postMessage(0);
  });

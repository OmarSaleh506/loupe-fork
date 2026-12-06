// Statements of the query workspace in flight, by connection. A disconnect or a reconnect stops them first, so closing the
// old session never waits for a statement nobody will read. (The workspace's runs outlive its view: see useRuns in SqlView.)
import { api } from "./api";

const live = new Map<string, Set<string>>();

/** A statement is about to run on `conn`. Returns what to call when it is over. */
export function track(conn: string, rid: string) {
  const set = live.get(conn) ?? new Set<string>();
  live.set(conn, set);
  set.add(rid);
  return () => void set.delete(rid);
}

/** Stops every statement of the query workspace running on `conn`. A batch ends with the statement it was running. */
export function cancelRuns(conn: string) {
  for (const rid of live.get(conn) ?? []) api.cancel(rid).catch(() => {});
}

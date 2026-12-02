/**
 * ConnectionApi – pure in-memory event bus that the Terminal Engine (Task 2) will import.
 * No DOM, no Node APIs.
 */

import type { ActiveConnection } from "../types/connection.ts";

export interface ConnectionApi {
  getActive(): ActiveConnection | null;
  onActiveChange(listener: (conn: ActiveConnection | null) => void): () => void;
}

/** Create a ConnectionApi backed by a shared mutable ref.
 *  The backend populates the ref; frontends read it. */
export function createConnectionApi(
  getActiveFn: () => ActiveConnection | null,
  onChangeFn: (listener: (conn: ActiveConnection | null) => void) => () => void
): ConnectionApi {
  return {
    getActive: getActiveFn,
    onActiveChange: onChangeFn,
  };
}

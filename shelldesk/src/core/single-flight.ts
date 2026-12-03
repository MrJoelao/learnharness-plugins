/** One running task per key: callers arriving meanwhile get the same promise. */
export function createSingleFlight<K, T>() {
  const running = new Map<K, Promise<T>>();
  return (key: K, run: () => Promise<T>): Promise<T> => {
    let task = running.get(key);
    if (!task) {
      task = run().finally(() => running.delete(key));
      running.set(key, task);
    }
    return task;
  };
}

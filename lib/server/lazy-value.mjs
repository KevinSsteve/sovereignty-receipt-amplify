// One lazily created value per server instance (Task 7.3 composition).
// The factory runs on the first get() only and the result is reused. A
// factory that throws is not cached, so the next get() tries again. Nothing
// runs at import time. The /api/infer route (Task 8.2) holds its
// pre-invocation dependencies and its receipt runtime through module-level
// instances of this.

/**
 * @template T
 * @param {() => T} factory
 */
export function createLazyValue(factory) {
  /** @type {{ value: T } | null} */
  let cached = null;
  return Object.freeze({
    /** @returns {T} */
    get() {
      if (cached === null) {
        cached = { value: factory() };
      }
      return cached.value;
    },
  });
}

/**
 * One lazily created asynchronous value per server instance (Task 8.2).
 * The factory runs on the first get() only. Concurrent callers share the one
 * initialization promise, so the factory never runs twice in parallel. A
 * resolved value is reused; a rejected initialization is not cached, so the
 * next get() tries again. Nothing runs at import time.
 *
 * @template T
 * @param {() => Promise<T>} factory
 */
export function createAsyncLazyValue(factory) {
  /** @type {Promise<T> | null} */
  let pending = null;
  return Object.freeze({
    /** @returns {Promise<T>} */
    get() {
      if (pending === null) {
        const started = (async () => factory())();
        pending = started;
        started.catch(() => {
          if (pending === started) {
            pending = null;
          }
        });
      }
      return pending;
    },
  });
}

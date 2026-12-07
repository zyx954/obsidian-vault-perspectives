/**
 * Wraps an async callback so it can be passed where a void-returning callback is expected.
 * The returned promise is intentionally not awaited, matching how the DOM treats async listeners.
 */
export function asyncHandler<A extends unknown[]>(
  fn: (...args: A) => Promise<unknown>
): (...args: A) => void {
  return (...args: A) => {
    void fn(...args);
  };
}

/** Shape of Obsidian's internal settings modal, which is not part of the public API. */
export interface AppWithSetting {
  setting?: {
    open(): void;
    openTabById(id: string): void;
  };
}

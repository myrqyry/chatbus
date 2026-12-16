/**
 * Central async-invalidation primitive.
 *
 * A GenerationClock hands out monotonically increasing generation tokens for a
 * scope. Any mutation calls `bump(scope)`; async work that captured a token
 * before the bump can ask `isCurrent(scope, token)` and drop stale results
 * instead of clobbering newer state. This replaces ad-hoc per-subsystem
 * counters (7TV entitlement loads, YouTube poll state) with one mechanism.
 */
export interface GenerationClock {
  /** Current generation token for `scope` (0 before any bump). */
  current(scope: string): number;
  /** Invalidate all tokens previously captured for `scope`. */
  bump(scope: string): number;
  /** True when `token` still tracks the current generation for `scope`. */
  isCurrent(scope: string, token: number): boolean;
}

export function createGenerationClock(): GenerationClock {
  const generations = new Map<string, number>();
  return {
    current(scope) {
      return generations.get(scope) ?? 0;
    },
    bump(scope) {
      const next = (generations.get(scope) ?? 0) + 1;
      generations.set(scope, next);
      return next;
    },
    isCurrent(scope, token) {
      return (generations.get(scope) ?? 0) === token;
    },
  };
}

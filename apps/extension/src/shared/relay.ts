// Reading Instagram's Relay store and React fibers from the page's MAIN world. Shared by the
// scanner's page bridge and the feed overlay's bridge; neither makes a request of its own.

export interface Fiber {
  return: Fiber | null;
  child: Fiber | null;
  sibling: Fiber | null;
  memoizedProps: unknown;
}

export interface RelaySource {
  getRecordIDs: () => string[];
  get: (id: string) => Record<string, unknown> | null | undefined;
}

export interface RelayStore {
  getSource: () => RelaySource;
}

export function toCount(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw !== "" ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function fiberOf(el: Element | null): Fiber | null {
  if (!el) return null;
  const key = Object.keys(el).find(function (k) {
    return k.startsWith("__reactFiber");
  });
  return key ? ((el as unknown as Record<string, Fiber>)[key] ?? null) : null;
}

/** Walks up from a few likely elements until a prop holds the Relay environment. */
export function findRelayStore(): RelayStore | null {
  const starts = [
    document.querySelector('main a[href*="/reel/"]'),
    document.querySelector("main header h2, main header h1"),
    document.querySelector("main article"),
    document.querySelector("main video"),
    document.querySelector("main"),
  ];
  for (let s = 0; s < starts.length; s++) {
    let fiber = fiberOf(starts[s] ?? null);
    for (let depth = 0; fiber && depth < 200; depth++) {
      const props = fiber.memoizedProps as Record<string, unknown> | null;
      if (props && typeof props === "object") {
        for (const key of Object.keys(props)) {
          const value = props[key] as { getStore?: () => RelayStore; environment?: { getStore?: () => RelayStore } } | null;
          if (!value || typeof value !== "object") continue;
          if (typeof value.getStore === "function") return value.getStore();
          if (value.environment && typeof value.environment.getStore === "function") return value.environment.getStore();
        }
      }
      fiber = fiber.return;
    }
  }
  return null;
}

/** The record a Relay link field points at ({__ref: id}), or the field itself when inlined. */
export function linkedRecord(source: RelaySource, raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const ref = (raw as { __ref?: unknown }).__ref;
  if (typeof ref === "string") return source.get(ref) ?? null;
  return raw as Record<string, unknown>;
}

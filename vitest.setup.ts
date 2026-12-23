import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";

// Tests never use the network: a fetch that no test stubbed fails instead of reaching a real host. Assigned
// directly (not `vi.stubGlobal`), so `vi.unstubAllGlobals()` in a test restores this guard, not the real fetch.
globalThis.fetch = async (input: RequestInfo | URL) => {
  const url = input instanceof Request ? input.url : String(input);
  throw new Error(`Network access is not allowed in tests (unstubbed fetch to ${url}). Stub fetch instead.`);
};

// Vitest globals are off, so Testing Library cannot register its automatic
// cleanup. Unmount rendered trees after each test in jsdom files only.
afterEach(async () => {
  if (typeof document === "undefined") return;
  const { cleanup } = await import("@testing-library/react");
  cleanup();
});

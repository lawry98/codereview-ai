/** Puts the toaster on the page, and resolves once it can show something. Set by `LazyToaster`. */
let mountToaster: (() => Promise<void>) | null = null;

export function registerToaster(mount: () => Promise<void>): () => void {
  mountToaster = mount;
  return () => {
    if (mountToaster === mount) mountToaster = null;
  };
}

/**
 * Shows a toast. They are rare, so the library and the `Toaster` load with the first one. Never rejects: whoever calls it
 * has nothing better to offer.
 */
export async function notify(kind: 'info' | 'success' | 'error', message: string): Promise<void> {
  try {
    const { toast } = await import('sonner');
    await mountToaster?.();
    toast[kind](message);
  } catch (error) {
    console.error('A message could not be shown:', message, error);
  }
}

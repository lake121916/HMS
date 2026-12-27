const CHUNK_RELOAD_STORAGE_KEY = 'hms_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 10_000;

/**
 * Returns true when an error comes from a stale/failed Vite dynamic import or chunk fetch.
 */
export function isDynamicImportError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';

  return (
    message.includes('Failed to fetch dynamically imported module') ||
    message.includes('Importing a module script failed') ||
    message.includes('error loading dynamically imported module') ||
    message.includes('Loading chunk') ||
    message.includes('ChunkLoadError')
  );
}

/**
 * Performs a single guarded page reload to recover from stale dynamic-import module URLs
 * (for example, Vite HMR timestamp invalidation or post-deploy chunk hash changes).
 * Returns true if a reload was initiated.
 */
export function reloadOnDynamicImportError(
  error: unknown,
  reloadFn: () => void = () => window.location.reload()
): boolean {
  if (!isDynamicImportError(error) || typeof window === 'undefined') {
    return false;
  }

  try {
    const lastReloadAt = Number(window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) || '0');
    if (lastReloadAt && Date.now() - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore sessionStorage restrictions and proceed with reload attempt
  }

  try {
    reloadFn();
    return true;
  } catch {
    return false;
  }
}

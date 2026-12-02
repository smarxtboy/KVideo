/**
 * HTTP Utilities for API calls
 * Handles timeouts and retries
 */

// Disable SSL verification for video sources with invalid certificates.
// Edge Runtime exposes a read-only process.env, so the assignment must be guarded.
try {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
} catch {
    // Edge Runtime: TLS verification is managed by the platform.
}

const REQUEST_TIMEOUT = 10000;
const MAX_RETRIES = 1;
const RETRY_DELAY = 200;

/**
 * Fetch with timeout support
 */
export async function fetchWithTimeout(
    url: string,
    options: RequestInit = {},
    timeout: number = REQUEST_TIMEOUT
): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    // Allow the caller (e.g. search scheduler) to abort the whole batch early.
    // Prefer AbortSignal.any: many parallel requests share one batch signal, and
    // adding one listener per request would trip listener-leak warnings.
    const externalSignal = options.signal;
    let onExternalAbort: (() => void) | undefined;
    let signal = controller.signal;
    if (externalSignal) {
        if (typeof AbortSignal.any === 'function') {
            signal = AbortSignal.any([externalSignal, controller.signal]);
        } else if (externalSignal.aborted) {
            controller.abort();
        } else {
            onExternalAbort = () => controller.abort();
            externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
    }

    try {
        const response = await fetch(url, {
            ...options,
            signal,
        });
        clearTimeout(timeoutId);
        return response;
    } catch (error) {
        clearTimeout(timeoutId);
        throw error;
    } finally {
        if (externalSignal && onExternalAbort) {
            externalSignal.removeEventListener('abort', onExternalAbort);
        }
    }
}

/**
 * Retry logic wrapper
 */
export async function withRetry<T>(
    fn: () => Promise<T>,
    retries: number = MAX_RETRIES
): Promise<T> {
    let lastError: Error | null = null;

    for (let i = 0; i <= retries; i++) {
        try {
            return await fn();
        } catch (error) {
            lastError = error as Error;

            if (i < retries) {
                await new Promise(resolve => setTimeout(resolve, RETRY_DELAY * (i + 1)));
            }
        }
    }

    throw lastError;
}

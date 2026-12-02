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
    // Workers can suspend JS timers while a fetch is waiting on I/O, which made
    // the old setTimeout+AbortController timeout unreliable on Cloudflare.
    // AbortSignal.timeout is enforced by the runtime itself and also covers the
    // response-body read (res.json()), not just the header handshake.
    const externalSignal = options.signal;
    let timeoutSignal: AbortSignal | undefined;
    try {
        timeoutSignal = AbortSignal.timeout(timeout);
    } catch {
        timeoutSignal = undefined;
    }

    let signal: AbortSignal | undefined = timeoutSignal;
    if (externalSignal && timeoutSignal) {
        signal = typeof AbortSignal.any === 'function'
            ? AbortSignal.any([externalSignal, timeoutSignal])
            : timeoutSignal;
    } else if (externalSignal) {
        signal = externalSignal;
    }

    return fetch(url, {
        ...options,
        signal,
    });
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

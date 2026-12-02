import type {
    VideoSource,
    VideoItem,
    ApiSearchResponse,
} from '@/lib/types';
import { fetchWithTimeout, withRetry } from './http-utils';
import { buildTianyaSearchUrl, isTianyaSource, parseTianyaSearchHtml } from './tianya-search';
import { isSyncnextSource, searchSyncnextSource } from './syncnext-sources';
export interface SearchOptions {
    /** Per-source request timeout. Search uses a much shorter budget than playback/detail. */
    timeout?: number;
    /** Abort the whole batch (deadline) or a superseded search. */
    signal?: AbortSignal;
    /** Search defaults to a single attempt: a retry doubles the tail latency. */
    retry?: boolean;
}

/**
 * Search videos from a single source
 */
async function searchVideosBySource(
    query: string,
    source: VideoSource,
    page: number = 1,
    options: SearchOptions = {}
): Promise<{ results: VideoItem[]; source: string; responseTime: number }> {
    const startTime = Date.now();
    const timeout = options.timeout ?? 4000;
    const run = <T>(fn: () => Promise<T>): Promise<T> =>
        options.retry ? withRetry(fn) : fn();

    if (isSyncnextSource(source)) {
        try {
            return {
                results: await searchSyncnextSource(query, source, page),
                source: source.id,
                responseTime: Date.now() - startTime,
            };
        } catch (error) {
            console.error(`Search failed for source ${source.name}:`, error);
            throw {
                code: 'SEARCH_FAILED',
                message: `Failed to search from ${source.name}`,
                source: source.id,
                retryable: true,
            };
        }
    }

    if (isTianyaSource(source)) {
        try {
            const response = await run(async () => {
                const res = await fetchWithTimeout(buildTianyaSearchUrl(query, page), {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                        ...source.headers,
                    },
                    signal: options.signal,
                }, timeout);
                if (!res.ok) {
                    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
                }
                return res;
            });

            return {
                results: parseTianyaSearchHtml(await response.text(), source.id),
                source: source.id,
                responseTime: Date.now() - startTime,
            };
        } catch (error) {
            console.error(`Search failed for source ${source.name}:`, error);
            throw {
                code: 'SEARCH_FAILED',
                message: `Failed to search from ${source.name}`,
                source: source.id,
                retryable: true,
            };
        }
    }

    const url = new URL(`${source.baseUrl}${source.searchPath || ''}`);
    url.searchParams.set('ac', 'detail');
    url.searchParams.set('wd', query);
    url.searchParams.set('pg', page.toString());

    try {
        const response = await run(async () => {
            const res = await fetchWithTimeout(url.toString(), {
                method: 'GET',
                headers: {
                    'User-Agent': 'Mozilla/5.0',
                    ...source.headers,
                },
                signal: options.signal,
            }, timeout);

            if (!res.ok) {
                throw new Error(`HTTP ${res.status}: ${res.statusText}`);
            }

            return res;
        });

        const data: ApiSearchResponse = await response.json();

        if (data.code !== 1 && data.code !== 0) {
            throw new Error(data.msg || 'Invalid API response');
        }

        const results: VideoItem[] = (data.list || []).map(item => ({
            ...item,
            source: source.id,
        }));

        return {
            results,
            source: source.id,
            responseTime: Date.now() - startTime,
        };
    } catch (error) {
        console.error(`Search failed for source ${source.name}:`, error);
        throw {
            code: 'SEARCH_FAILED',
            message: `Failed to search from ${source.name}`,
            source: source.id,
            retryable: true,
        };
    }
}


/**
 * Search videos from multiple sources in parallel
 */
export async function searchVideos(
    query: string,
    sources: VideoSource[],
    page: number = 1,
    options: SearchOptions = {}
): Promise<Array<{ results: VideoItem[]; source: string; responseTime?: number; error?: string }>> {
    const searchPromises = sources.map(async source => {
        try {
            return await searchVideosBySource(query, source, page, options);
        } catch (error) {
            return {
                results: [],
                source: source.id,
                error: error instanceof Error ? error.message : 'Unknown error',
            };
        }
    });

    return Promise.all(searchPromises);
}

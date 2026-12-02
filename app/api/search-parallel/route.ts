/**
 * Parallel Streaming Search API Route
 *
 * 性能策略（按优先级）：
 * 1. 每个源只请求一次、4 秒超时 + 超时竞速：任一上游挂起都不会拖死整条流；
 * 2. 24 路并发：56 个源约 3 波跑完，而不是 7 波；
 * 3. 结果足够即收尾：2.5 秒后若已有 >=16 条、>=3 个源命中，立即 complete；
 * 4. 8 秒硬截止：剩下的慢源直接放弃，已拿到的结果照常返回；
 * 5. 源排序：按历史平均延迟 + 失败惩罚排序，慢源/坏源自动后置；
 * 6. 相同 baseUrl 的重复源只请求一次；
 * 7. 查询缓存：同一关键词 2 分钟内重复搜索直接回放，毫秒级返回。
 *
 * 注意：start() 不 await 批量任务。Cloudflare/next-on-pages 会等待 async
 * start() 完成才结束响应，若某个上游 fetch 永久挂起，会把整条 SSE 卡死。
 */

import { NextRequest } from 'next/server';
import { searchVideos } from '@/lib/api/client';
import { getSourceName } from '@/lib/utils/source-names';
import type { VideoSource } from '@/lib/types';

export const runtime = 'nodejs';

const SEARCH_CONCURRENCY = 24;
const PER_SOURCE_TIMEOUT_MS = 4000;
const SOURCE_RACE_GRACE_MS = 500;
const HARD_DEADLINE_MS = 8000;
const EARLY_FINISH_AFTER_MS = 2500;
const EARLY_MIN_VIDEOS = 20;
const CACHE_TTL_MS = 2 * 60 * 1000;
const CACHE_MAX_ENTRIES = 40;

type SearchSource = VideoSource & {
  group?: string;
  [key: string]: unknown;
};

interface CachedGroup {
  id: string;
  videos: any[];
  latency: number;
}

interface CacheEntry {
  expires: number;
  groups: CachedGroup[];
  totalSources: number;
  totalVideosFound: number;
}

interface SourceStat {
  ok: number;
  fail: number;
  totalMs: number;
  lastFail: number;
  cooldownUntil: number;
}

const sourceStats = new Map<string, SourceStat>();
const searchCache = new Map<string, CacheEntry>();

// 首次请求（还没有历史延迟）时的优先顺序：常见、稳定、更新快的聚合源。
const PRIORITY_SOURCE_IDS = [
  'feifan', 'baofeng', 'lezi', 'ruyi', 'tianya', 'guangsu',
  'modu', 'dytt', 'ikun', 'zuida', 'jisu', 'wujin',
  'hongniu', 'guangsu2', 'baofeng2', 'lezi2', 'wujincc',
  'modudongman', 'feifanapi', 'huya',
];

function sourceScore(source: SearchSource): number {
  const stat = sourceStats.get(source.id);
  const now = Date.now();

  if (stat && stat.cooldownUntil > now) return 1e9;
  if (stat && stat.ok > 0) {
    const avg = stat.totalMs / stat.ok;
    return Math.min(15000, Math.max(100, avg)) + stat.fail * 2500;
  }

  const idx = PRIORITY_SOURCE_IDS.indexOf(source.id);
  if (idx >= 0) return 400 + idx * 10;
  return 2500 + Number(source.priority ?? 100);
}

function recordSuccess(sourceId: string, latency: number) {
  const stat = sourceStats.get(sourceId) || { ok: 0, fail: 0, totalMs: 0, lastFail: 0, cooldownUntil: 0 };
  stat.ok += 1;
  stat.totalMs += latency;
  stat.fail = 0;
  stat.cooldownUntil = 0;
  sourceStats.set(sourceId, stat);
}

function recordFailure(sourceId: string) {
  const now = Date.now();
  const stat = sourceStats.get(sourceId) || { ok: 0, fail: 0, totalMs: 0, lastFail: 0, cooldownUntil: 0 };
  stat.fail += 1;
  stat.lastFail = now;
  // 连续失败两次的源冷却 5 分钟，避免每次搜索都浪费一个并发槽。
  if (stat.fail >= 2) stat.cooldownUntil = now + 5 * 60 * 1000;
  sourceStats.set(sourceId, stat);
}

async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      await fn(items[index], index);
    }
  });
  await Promise.all(workers);
}

/**
 * A search source may hang forever even when its abort signal is ignored.
 * Race it against a plain timer so the scheduler always moves on.
 */
function withSourceDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('source timeout'));
    }, ms);
    work.then(
      value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function cacheKey(query: string, page: number, sources: SearchSource[]): string {
  const ids = sources.map(source => source.id).sort().join(',');
  return `${query.trim().toLowerCase()}|${page}|${ids}`;
}

function putCache(key: string, entry: CacheEntry) {
  if (searchCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = searchCache.keys().next().value;
    if (oldest !== undefined) searchCache.delete(oldest);
  }
  searchCache.set(key, entry);
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '').toLowerCase();
}

export async function POST(request: NextRequest) {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (payload: Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch (error) {
          console.error('[search] enqueue failed', String(error));
          closed = true;
        }
      };
      const close = () => {
        closed = true;
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
      };

      let body: any;
      try {
        body = await request.json();
      } catch {
        send({ type: 'error', message: 'Invalid JSON body' });
        close();
        return;
      }

      const { query, sources: sourceConfigs, page = 1 } = body || {};

      if (!query || typeof query !== 'string' || query.trim().length === 0) {
        send({ type: 'error', message: 'Invalid query' });
        close();
        return;
      }

      const provided: SearchSource[] = Array.isArray(sourceConfigs)
        ? sourceConfigs.filter(
            (source: SearchSource) =>
              source && source.enabled !== false && source.baseUrl && source.group !== 'premium'
          )
        : [];

      if (provided.length === 0) {
        send({ type: 'error', message: 'No valid sources provided' });
        close();
        return;
      }

      // 先按历史表现排序，再按 baseUrl 去重：同一接口的多个别名不再重复请求。
      const sortedAll = [...provided].sort((a, b) => sourceScore(a) - sourceScore(b));
      const seenBase = new Set<string>();
      const sortedSources: SearchSource[] = [];
      for (const source of sortedAll) {
        const key = normalizeBaseUrl(source.baseUrl);
        if (seenBase.has(key)) continue;
        seenBase.add(key);
        sortedSources.push(source);
      }

      const normalizedQuery = query.trim();
      const key = cacheKey(normalizedQuery, page, sortedSources);

      // 重复搜索：直接回放缓存，毫秒级完成。
      const cached = searchCache.get(key);
      if (cached && cached.expires > Date.now()) {
        send({ type: 'start', totalSources: cached.totalSources, cached: true });
        let completed = 0;
        for (const group of cached.groups) {
          if (group.videos.length > 0) {
            send({
              type: 'videos',
              videos: group.videos,
              source: group.id,
              completedSources: ++completed,
              totalSources: cached.totalSources,
              latency: group.latency,
              cached: true,
            });
          } else {
            completed++;
          }
          send({
            type: 'progress',
            completedSources: completed,
            totalSources: cached.totalSources,
            totalVideosFound: cached.totalVideosFound,
            cached: true,
          });
        }
        send({
          type: 'complete',
          totalVideosFound: cached.totalVideosFound,
          totalSources: cached.totalSources,
          completedSources: completed,
          cached: true,
          elapsedMs: 0,
          reason: 'cache',
        });
        close();
        return;
      }

      send({ type: 'start', totalSources: sortedSources.length });

      const runBatch = async () => {
        const startedAt = Date.now();
        let completedSources = 0;
        let totalVideosFound = 0;
        const cacheGroups: CachedGroup[] = [];

        const finish = (
          reason: 'enough' | 'deadline' | 'done' | 'aborted',
          extraEvents: Record<string, unknown>[] = []
        ) => {
          if (closed) return;
          // 关键：结果事件与 complete 合并成一次 enqueue。Cloudflare 可能在本轮
          // 同步代码返回后挂起 isolate（还有挂起的上游请求），若分两次写，
          // 第一次写出去后第二次可能永远不执行，客户端就一直转圈。
          const events = [
            ...extraEvents,
            {
              type: 'complete',
              totalVideosFound,
              totalSources: sortedSources.length,
              completedSources,
              elapsedMs: Date.now() - startedAt,
              reason,
              partial: reason !== 'done',
            },
          ];
          try {
            controller.enqueue(
              encoder.encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))
            );
          } catch (error) {
            console.error('[search] enqueue failed', String(error));
          }
          if (cacheGroups.length > 0) {
            putCache(key, {
              expires: Date.now() + CACHE_TTL_MS,
              groups: cacheGroups,
              totalSources: sortedSources.length,
              totalVideosFound,
            });
          }
          close();
        };

        const deadline = setTimeout(() => finish('deadline'), HARD_DEADLINE_MS);
        // 到点立即评估一次，而不是等下一个源返回，避免快源跑完还要干等慢源。
        const earlyCheck = setTimeout(() => {
          if (totalVideosFound >= EARLY_MIN_VIDEOS) {
            finish('enough');
          }
        }, EARLY_FINISH_AFTER_MS);

        try {
          await mapWithConcurrency(sortedSources, SEARCH_CONCURRENCY, async source => {
            if (closed) return;
            const startTime = Date.now();

            try {
              const result = await withSourceDeadline(
                searchVideos(normalizedQuery, [source], page, {
                  timeout: PER_SOURCE_TIMEOUT_MS,
                  retry: false,
                }),
                PER_SOURCE_TIMEOUT_MS + SOURCE_RACE_GRACE_MS
              );
              const latency = Date.now() - startTime;
              const videos = result[0]?.results || [];

              if (closed) return;

              completedSources++;
              totalVideosFound += videos.length;
              recordSuccess(source.id, latency);

              const enriched = videos.map((video: any) => ({
                ...video,
                sourceDisplayName: getSourceName(source.id),
                latency,
              }));
              cacheGroups.push({ id: source.id, videos: enriched, latency });

              const videosEvent = enriched.length > 0
                ? {
                    type: 'videos',
                    videos: enriched,
                    source: source.id,
                    completedSources,
                    totalSources: sortedSources.length,
                    latency,
                  }
                : null;
              const progressEvent = {
                type: 'progress',
                completedSources,
                totalSources: sortedSources.length,
                totalVideosFound,
              };

              // 只要结果够用就立即收尾：与结果合并为一次写入，不依赖定时器，
              // 避免 Cloudflare 在等待挂起子请求时冻结 isolate。
              if (totalVideosFound >= EARLY_MIN_VIDEOS) {
                finish('enough', videosEvent ? [videosEvent, progressEvent] : [progressEvent]);
                return;
              }

              // 同样合并成一次写：大块 videos 之后单独再写 progress，
              // Cloudflare 可能在两次写之间挂起 isolate。
              const batch: Record<string, unknown>[] = [];
              if (videosEvent) batch.push(videosEvent);
              batch.push(progressEvent);
              try {
                controller.enqueue(
                  encoder.encode(batch.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))
                );
              } catch (error) {
                console.error('[search] enqueue failed', String(error));
                close();
                return;
              }
            } catch {
              if (closed) return;
              const latency = Date.now() - startTime;
              recordFailure(source.id);
              completedSources++;
              cacheGroups.push({ id: source.id, videos: [], latency });
              send({
                type: 'progress',
                completedSources,
                totalSources: sortedSources.length,
                totalVideosFound,
              });
            }
          });
        } catch (error) {
          console.error('[search] batch failed', String(error));
        } finally {
          clearTimeout(deadline);
          clearTimeout(earlyCheck);
          finish('done');
        }
      };

      request.signal.addEventListener(
        'abort',
        () => {
          if (!closed) {
            send({ type: 'complete', totalVideosFound: 0, totalSources: sortedSources.length, completedSources: 0, reason: 'aborted' });
            close();
          }
        },
        { once: true }
      );

      // 关键：不要 await。start() 立即返回，响应流保持打开，批量任务在后台推进。
      void runBatch();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

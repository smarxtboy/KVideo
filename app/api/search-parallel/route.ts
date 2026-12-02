/**
 * Parallel Streaming Search API Route
 *
 * 性能策略（按优先级）：
 * 1. 每个源只请求一次、4 秒超时：搜索不再重试，避免 10s+10s 的长尾；
 * 2. 16 路并发：56 个源约 4 波跑完，而不是 7 波；
 * 3. 结果足够即收尾：3 秒后若已有 >=20 条、>=3 个源命中，立即 complete；
 * 4. 10 秒硬截止：剩下的慢源直接放弃，已拿到的结果照常返回；
 * 5. 源排序：按历史平均延迟 + 失败惩罚排序，慢源/坏源自动后置；
 * 6. 查询缓存：同一关键词 2 分钟内重复搜索直接回放，毫秒级返回。
 */

import { NextRequest } from 'next/server';
import { searchVideos } from '@/lib/api/client';
import { getSourceName } from '@/lib/utils/source-names';
import type { VideoSource } from '@/lib/types';

export const runtime = 'edge';

const SEARCH_CONCURRENCY = 24;
const PER_SOURCE_TIMEOUT_MS = 4000;
const HARD_DEADLINE_MS = 10000;
const EARLY_FINISH_AFTER_MS = 3000;
const EARLY_MIN_VIDEOS = 20;
const EARLY_MIN_HIT_SOURCES = 3;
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

export async function POST(request: NextRequest) {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (payload: Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          closed = true;
        }
      };

      try {
        const body = await request.json();
        const { query, sources: sourceConfigs, page = 1 } = body;

        if (!query || typeof query !== 'string' || query.trim().length === 0) {
          send({ type: 'error', message: 'Invalid query' });
          closed = true;
          controller.close();
          return;
        }

        const sources: SearchSource[] = Array.isArray(sourceConfigs)
          ? sourceConfigs.filter(
              (source: SearchSource) =>
                source && source.enabled !== false && source.baseUrl && source.group !== 'premium'
            )
          : [];

        if (sources.length === 0) {
          send({ type: 'error', message: 'No valid sources provided' });
          closed = true;
          controller.close();
          return;
        }

        const normalizedQuery = query.trim();
        const key = cacheKey(normalizedQuery, page, sources);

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
          });
          closed = true;
          controller.close();
          return;
        }

        const sortedSources = [...sources].sort((a, b) => sourceScore(a) - sourceScore(b));
        send({ type: 'start', totalSources: sortedSources.length });

        const startedAt = Date.now();
        let completedSources = 0;
        let totalVideosFound = 0;
        let hitSources = 0;
        const cacheGroups: CachedGroup[] = [];

        const finish = (reason: 'enough' | 'deadline' | 'done' | 'aborted') => {
          if (closed) return;
          // Send before flipping closed: send() itself is guarded by closed.
          send({
            type: 'complete',
            totalVideosFound,
            totalSources: sortedSources.length,
            completedSources,
            elapsedMs: Date.now() - startedAt,
            reason,
            partial: reason !== 'done',
          });
          closed = true;
          if (cacheGroups.length > 0) {
            putCache(key, {
              expires: Date.now() + CACHE_TTL_MS,
              groups: cacheGroups,
              totalSources: sortedSources.length,
              totalVideosFound,
            });
          }
          try {
            controller.close();
          } catch {
            // already closed by the client
          }
        };

        const deadline = setTimeout(() => finish('deadline'), HARD_DEADLINE_MS);
        // 到 3 秒立即评估一次，而不是等下一个源返回，避免快源跑完还要干等慢源。
        const earlyCheck = setTimeout(() => {
          if (totalVideosFound >= EARLY_MIN_VIDEOS && hitSources >= EARLY_MIN_HIT_SOURCES) {
            finish('enough');
          }
        }, EARLY_FINISH_AFTER_MS);
        request.signal.addEventListener('abort', () => {
          clearTimeout(deadline);
          clearTimeout(earlyCheck);
          finish('aborted');
        }, { once: true });

        await mapWithConcurrency(sortedSources, SEARCH_CONCURRENCY, async (source) => {
          if (closed) return;
          const startTime = Date.now();

          try {
            const result = await searchVideos(normalizedQuery, [source], page, {
              timeout: PER_SOURCE_TIMEOUT_MS,
              retry: false,
            });
            const latency = Date.now() - startTime;
            const videos = result[0]?.results || [];

            if (closed) return;

            completedSources++;
            totalVideosFound += videos.length;
            if (videos.length > 0) hitSources++;
            recordSuccess(source.id, latency);

            const enriched = videos.map((video: any) => ({
              ...video,
              sourceDisplayName: getSourceName(source.id),
              latency,
            }));
            cacheGroups.push({ id: source.id, videos: enriched, latency });

            if (enriched.length > 0) {
              send({
                type: 'videos',
                videos: enriched,
                source: source.id,
                completedSources,
                totalSources: sortedSources.length,
                latency,
              });
            }

            send({
              type: 'progress',
              completedSources,
              totalSources: sortedSources.length,
              totalVideosFound,
            });

            const elapsed = Date.now() - startedAt;
            if (
              elapsed >= EARLY_FINISH_AFTER_MS &&
              totalVideosFound >= EARLY_MIN_VIDEOS &&
              hitSources >= EARLY_MIN_HIT_SOURCES
            ) {
              finish('enough');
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

        clearTimeout(deadline);
        clearTimeout(earlyCheck);
        finish('done');
      } catch (error) {
        if (!closed) {
          send({
            type: 'error',
            message: error instanceof Error ? error.message : 'Unknown error',
          });
          closed = true;
          try {
            controller.close();
          } catch {
            // ignore
          }
        }
      }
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

import { NextResponse } from 'next/server';
import { resolveCountries } from '@/lib/constants/tag-categories';

export const runtime = 'nodejs';

const DOUBAN = 'https://movie.douban.com/j';
const LEGACY_SORTS = new Set(['recommend', 'time', 'rank']);
const SEARCH_SORTS = new Set(['S', 'U', 'T']);

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  Referer: 'https://movie.douban.com/',
  Accept: 'application/json, text/plain, */*',
};

function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(raw || '', 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

interface DoubanSubject {
  id?: string | number;
  title?: string;
  cover?: string;
  rate?: string;
  url?: string;
  [key: string]: unknown;
}

interface DoubanSearchResponse {
  data?: DoubanSubject[];
}

interface DoubanTagResponse {
  subjects?: DoubanSubject[];
}

function proxifyCover(subjects: DoubanSubject[]): DoubanSubject[] {
  return subjects.map(item => ({
    ...item,
    cover: item.cover ? `/api/douban/image?url=${encodeURIComponent(item.cover)}` : item.cover,
  }));
}

/**
 * 轻量内存缓存 + 超时。
 *
 * 不用 fetch 的 next.revalidate：在 Cloudflare Pages 的 next-on-pages 运行时里，
 * 它依赖增量缓存实现，缺省环境下会让请求一直挂起（实测超过 90 秒无响应），
 * 而普通 fetch 正常。这里改为模块级 Map 缓存，Node 与 edge 行为一致。
 */
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;
const jsonCache = new Map<string, { expires: number; data: unknown }>();

async function doubanJson<T>(url: string): Promise<T> {
  const cached = jsonCache.get(url);
  if (cached && cached.expires > Date.now()) return cached.data as T;

  const response = await fetch(url, {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`Douban returned ${response.status}`);
  const data = (await response.json()) as T;

  if (jsonCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = jsonCache.keys().next().value;
    if (oldest !== undefined) jsonCache.delete(oldest);
  }
  jsonCache.set(url, { expires: Date.now() + CACHE_TTL_MS, data });
  return data;
}

interface GenreCountryQuery {
  type: 'movie' | 'tv';
  genre: string;
  country: string;
  sort: string;
  range: string;
  pageStart: number;
}

/**
 * 豆瓣“选电影 / 选剧集”官方分类接口。
 * genres 与 countries 是独立维度，天然支持 AND 组合；
 * tags 只用来区分电影与电视剧。
 */
async function searchByGenreCountry(q: GenreCountryQuery): Promise<DoubanSubject[]> {
  const params = new URLSearchParams({
    sort: q.sort,
    range: q.range,
    tags: q.type === 'tv' ? '电视剧' : '电影',
    start: String(q.pageStart),
    genres: q.genre,
    countries: q.country,
  });
  const data = await doubanJson<DoubanSearchResponse>(
    `${DOUBAN}/new_search_subjects?${params.toString()}`
  );
  return Array.isArray(data?.data) ? data.data : [];
}

/** 聚合地区（华语/欧美）并行拉取后轮询交错合并，保留各路原始排序 */
function mergeRoundRobin(lists: DoubanSubject[][], limit: number): DoubanSubject[] {
  const seen = new Set<string>();
  const merged: DoubanSubject[] = [];
  const maxLen = lists.reduce((max, list) => Math.max(max, list.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const list of lists) {
      const item = list[i];
      if (!item) continue;
      const id = String(item.id ?? '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      merged.push(item);
    }
  }
  return merged.slice(0, limit);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const type = searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tag = searchParams.get('tag') || '热门';
  const genre = searchParams.get('genres') || '';
  const region = searchParams.get('countries') || '';
  const pageLimit = clampInt(searchParams.get('page_limit'), 20, 1, 20);
  const pageStart = clampInt(searchParams.get('page_start'), 0, 0, 5000);
  const sortParam = searchParams.get('sort') || 'recommend';
  const range = searchParams.get('range') || '0,10';

  try {
    // 组合模式：影片类型 + 制片地区
    if (genre || region) {
      const sort = SEARCH_SORTS.has(sortParam) ? sortParam : 'T';
      const base: GenreCountryQuery = {
        type,
        genre,
        country: '',
        sort,
        range,
        pageStart,
      };

      // 未选地区：只按类型
      if (!region) {
        const subjects = await searchByGenreCountry(base);
        return NextResponse.json({ subjects: proxifyCover(subjects), total: subjects.length });
      }

      const countries = resolveCountries(region);

      // 单一地区：一次请求
      if (countries.length <= 1) {
        const subjects = await searchByGenreCountry({ ...base, country: countries[0] ?? region });
        return NextResponse.json({ subjects: proxifyCover(subjects), total: subjects.length });
      }

      // 聚合地区：并行拉取，任一路失败不影响整体
      const settled = await Promise.allSettled(
        countries.map(country => searchByGenreCountry({ ...base, country }))
      );
      const lists = settled
        .filter((r): r is PromiseFulfilledResult<DoubanSubject[]> => r.status === 'fulfilled')
        .map(r => r.value);

      if (lists.length === 0) {
        throw new Error('All region requests failed');
      }

      const merged = mergeRoundRobin(lists, pageLimit);
      return NextResponse.json({ subjects: proxifyCover(merged), total: merged.length });
    }

    // 原有单标签模式：精选榜单 / 电视剧类型 / 自定义标签
    const sort = LEGACY_SORTS.has(sortParam) ? sortParam : 'recommend';
    const url = `${DOUBAN}/search_subjects?type=${type}&tag=${encodeURIComponent(tag)}&sort=${sort}&page_limit=${pageLimit}&page_start=${pageStart}`;
    const data = await doubanJson<DoubanTagResponse & Record<string, unknown>>(url);

    return NextResponse.json({
      ...data,
      subjects: proxifyCover(Array.isArray(data?.subjects) ? data.subjects : []),
    });
  } catch (error) {
    console.error('Douban API error:', error);
    return NextResponse.json(
      { subjects: [], error: 'Failed to fetch recommendations' },
      { status: 500 }
    );
  }
}

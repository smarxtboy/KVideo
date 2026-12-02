import type { VideoDetail, VideoItem, VideoSource } from '@/lib/types';
import { fetchWithTimeout } from './http-utils';

const SYNC_BASE = 'https://vod.infiniteapi.com/5c2014eab5f95a05157efef0501831c4';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';
const SOURCE_PREFIX = 'syncnext://';

type PluginKey = 'javdb' | 'ph' | 'xh';

interface SyncnextPlugin {
  id: string;
  name: string;
  key: PluginKey;
  listEndpoint: string;
  defaultTopic?: string;
  supportsSearch: boolean;
}

interface SyncnextItem {
  id?: string;
  title?: string;
  coverURLString?: string;
  descriptionText?: string;
  detailURLString?: string;
  episodeDetailURL?: string;
}

const PLUGINS: Record<PluginKey, Omit<SyncnextPlugin, 'id' | 'name'>> = {
  javdb: {
    key: 'javdb',
    listEndpoint: 'javdb_vod_json',
    supportsSearch: true,
  },
  ph: {
    key: 'ph',
    listEndpoint: 'ph_vod_json',
    defaultTopic: 'chi',
    supportsSearch: false,
  },
  xh: {
    key: 'xh',
    listEndpoint: 'xh_vod_json',
    defaultTopic: '4k',
    supportsSearch: false,
  },
};

export const SYNCNEXT_SOURCES: VideoSource[] = [
  {
    id: 'syncnext_javdb',
    name: '♾️ JAVDB',
    baseUrl: `${SOURCE_PREFIX}javdb`,
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 9,
    group: 'premium',
  },
  {
    id: 'syncnext_ph',
    name: '♾️ PornHub',
    baseUrl: `${SOURCE_PREFIX}ph`,
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 10,
    group: 'premium',
  },
  {
    id: 'syncnext_xh',
    name: '♾️ XHamster',
    baseUrl: `${SOURCE_PREFIX}xh`,
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 11,
    group: 'premium',
  },
];

const itemCache = new Map<string, SyncnextItem>();

function pluginFromSource(source: VideoSource): SyncnextPlugin | null {
  if (!source.baseUrl.startsWith(SOURCE_PREFIX)) return null;
  const key = source.baseUrl.slice(SOURCE_PREFIX.length).toLowerCase() as PluginKey;
  const plugin = PLUGINS[key];
  if (!plugin) return null;
  return {
    ...plugin,
    id: source.id,
    name: source.name,
  };
}

function pluginFromSubscriptionApi(api: string): PluginKey | null {
  const raw = api.replace(/^syncnextPlugin:\/\//i, '');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const match = url.pathname.match(/\/(javdb|ph|xh)_plugin$/i);
  return match ? match[1].toLowerCase() as PluginKey : null;
}

export function isSyncnextSubscription(items: unknown[]): boolean {
  return items.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const api = (item as Record<string, unknown>).api;
    return typeof api === 'string' && /^syncnextPlugin:\/\//i.test(api);
  });
}

export function sourcesFromSyncnextSubscription(items: unknown[]): VideoSource[] {
  const found = new Set<PluginKey>();

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if (entry.Adult !== true || typeof entry.api !== 'string') continue;

    const key = pluginFromSubscriptionApi(entry.api);
    if (!key || found.has(key)) continue;
    found.add(key);
  }

  return SYNCNEXT_SOURCES.filter(source => found.has(source.baseUrl.slice(SOURCE_PREFIX.length) as PluginKey));
}

export function isSyncnextSource(source: VideoSource): boolean {
  return source.baseUrl.startsWith(SOURCE_PREFIX);
}

async function fetchJson(url: string, timeout = 12000): Promise<unknown> {
  const response = await fetchWithTimeout(url, {
    headers: {
      Accept: 'application/json, text/plain, */*',
      'User-Agent': UA,
      Referer: `${SYNC_BASE}/`,
    },
    cache: 'no-store',
  }, timeout);
  if (!response.ok) throw new Error(`Syncnext HTTP ${response.status}`);
  return response.json();
}

function asItems(value: unknown): SyncnextItem[] {
  return Array.isArray(value) ? value.filter((item): item is SyncnextItem => !!item && typeof item === 'object') : [];
}

function cacheItems(items: SyncnextItem[]): void {
  for (const item of items) {
    if (item.id) itemCache.set(String(item.id), item);
  }
}

function buildListUrl(plugin: SyncnextPlugin, query: string, page: number): string {
  const url = new URL(`${SYNC_BASE}/${plugin.listEndpoint}`);
  url.searchParams.set('ac', 'videolist');
  url.searchParams.set('pg', String(page));
  if (plugin.supportsSearch) {
    url.searchParams.set('wd', query);
  } else if (plugin.defaultTopic) {
    url.searchParams.set('t', plugin.defaultTopic);
  }
  return url.toString();
}

function toVideoItem(item: SyncnextItem, sourceId: string): VideoItem {
  return {
    vod_id: String(item.id || ''),
    vod_name: String(item.title || item.descriptionText || item.id || ''),
    vod_pic: item.coverURLString,
    vod_content: item.descriptionText,
    source: sourceId,
  };
}

export async function searchSyncnextSource(
  query: string,
  source: VideoSource,
  page = 1,
): Promise<VideoItem[]> {
  const plugin = pluginFromSource(source);
  if (!plugin) throw new Error('Unsupported Syncnext source');

  const items = asItems(await fetchJson(buildListUrl(plugin, query, page)));
  cacheItems(items);

  const filtered = plugin.supportsSearch
    ? items
    : items.filter((item) => {
        const haystack = `${item.title || ''} ${item.descriptionText || ''}`.toLowerCase();
        return haystack.includes(query.trim().toLowerCase());
      });

  return filtered
    .filter(item => item.id)
    .map(item => toVideoItem(item, source.id));
}

export async function getSyncnextVideoDetail(
  id: string | number,
  source: VideoSource,
): Promise<VideoDetail> {
  const plugin = pluginFromSource(source);
  if (!plugin) throw new Error('Unsupported Syncnext source');

  const detailUrl = new URL(`${SYNC_BASE}/${plugin.listEndpoint}`);
  detailUrl.searchParams.set('ids', String(id));

  const detailItems = asItems(await fetchJson(detailUrl.toString()));
  cacheItems(detailItems);
  const detail = detailItems[0];
  if (!detail) throw new Error('Syncnext detail not found');

  const episodeUrl = detail.episodeDetailURL || detail.id;
  if (!episodeUrl || !/^https?:\/\//i.test(episodeUrl)) {
    throw new Error('Syncnext episode URL missing');
  }

  const response = await fetchWithTimeout(episodeUrl, {
    headers: {
      Accept: 'application/vnd.apple.mpegurl, application/json, text/plain, */*',
      'User-Agent': UA,
      Referer: `${SYNC_BASE}/`,
    },
    redirect: 'follow',
    cache: 'no-store',
  }, 20000);
  const body = await response.text();
  if (!body.trim().startsWith('#EXTM3U')) {
    let reason = '';
    try {
      const parsed = JSON.parse(body);
      reason = parsed?.error?.message || parsed?.error || parsed?.message || '';
    } catch {
      reason = body.trim().slice(0, 120);
    }
    throw new Error(reason || `Syncnext playable URL unavailable (HTTP ${response.status})`);
  }

  const meta = itemCache.get(String(id)) || detail;
  return {
    vod_id: String(id),
    vod_name: String(meta.title || detail.title || id),
    vod_pic: meta.coverURLString || '',
    vod_content: meta.descriptionText,
    episodes: [{ name: '正片', url: response.url || episodeUrl, index: 0 }],
    source: source.id,
    source_code: 'syncnext',
  };
}

/**
 * Server-side smart source resolver.
 *
 * Given a title (and optionally known candidates), it searches the configured
 * VOD sources, resolves playable HLS manifests, validates the first media
 * segment and ranks the results by real quality (resolution / bitrate), not by
 * source name or latency alone.
 */

import type { VideoSource } from '@/lib/types';
import { parseEpisodes } from '@/lib/api/parsers';
import { buildTianyaSearchUrl, isTianyaSource, parseTianyaSearchHtml } from '@/lib/api/tianya-search';
import { getSyncnextVideoDetail, isSyncnextSource, searchSyncnextSource } from '@/lib/api/syncnext-sources';
import { isSameTitle, normalizeTitle, titleSimilarity } from '@/lib/utils/title-match';

export interface QualityInfo {
  label: string;
  height: number;
  width?: number;
  bitrateKbps?: number;
  estimated: boolean;
}

export interface SmartSourceResult {
  id: string;
  source: string;
  sourceName: string;
  title: string;
  episode: number;
  episodeName?: string;
  url: string;
  quality: QualityInfo;
  latencyMs: number;
  score: number;
  verified: true;
}

export interface SmartResolveInput {
  title: string;
  id?: string;
  source?: string;
  episode?: number;
  candidates?: Array<{ id: string | number; source: string; sourceName?: string; name?: string }>;
  sources?: VideoSource[];
  maxCandidates?: number;
  force?: boolean;
  deep?: boolean;
  exclude?: string[];
  excludeSources?: string[];
}

export interface SmartResolveOutput {
  success: boolean;
  best?: SmartSourceResult;
  current?: SmartSourceResult;
  ranked: SmartSourceResult[];
  attempted: number;
  elapsedMs: number;
  cached: boolean;
  tried: string[];
  searched: string[];
  exhausted: boolean;
  totalSources: number;
  deep?: boolean;
  error?: string;
}

interface RawCandidate {
  id: string;
  source: string;
  sourceName?: string;
  name?: string;
}

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PREFERRED_SOURCES = [
  'modu',
  'moduzy',
  'ruyi',
  'ikun',
  'hongniu',
  'jisu',
  'yilingba',
  'maoyan',
  'iqiyi',
  'wangwang',
  'baofeng',
  'lezi',
  'zuida',
  'wolong',
  'tianya',
  'guangsu',
  'haihua',
  'sanliuling',
  'wujin',
  'dytt',
  'feifancj2',
  'feifan',
];

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 240;
const DETAIL_TTL_MS = 5 * 60 * 1000;
const DETAIL_CACHE_MAX = 400;

const FAST_PROBE_CONCURRENCY = 8;
const DEEP_PROBE_CONCURRENCY = 12;
const FAST_PROBE_BUDGET_MS = 10000;
const DEEP_PROBE_BUDGET_MS = 22000;
const FAST_SEARCH_BUDGET_MS = 6500;
const DEEP_SEARCH_BUDGET_MS = 18000;

interface ProbeTimeouts {
  detail: number;
  playlist: number;
  segment: number;
}

const FAST_TIMEOUTS: ProbeTimeouts = { detail: 5500, playlist: 4500, segment: 4500 };
const DEEP_TIMEOUTS: ProbeTimeouts = { detail: 8000, playlist: 6000, segment: 6000 };

interface SourceHealth {
  okAt?: number;
  failAt?: number;
  okCount: number;
  failCount: number;
  lastMs?: number;
}

interface CacheEntry {
  at: number;
  value: SmartResolveOutput;
}

const globalForCache = globalThis as typeof globalThis & {
  __kvideoSmartResolveCache?: Map<string, CacheEntry>;
  __kvideoSmartResolveInflight?: Map<string, Promise<SmartResolveOutput>>;
  __kvideoEnvSources?: { at: number; sources: VideoSource[] };
  __kvideoDetailCache?: Map<string, { at: number; lines: DetailLine[] }>;
  __kvideoSourceHealth?: Map<string, SourceHealth>;
};

const resultCache = (globalForCache.__kvideoSmartResolveCache ||= new Map());
const inflight = (globalForCache.__kvideoSmartResolveInflight ||= new Map());
const detailCache = (globalForCache.__kvideoDetailCache ||= new Map());
const sourceHealth = (globalForCache.__kvideoSourceHealth ||= new Map());

function healthScore(id: string): number {
  const h = sourceHealth.get(id);
  if (!h) return 0;
  const now = Date.now();
  let score = 0;
  if (h.okAt && now - h.okAt < 30 * 60 * 1000) score += 500 - Math.min(400, (now - h.okAt) / 60000 * 2);
  // A single upstream hiccup must not bury a good source behind 80 others.
  if (h.failAt && now - h.failAt < 3 * 60 * 1000) score -= 60;
  if (h.okCount > 0) score += Math.min(150, h.okCount * 20);
  if (h.failCount > 0) score -= Math.min(60, h.failCount * 10);
  return score;
}

function markSource(id: string, ok: boolean, latencyMs?: number): void {
  const now = Date.now();
  const entry = sourceHealth.get(id) || { okCount: 0, failCount: 0 };
  if (ok) {
    entry.okAt = now;
    entry.okCount += 1;
    entry.lastMs = latencyMs;
  } else {
    entry.failAt = now;
    entry.failCount += 1;
  }
  sourceHealth.set(id, entry);
}

function cleanSource(source: Partial<VideoSource>): VideoSource | null {
  if (!source || typeof source.id !== 'string' || typeof source.baseUrl !== 'string') return null;
  if (!/^(https?|syncnext):\/\//i.test(source.baseUrl)) return null;
  return {
    id: source.id,
    name: source.name || source.id,
    baseUrl: source.baseUrl.replace(/\/+$/, ''),
    searchPath: source.searchPath || '',
    detailPath: source.detailPath || '',
    headers: source.headers && typeof source.headers === 'object' ? source.headers : undefined,
    enabled: source.enabled !== false,
    priority: typeof source.priority === 'number' ? source.priority : 50,
    group: source.group === 'premium' ? 'premium' : 'normal',
  };
}

function dedupeSources(sources: Array<Partial<VideoSource>>): VideoSource[] {
  const map = new Map<string, VideoSource>();
  for (const item of sources) {
    const clean = cleanSource(item);
    if (!clean || clean.enabled === false) continue;
    if (!map.has(clean.id)) map.set(clean.id, clean);
  }
  return Array.from(map.values());
}

async function fetchJson(url: string, timeout = 5000): Promise<unknown> {
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json,*/*' },
    signal: AbortSignal.timeout(timeout),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Read the source list from the same SUBSCRIPTION_SOURCES env the UI uses. */
export async function loadEnvSources(): Promise<VideoSource[]> {
  const cached = globalForCache.__kvideoEnvSources;
  if (cached && Date.now() - cached.at < 5 * 60 * 1000 && cached.sources.length > 0) {
    return cached.sources;
  }

  const raw = (process.env.SUBSCRIPTION_SOURCES || process.env.NEXT_PUBLIC_SUBSCRIPTION_SOURCES || '').trim();
  if (!raw) return [];
  const urls = raw.split(',').map(item => item.trim()).filter(item => /^https?:\/\//i.test(item));
  const all: VideoSource[] = [];

  await Promise.all(
    urls.map(async url => {
      try {
        const data: any = await fetchJson(url);
        const list = Array.isArray(data) ? data : data?.sources || data?.list || [];
        if (Array.isArray(list)) {
          for (const item of list) {
            const clean = cleanSource(item);
            if (clean) all.push(clean);
          }
        }
      } catch (error) {
        console.warn('[smart-resolve] subscription load failed', url, error);
      }
    })
  );

  const sources = dedupeSources(all);
  if (sources.length > 0) {
    globalForCache.__kvideoEnvSources = { at: Date.now(), sources };
  }
  return sources;
}

function orderedSources(sources: VideoSource[]): VideoSource[] {
  return [...sources].sort((a, b) => {
    const healthDiff = healthScore(b.id) - healthScore(a.id);
    if (healthDiff !== 0) return healthDiff;
    const ai = PREFERRED_SOURCES.indexOf(a.id);
    const bi = PREFERRED_SOURCES.indexOf(b.id);
    if (ai !== -1 || bi !== -1) {
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      if (ai !== bi) return ai - bi;
    }
    return (a.priority || 50) - (b.priority || 50);
  });
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const output: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      output[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return output;
}

function buildUrl(source: VideoSource, path: string, params: Record<string, string>): URL {
  const base = `${source.baseUrl.replace(/\/+$/, '')}${path || ''}`;
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url;
}

interface DetailEpisode {
  name: string;
  url: string;
  index: number;
}

interface DetailLine {
  name: string;
  episodes: DetailEpisode[];
  hasHls: boolean;
}

function isHlsUrl(url: string): boolean {
  return /\.m3u8(\?|$)/i.test(url);
}

/**
 * Some upstreams expose several `vod_play_from` lines for the same title:
 * a `/share/` or `/play/` web page under an `m3u8` label, a dead CDN edge,
 * and a working HLS line. Fetch every HLS-capable line instead of taking
 * only the first one, so one broken line does not mark the whole source dead.
 */
async function fetchEpisodeLines(
  id: string,
  source: VideoSource,
  signal: AbortSignal,
  timeout = 5500
): Promise<DetailLine[]> {
  const cacheKey = `${source.id}:${id}`;
  const cached = detailCache.get(cacheKey);
  if (cached && Date.now() - cached.at < DETAIL_TTL_MS) return cached.lines;

  if (isSyncnextSource(source)) {
    const detail = await getSyncnextVideoDetail(id, source);
    const episodes = detail.episodes.map((episode, index) => ({
      name: episode.name,
      url: episode.url,
      index,
    }));
    return [{ name: source.name, episodes, hasHls: true }];
  }

  const url = buildUrl(source, source.detailPath || '', { ac: 'detail', ids: id });
  const response = await fetch(url.toString(), {
    headers: { 'User-Agent': UA, ...(source.headers || {}) },
    signal: mergeSignal(signal, timeout),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`detail HTTP ${response.status}`);
  const data: any = await response.json();
  if (data?.code !== 1 && data?.code !== 0) throw new Error(data?.msg || 'bad detail response');
  const item = Array.isArray(data?.list) ? data.list[0] : null;
  if (!item) throw new Error('empty detail');

  const playFrom = String(item.vod_play_from || '').split('$$$').map((code: string) => code.trim());
  const playUrls = String(item.vod_play_url || '').split('$$$');
  const lines: DetailLine[] = [];
  const total = Math.min(playFrom.length, playUrls.length);
  for (let i = 0; i < total; i += 1) {
    const episodes = parseEpisodes(playUrls[i] || '')
      .map((episode, index) => {
        const raw = episode.url || '';
        const url = raw.startsWith('//') ? `https:${raw}` : raw;
        return { name: episode.name, url, index };
      })
      .filter(episode => /^https?:\/\//i.test(episode.url));
    const hasHls = episodes.some(episode => isHlsUrl(episode.url));
    // Pseudo-HLS lines (/share/..., /play/...) are kept as a last resort so
    // a non-standard URL that still serves HLS is not lost, but real .m3u8
    // lines are always probed first.
    lines.push({ name: playFrom[i] || `line${i + 1}`, episodes, hasHls });
  }
  // Stable sort: real HLS first, then m3u8/hls-labelled lines.
  lines.sort(
    (a, b) =>
      Number(b.hasHls) - Number(a.hasHls) ||
      Number(/m3u8|hls/i.test(b.name)) - Number(/m3u8|hls/i.test(a.name))
  );
  if (lines.length > 0) {
    detailCache.set(cacheKey, { at: Date.now(), lines });
    if (detailCache.size > DETAIL_CACHE_MAX) {
      const oldest = detailCache.keys().next().value;
      if (oldest) detailCache.delete(oldest);
    }
  }
  return lines;
}

function mergeSignal(outer: AbortSignal, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([outer, timeoutSignal]);
  return timeoutSignal;
}

function parseAttributes(line: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line))) {
    attrs[match[1].toUpperCase()] = match[2].replace(/^"|"$/g, '');
  }
  return attrs;
}

interface Variant {
  url: string;
  width?: number;
  height?: number;
  bandwidth?: number;
}

interface MediaPlaylist {
  firstSegment: string;
  firstDuration: number;
}

function parseMaster(text: string, baseUrl: string): Variant[] {
  const lines = text.split(/\r?\n/);
  const variants: Variant[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
    let next = i + 1;
    while (next < lines.length && (!lines[next].trim() || lines[next].trim().startsWith('#'))) next += 1;
    const target = lines[next]?.trim();
    if (!target) continue;
    let width: number | undefined;
    let height: number | undefined;
    if (attrs.RESOLUTION) {
      const [w, h] = attrs.RESOLUTION.toLowerCase().split('x').map(Number);
      if (Number.isFinite(w) && Number.isFinite(h)) {
        width = w;
        height = h;
      }
    }
    const bandwidth = attrs.BANDWIDTH ? Number(attrs.BANDWIDTH) : undefined;
    variants.push({
      url: new URL(target, baseUrl).toString(),
      width,
      height,
      bandwidth: Number.isFinite(bandwidth) ? bandwidth : undefined,
    });
    i = next;
  }
  return variants;
}

function parseMedia(text: string, baseUrl: string): MediaPlaylist | null {
  const lines = text.split(/\r?\n/);
  let duration = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line.startsWith('#EXTINF:')) {
      duration = Number(line.slice('#EXTINF:'.length).split(',')[0]) || 0;
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    try {
      return { firstSegment: new URL(line, baseUrl).toString(), firstDuration: duration };
    } catch {
      return null;
    }
  }
  return null;
}

interface ProbeResult {
  quality: QualityInfo;
  latencyMs: number;
  manifestUrl: string;
}

function qualityFrom(height: number | undefined, width: number | undefined, bandwidth: number | undefined): QualityInfo | null {
  if (height && height > 0) {
    const label =
      height >= 2160 ? '4K' : height >= 1440 ? '2K' : height >= 1080 ? '1080P' : height >= 720 ? '720P' : height >= 480 ? '480P' : '标清';
    return {
      label,
      height,
      width,
      bitrateKbps: bandwidth ? Math.round(bandwidth / 1000) : undefined,
      estimated: false,
    };
  }
  return null;
}

function qualityFromBitrate(bitrateKbps: number | undefined): QualityInfo {
  if (!bitrateKbps || bitrateKbps <= 0) return { label: '可用', height: 0, estimated: true };
  // Typical HLS ladder: ~4 Mbps 1080p, ~2 Mbps 720p, ~1 Mbps 480p. Declared
  // RESOLUTION in a master playlist always wins over this estimate.
  if (bitrateKbps >= 4000) return { label: '超清', height: 1080, bitrateKbps, estimated: true };
  if (bitrateKbps >= 2000) return { label: '高清', height: 720, bitrateKbps, estimated: true };
  if (bitrateKbps >= 1000) return { label: '标清', height: 480, bitrateKbps, estimated: true };
  return { label: '流畅', height: 360, bitrateKbps, estimated: true };
}

async function fetchPlaylist(
  url: string,
  source: VideoSource,
  signal: AbortSignal,
  timeout = 5000,
  maxBytes = 0
) {
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, ...(source.headers || {}) },
    signal: mergeSignal(signal, timeout),
    cache: 'no-store',
    redirect: 'follow',
  });
  if (!response.ok) throw new Error(`manifest HTTP ${response.status}`);
  let text: string;
  if (maxBytes > 0 && response.body) {
    // Some VOD media playlists are hundreds of KB. The first segment sits in
    // the first few lines, so stop reading early instead of downloading it all.
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    try {
      while (received < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          received += value.length;
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    text = new TextDecoder().decode(merged);
  } else {
    text = await response.text();
  }
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('not an m3u8');
  return text;
}

async function probeSegment(
  segmentUrl: string,
  duration: number,
  source: VideoSource,
  signal: AbortSignal,
  timeoutMs = 5000
): Promise<{ ok: boolean; bitrateKbps?: number }> {
  const headers: Record<string, string> = { 'User-Agent': UA, Range: 'bytes=0-4095', ...(source.headers || {}) };
  let response = await fetch(segmentUrl, {
    headers,
    signal: mergeSignal(signal, timeoutMs),
    cache: 'no-store',
    redirect: 'follow',
  });

  if (response.status === 405 || response.status === 416 || response.status === 400) {
    const retryHeaders: Record<string, string> = { 'User-Agent': UA, ...(source.headers || {}) };
    response = await fetch(segmentUrl, {
      headers: retryHeaders,
      signal: mergeSignal(signal, timeoutMs),
      cache: 'no-store',
      redirect: 'follow',
    });
  }

  if (response.status !== 200 && response.status !== 206) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false };
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/json')) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false };
  }

  const contentRange = response.headers.get('content-range') || '';
  const contentLength = Number(response.headers.get('content-length') || 0);
  let totalBytes = 0;
  const rangeMatch = contentRange.match(/\/(\d+)$/);
  if (rangeMatch) totalBytes = Number(rangeMatch[1]);
  else if (response.status === 200 && contentLength > 0) totalBytes = contentLength;

  let bytes: Uint8Array | undefined;
  if (response.body) {
    const reader = response.body.getReader();
    try {
      const chunk = await reader.read();
      bytes = chunk.value;
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  if (!bytes || bytes.length < 188) return { ok: false };
  if (bytes[0] === 0x3c) return { ok: false }; // '<' => HTML error page
  // MPEG-TS sync byte, fMP4 boxes or plain binary payloads are all acceptable.
  const looksBinary = bytes[0] === 0x47 || bytes[0] === 0x00 || bytes.length >= 376;
  if (!looksBinary) return { ok: false };

  const bitrateKbps =
    totalBytes > 0 && duration > 0 ? Math.round((totalBytes * 8) / duration / 1000) : undefined;
  return { ok: true, bitrateKbps };
}

async function probeManifest(
  manifestUrl: string,
  source: VideoSource,
  signal: AbortSignal,
  timeouts: ProbeTimeouts
): Promise<ProbeResult> {
  const started = Date.now();
  // A 64KB cap is plenty for a master playlist with dozens of variants.
  const masterText = await fetchPlaylist(manifestUrl, source, signal, timeouts.playlist, 65536);

  if (masterText.includes('#EXT-X-STREAM-INF:')) {
    const variants = parseMaster(masterText, manifestUrl)
      .filter(variant => variant.height || variant.bandwidth)
      .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0))
      .slice(0, 3);

    // Probe the best variants in parallel: worst case one timeout, not three.
    const attempts = await Promise.allSettled(
      variants.map(async variant => {
        const mediaText = await fetchPlaylist(variant.url, source, signal, timeouts.playlist, 8192);
        const media = parseMedia(mediaText, variant.url);
        if (!media) throw new Error('no media segment');
        const segment = await probeSegment(media.firstSegment, media.firstDuration, source, signal, timeouts.segment);
        if (!segment.ok) throw new Error('segment blocked');
        const declared = qualityFrom(variant.height, variant.width, variant.bandwidth);
        const quality = declared || qualityFromBitrate(segment.bitrateKbps);
        return { quality, latencyMs: Date.now() - started, manifestUrl: variant.url } as ProbeResult;
      })
    );
    const playable = attempts
      .filter((item): item is PromiseFulfilledResult<ProbeResult> => item.status === 'fulfilled')
      .map(item => item.value)
      .sort(
        (a, b) =>
          (b.quality.height || 0) - (a.quality.height || 0) ||
          (b.quality.bitrateKbps || 0) - (a.quality.bitrateKbps || 0) ||
          a.latencyMs - b.latencyMs
      );
    if (playable.length > 0) return playable[0];
    const firstError = attempts.find(item => item.status === 'rejected') as PromiseRejectedResult | undefined;
    throw firstError?.reason instanceof Error ? firstError.reason : new Error('no playable variant');
  }

  const media = parseMedia(masterText, manifestUrl);
  if (!media) throw new Error('no media segment');
  const segment = await probeSegment(media.firstSegment, media.firstDuration, source, signal, timeouts.segment);
  if (!segment.ok) throw new Error('segment blocked');
  return {
    quality: qualityFromBitrate(segment.bitrateKbps),
    latencyMs: Date.now() - started,
    manifestUrl,
  };
}

function pickEpisode(episodes: DetailEpisode[], wanted: number): DetailEpisode | null {
  if (episodes.length === 0) return null;
  const m3u8 = episodes.filter(episode => /\.m3u8(\?|$)/i.test(episode.url));
  const pool = m3u8.length > 0 ? m3u8 : episodes;
  // Never silently play the last episode when the requested one is missing.
  if (wanted > 0 && pool.length <= wanted) return null;
  const index = Math.min(Math.max(wanted, 0), pool.length - 1);
  return pool[index] && /^https?:\/\//i.test(pool[index].url) ? pool[index] : null;
}

function sourceBonus(sourceId: string): number {
  const index = PREFERRED_SOURCES.indexOf(sourceId);
  if (index === -1) return 0;
  return Math.max(0, 600 - index * 30);
}

async function probeCandidate(
  candidate: RawCandidate,
  source: VideoSource,
  episodeIndex: number,
  parentSignal: AbortSignal,
  timeouts: ProbeTimeouts
): Promise<SmartSourceResult | null> {
  const controller = new AbortController();
  const initialMs = Math.round((timeouts.detail + (timeouts.playlist + timeouts.segment) * 3) * 1.6);
  let timer = setTimeout(() => controller.abort(), initialMs);
  const signal =
    typeof AbortSignal.any === 'function'
      ? AbortSignal.any([parentSignal, controller.signal])
      : controller.signal;
  const started = Date.now();
  try {
    const lines = await fetchEpisodeLines(candidate.id, source, signal, timeouts.detail);
    if (lines.length === 0) throw new Error('no HLS line');

    // Every HLS line is a separate chance. Reset the per-candidate watchdog
    // so a source with several lines is not cut off after the first timeout.
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(),
      Math.round((timeouts.playlist + timeouts.segment) * Math.min(lines.length, 6) * 1.3)
    );

    let lastError: Error | null = null;
    for (const line of lines) {
      if (parentSignal.aborted || controller.signal.aborted) break;
      const episode = pickEpisode(line.episodes, episodeIndex);
      if (!episode) continue;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const probe = await probeManifest(episode.url, source, signal, timeouts);
          const quality = probe.quality;
          const latencyMs = Date.now() - started;
          const score =
            quality.height * 10000 +
            (quality.bitrateKbps || 0) * 2 +
            sourceBonus(source.id) +
            healthScore(source.id) -
            Math.min(latencyMs, 15000) / 5;
          markSource(source.id, true, latencyMs);
          return {
            id: candidate.id,
            source: source.id,
            sourceName: source.name,
            title: candidate.name || '',
            episode: episode.index,
            episodeName: episode.name,
            url: episode.url,
            quality,
            latencyMs,
            score,
            verified: true,
          };
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          const aborted = parentSignal.aborted || controller.signal.aborted;
          const message = lastError.message;
          // CDN edges intermittently reset connections or drop the first
          // request; retry that same line once before moving on.
          const transient =
            /fetch failed|ECONNRESET|ECONNREFUSED|socket|terminated|other side closed|UND_ERR/i.test(
              message
            );
          if (attempt === 0 && !aborted && transient) {
            await new Promise(resolve => setTimeout(resolve, 200));
            continue;
          }
          if (!aborted) {
            console.warn(
              '[smart-resolve] line failed',
              candidate.source,
              candidate.id,
              line.name,
              `${Date.now() - started}ms`,
              message
            );
          }
          break;
        }
      }
    }

    const aborted = parentSignal.aborted || controller.signal.aborted;
    // Budget aborts and timeouts say nothing about source quality.
    if (!aborted && !(lastError && lastError.name === 'AbortError')) {
      markSource(source.id, false);
    }
    console.warn(
      '[smart-resolve] probe failed',
      candidate.source,
      candidate.id,
      `${Date.now() - started}ms`,
      lastError?.message || 'no playable line'
    );
    return null;
  } catch (error) {
    const aborted = parentSignal.aborted || controller.signal.aborted;
    if (!aborted && !(error instanceof Error && error.name === 'AbortError')) {
      markSource(source.id, false);
    }
    console.warn(
      '[smart-resolve] probe failed',
      candidate.source,
      candidate.id,
      `${Date.now() - started}ms`,
      error instanceof Error ? error.message : String(error)
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function searchCandidate(
  title: string,
  source: VideoSource,
  signal: AbortSignal,
  timeoutMs = 4500
): Promise<RawCandidate[]> {
  let list: any[];
  if (isSyncnextSource(source)) {
    list = await searchSyncnextSource(title, source, 1);
  } else if (isTianyaSource(source)) {
    const response = await fetch(buildTianyaSearchUrl(title, 1), {
      headers: { 'User-Agent': UA, ...(source.headers || {}) },
      signal: mergeSignal(signal, timeoutMs),
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`search HTTP ${response.status}`);
    list = parseTianyaSearchHtml(await response.text(), source.id);
  } else {
    const url = buildUrl(source, source.searchPath || '', { ac: 'detail', wd: title, pg: '1' });
    const response = await fetch(url.toString(), {
      headers: { 'User-Agent': UA, ...(source.headers || {}) },
      signal: mergeSignal(signal, timeoutMs),
      cache: 'no-store',
    });
    // Anything that is not a real answer must throw: an HTTP error or a broken
    // JSON body is "could not ask", NOT "this source does not have the title".
    if (!response.ok) throw new Error(`search HTTP ${response.status}`);
    const data: any = await response.json();
    list = Array.isArray(data?.list) ? data.list : [];
  }
  const variantPattern = /(解说|预告|花絮|片段|速看|混剪|盘点|彩蛋)/;
  const queryIsVariant = variantPattern.test(title);
  const scored: Array<{ item: any; score: number }> = [];
  for (const item of list) {
    const name = String(item?.vod_name || '');
    // Never auto-switch a movie to its commentary / trailer / recap edit.
    if (!queryIsVariant && variantPattern.test(name)) continue;
    const score = titleSimilarity(title, name);
    if (score >= 0.78) scored.push({ item, score });
  }
  if (scored.length === 0) return [];
  scored.sort((a, b) => b.score - a.score);
  // A top match can itself be a dead record. Keep the next few same-title
  // releases (up to 3) so the caller can probe past a 404 to a live one.
  const threshold = Math.max(0.78, scored[0].score - 0.08);
  const picked: RawCandidate[] = [];
  const seenIds = new Set<string>();
  for (const entry of scored) {
    if (entry.score < threshold) break;
    const id = String(entry.item.vod_id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    picked.push({
      id,
      source: source.id,
      sourceName: source.name,
      name: entry.item.vod_name,
    });
    if (picked.length >= 3) break;
  }
  return picked;
}

function dedupeCandidates(items: RawCandidate[]): RawCandidate[] {
  const map = new Map<string, RawCandidate>();
  for (const item of items) {
    if (!item || item.id === undefined || !item.source) continue;
    const key = `${item.source}:${item.id}`;
    if (!map.has(key)) map.set(key, { ...item, id: String(item.id) });
  }
  return Array.from(map.values());
}

export async function resolveSmartSource(input: SmartResolveInput): Promise<SmartResolveOutput> {
  const started = Date.now();
  const title = (input.title || '').trim();
  const episodeIndex = Math.max(0, Number(input.episode) || 0);
  const deep = Boolean(input.deep);
  // Key only by title + episode so a search-page prefetch and the player's
  // follow-up request share the same cache entry.
  const key = `${normalizeTitle(title)}|${episodeIndex}`;

  if (input.force) resultCache.delete(key);
  const cached = resultCache.get(key);
  if (!input.force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return { ...cached.value, cached: true };
  }
  const running = inflight.get(key);
  if (running) return running;

  const job = (async (): Promise<SmartResolveOutput> => {
    try {
      const exclude = new Set((input.exclude || []).map(String));
      const excludeSources = new Set((input.excludeSources || []).map(String));
      const excludedSources = new Set((input.exclude || []).map(item => String(item).split(':')[0]));
      const tried: string[] = [];
      const retryable = new Set<string>();
      const searched: string[] = [];

      // Client settings can be stale (or intentionally minimal), so always
      // merge the server-side subscription list. Client entries win on id.
      const clientSources = dedupeSources(Array.isArray(input.sources) ? input.sources : []);
      const envSources = await loadEnvSources();
      const sources = dedupeSources([...clientSources, ...envSources]);
      const byId = new Map(sources.map(source => [source.id, source]));
      const ordered = orderedSources(sources);

      const raw: RawCandidate[] = [];
      if (input.id && input.source && byId.has(input.source)) {
        raw.push({ id: String(input.id), source: input.source, name: title });
      }
      for (const item of input.candidates || []) {
        if (byId.has(item.source)) {
          raw.push({
            id: String(item.id),
            source: item.source,
            sourceName: item.sourceName,
            name: item.name || title,
          });
        }
      }
      const candidates = dedupeCandidates(raw).filter(item => !exclude.has(`${item.source}:${item.id}`));

      const probeLimit = Math.min(Math.max(input.maxCandidates || (deep ? 24 : 12), 2), deep ? 24 : 12);
      const sourceOrder = (id: string) => {
        const index = PREFERRED_SOURCES.indexOf(id);
        return index === -1 ? 1000 : index;
      };
      const queue: RawCandidate[] = dedupeCandidates(candidates)
        .sort((a, b) => sourceOrder(a.source) - sourceOrder(b.source))
        .slice(0, probeLimit);
      const seen = new Set(queue.map(item => `${item.source}:${item.id}`));

      const budget = deep ? DEEP_PROBE_BUDGET_MS : FAST_PROBE_BUDGET_MS;
      const concurrency = deep ? DEEP_PROBE_CONCURRENCY : FAST_PROBE_CONCURRENCY;
      const timeouts = deep ? DEEP_TIMEOUTS : FAST_TIMEOUTS;
      const searchBudget = Math.min(deep ? DEEP_SEARCH_BUDGET_MS : FAST_SEARCH_BUDGET_MS, budget);
      const searchTimeout = deep ? 6000 : 4000;
      const searchConcurrency = deep ? 12 : 12;

      // Search runs in parallel with probing. Only sources NOT covered by a
      // known candidate are searched; a source previously searched and found
      // empty is passed in `excludeSources` by the client and skipped.
      const searchPool = ordered.filter(
        source => !excludeSources.has(source.id) && !excludedSources.has(source.id)
      );
      const shouldSearch = Boolean(title) && searchPool.length > 0;

      const controller = new AbortController();
      const globalTimer = setTimeout(() => controller.abort(), budget + 1500);
      const probed: SmartSourceResult[] = [];
      let ranked: SmartSourceResult[] = [];
      const inflightKeys = new Set<string>();
      let active = 0;
      let completed = 0;
      let released = false;
      let release: (() => void) | null = null;
      let searchDone = !shouldSearch;
      let cutShort = false;

      const early = new Promise<void>(resolve => {
        release = resolve;
      });
      const finish = () => {
        if (!released) {
          released = true;
          release?.();
        }
      };
      let graceTimer: ReturnType<typeof setTimeout> | null = null;

      const noteResult = () => {
        const bestHeight = probed.reduce((max, item) => Math.max(max, item.quality.height || 0), 0);
        if (bestHeight >= 1080 && completed >= 2) finish();
        else if (bestHeight >= 720 && !graceTimer) {
          graceTimer = setTimeout(finish, deep ? 1500 : 2000);
        } else if (bestHeight > 0 && !graceTimer) {
          // A verified lower-quality source beats a black screen; stop the
          // sweep soon instead of burning the whole budget chasing 1080P.
          graceTimer = setTimeout(finish, 6000);
        }
      };

      const pump = () => {
        if (released) return;
        while (active < concurrency && queue.length > 0) {
          const candidate = queue.shift()!;
          const key = `${candidate.source}:${candidate.id}`;
          if (exclude.has(key) || tried.includes(key)) continue;
          const source = byId.get(candidate.source);
          if (!source) continue;
          active += 1;
          tried.push(key);
          inflightKeys.add(key);
          probeCandidate(candidate, source, episodeIndex, controller.signal, timeouts)
            .then(result => {
              completed += 1;
              if (result) {
                probed.push(result);
                noteResult();
              } else if (!deep) {
                // Fast-round timeouts are often just cold upstreams. Never
                // blacklist a source because the quick pass ran out of time;
                // the deep round retries it with longer timeouts.
                retryable.add(key);
              } else if (controller.signal.aborted && probed.length === 0) {
                retryable.add(key);
              }
            })
            .catch(() => {
              completed += 1;
            })
            .finally(() => {
              inflightKeys.delete(key);
              active -= 1;
              pump();
              if (searchDone && active === 0 && queue.length === 0) finish();
            });
        }
        if (searchDone && active === 0 && queue.length === 0) finish();
      };

      const searchDeadline = Date.now() + searchBudget;
      const searchWork = (async () => {
        if (!shouldSearch) return;
        let cursor = 0;
        const worker = async (): Promise<void> => {
          while (!released) {
            const remaining = searchDeadline - Date.now();
            if (remaining < 700) return;
            const index = cursor++;
            if (index >= searchPool.length) return;
            const source = searchPool[index];
            let hits: RawCandidate[] = [];
            let ok = false;
            for (let attempt = 0; attempt < 2 && !ok; attempt += 1) {
              try {
                hits = await searchCandidate(
                  title,
                  source,
                  controller.signal,
                  Math.min(searchTimeout, remaining)
                );
                ok = true;
              } catch {
                if (controller.signal.aborted || released) return;
                if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 200));
              }
            }
            if (released) return;
            if (!ok) {
              // Both tries failed: do not claim the source has no such title,
              // but it cannot be probed this round either.
              if (!searched.includes(source.id)) searched.push(source.id);
              continue;
            }
            if (hits.length === 0) {
              if (!searched.includes(source.id)) searched.push(source.id);
              continue;
            }
            let queued = 0;
            for (const hit of hits) {
              const hitKey = `${hit.source}:${hit.id}`;
              if (exclude.has(hitKey) || tried.includes(hitKey)) continue;
              if (!seen.has(hitKey)) {
                seen.add(hitKey);
                queue.push(hit);
                queued += 1;
              }
            }
            if (queued > 0) pump();
            else if (!searched.includes(source.id)) searched.push(source.id);
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(searchConcurrency, searchPool.length) }, () => worker())
        );
      })().finally(() => {
        searchDone = true;
        pump();
      });

      pump();
      const raceOutcome = await Promise.race([
        early.then(() => 'early' as const),
        new Promise<'budget'>(resolve => setTimeout(() => resolve('budget'), budget)),
      ]);
      if (raceOutcome === 'budget' && (active > 0 || queue.length > 0)) {
        // The budget cut live probes: do not pretend those sources were tried.
        cutShort = true;
        for (const key of inflightKeys) retryable.add(key);
      }
      finish();
      if (graceTimer) clearTimeout(graceTimer);
      ranked = [...probed].sort((a, b) => b.score - a.score);
      // Give the search workers a moment to record their outcomes, then abort.
      await Promise.race([searchWork, new Promise(resolve => setTimeout(resolve, 1200))]);
      clearTimeout(globalTimer);
      controller.abort();

      const effectiveTried = tried.filter(item => !retryable.has(item));
      const attempted = tried.length;
      const triedSources = new Set(effectiveTried.map(item => item.split(':')[0]));
      const queueSources = new Set(queue.map(item => item.source));
      // Sources that produced a hit we did not get to probe must stay eligible
      // for the next round, so exclude them from `searched`/coverage.
      const searchedOut = searched.filter(id => !triedSources.has(id) && !queueSources.has(id));
      const covered = new Set<string>([
        ...excludeSources,
        ...excludedSources,
        ...searchedOut,
        ...triedSources,
        ...queueSources,
      ]);
      const exhaustedNow =
        deep &&
        !cutShort &&
        queue.length === 0 &&
        active === 0 &&
        sources.every(source => covered.has(source.id));

      // A fast round can lose every probe to a short proxy/upstream burst.
      // Give the two most trusted candidates a very short second chance before
      // the client escalates to a deep round.
      if (ranked.length === 0 && !deep) {
        const retryController = new AbortController();
        const retryTimer = setTimeout(() => retryController.abort(), 4500);
        try {
          const retried: SmartSourceResult[] = [];
          await mapLimit(candidates.slice(0, 2), 2, async candidate => {
            const source = byId.get(candidate.source);
            if (!source) return null;
            const result = await probeCandidate(
              candidate,
              source,
              episodeIndex,
              retryController.signal,
              FAST_TIMEOUTS
            );
            if (result) retried.push(result);
            return result;
          });
          ranked = [...retried].sort((a, b) => b.score - a.score);
        } catch {
          // keep the empty result
        } finally {
          clearTimeout(retryTimer);
          retryController.abort();
        }
      }

      const current = ranked.find(
        item => item.id === String(input.id || '') && item.source === (input.source || '')
      );

      const output: SmartResolveOutput = {
        success: ranked.length > 0,
        best: ranked[0],
        current,
        ranked: ranked.slice(0, 8),
        attempted,
        elapsedMs: Date.now() - started,
        cached: false,
        tried: effectiveTried,
        searched: searchedOut,
        exhausted: exhaustedNow && ranked.length === 0,
        totalSources: sources.length,
        deep,
      };

      if (ranked.length > 0) {
        resultCache.set(key, { at: Date.now(), value: output });
        if (resultCache.size > CACHE_MAX) {
          const oldest = resultCache.keys().next().value;
          if (oldest) resultCache.delete(oldest);
        }
      }
      return output;
    } catch (error) {
      return {
        success: false,
        ranked: [],
        attempted: 0,
        elapsedMs: Date.now() - started,
        cached: false,
        tried: [],
        searched: [],
        exhausted: false,
        totalSources: 0,
        deep,
        error: error instanceof Error ? error.message : 'resolve failed',
      };
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, job);
  return job;
}

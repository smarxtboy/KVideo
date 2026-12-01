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
}

export interface SmartResolveOutput {
  success: boolean;
  best?: SmartSourceResult;
  current?: SmartSourceResult;
  ranked: SmartSourceResult[];
  attempted: number;
  elapsedMs: number;
  cached: boolean;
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
  'feifan',
];

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 240;
const PROBE_CONCURRENCY = 4;
const PROBE_BUDGET_MS = 11000;
const SEARCH_BUDGET_MS = 6000;

interface CacheEntry {
  at: number;
  value: SmartResolveOutput;
}

const globalForCache = globalThis as typeof globalThis & {
  __kvideoSmartResolveCache?: Map<string, CacheEntry>;
  __kvideoSmartResolveInflight?: Map<string, Promise<SmartResolveOutput>>;
  __kvideoEnvSources?: { at: number; sources: VideoSource[] };
};

const resultCache = (globalForCache.__kvideoSmartResolveCache ||= new Map());
const inflight = (globalForCache.__kvideoSmartResolveInflight ||= new Map());

function cleanSource(source: Partial<VideoSource>): VideoSource | null {
  if (!source || typeof source.id !== 'string' || typeof source.baseUrl !== 'string') return null;
  if (!/^https?:\/\//i.test(source.baseUrl)) return null;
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

async function fetchEpisodes(
  id: string,
  source: VideoSource,
  signal: AbortSignal,
  timeout = 5500
): Promise<DetailEpisode[]> {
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

  const playFrom = String(item.vod_play_from || '').split('$$$');
  const playUrls = String(item.vod_play_url || '').split('$$$');
  let selected = 0;
  const m3u8Index = playFrom.findIndex((code: string) => /m3u8|hls/i.test(code));
  if (m3u8Index >= 0 && m3u8Index < playUrls.length) selected = m3u8Index;
  else {
    const urlIndex = playUrls.findIndex((line: string) => /\.m3u8/i.test(line));
    if (urlIndex >= 0) selected = urlIndex;
  }
  const episodes = parseEpisodes(playUrls[selected] || '');
  return episodes.map((episode, index) => ({ name: episode.name, url: episode.url, index }));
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
  signal: AbortSignal
): Promise<{ ok: boolean; bitrateKbps?: number }> {
  const headers: Record<string, string> = { 'User-Agent': UA, Range: 'bytes=0-4095', ...(source.headers || {}) };
  let response = await fetch(segmentUrl, {
    headers,
    signal: mergeSignal(signal, 4500),
    cache: 'no-store',
    redirect: 'follow',
  });

  if (response.status === 405 || response.status === 416 || response.status === 400) {
    const retryHeaders: Record<string, string> = { 'User-Agent': UA, ...(source.headers || {}) };
    response = await fetch(segmentUrl, {
      headers: retryHeaders,
      signal: mergeSignal(signal, 4500),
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
  signal: AbortSignal
): Promise<ProbeResult> {
  const started = Date.now();
  const masterText = await fetchPlaylist(manifestUrl, source, signal, 5000, 65536);

  if (masterText.includes('#EXT-X-STREAM-INF:')) {
    const variants = parseMaster(masterText, manifestUrl)
      .filter(variant => variant.height || variant.bandwidth)
      .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));

    let lastError: unknown;
    for (const variant of variants.slice(0, 4)) {
      try {
        const mediaText = await fetchPlaylist(variant.url, source, signal, 4500, 8192);
        const media = parseMedia(mediaText, variant.url);
        if (!media) continue;
        const segment = await probeSegment(media.firstSegment, media.firstDuration, source, signal);
        if (!segment.ok) continue;
        const declared = qualityFrom(variant.height, variant.width, variant.bandwidth);
        const quality = declared || qualityFromBitrate(segment.bitrateKbps);
        return { quality, latencyMs: Date.now() - started, manifestUrl: variant.url };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('no playable variant');
  }

  const media = parseMedia(masterText, manifestUrl);
  if (!media) throw new Error('no media segment');
  const segment = await probeSegment(media.firstSegment, media.firstDuration, source, signal);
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
  parentSignal: AbortSignal
): Promise<SmartSourceResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_BUDGET_MS);
  const signal =
    typeof AbortSignal.any === 'function'
      ? AbortSignal.any([parentSignal, controller.signal])
      : controller.signal;
  const started = Date.now();
  try {
    const episodes = await fetchEpisodes(candidate.id, source, signal);
    const episode = pickEpisode(episodes, episodeIndex);
    if (!episode) return null;
    const probe = await probeManifest(episode.url, source, signal);
    const quality = probe.quality;
    const latencyMs = Date.now() - started;
    const score =
      quality.height * 10000 +
      (quality.bitrateKbps || 0) * 2 +
      sourceBonus(source.id) -
      Math.min(latencyMs, 15000) / 5;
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
  signal: AbortSignal
): Promise<RawCandidate | null> {
  try {
    const url = buildUrl(source, source.searchPath || '', { ac: 'detail', wd: title, pg: '1' });
    const response = await fetch(url.toString(), {
      headers: { 'User-Agent': UA, ...(source.headers || {}) },
      signal: mergeSignal(signal, 3800),
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const data: any = await response.json();
    const list: any[] = Array.isArray(data?.list) ? data.list : [];
    const variantPattern = /(解说|预告|花絮|片段|速看|混剪|盘点|彩蛋)/;
    const queryIsVariant = variantPattern.test(title);
    let best: any = null;
    let bestScore = 0;
    for (const item of list) {
      const name = String(item?.vod_name || '');
      // Never auto-switch a movie to its commentary / trailer / recap edit.
      if (!queryIsVariant && variantPattern.test(name)) continue;
      const score = titleSimilarity(title, name);
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
    if (!best || bestScore < 0.78) return null;
    return { id: String(best.vod_id), source: source.id, sourceName: source.name, name: best.vod_name };
  } catch {
    return null;
  }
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
      // Client settings can be stale (or intentionally minimal), so always
      // merge the server-side subscription list. Client entries win on id.
      const clientSources = dedupeSources(Array.isArray(input.sources) ? input.sources : []);
      const envSources = await loadEnvSources();
      let sources = dedupeSources([...clientSources, ...envSources]);
      const byId = new Map(sources.map(source => [source.id, source]));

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

      let candidates = dedupeCandidates(raw);

      if (candidates.length < 3 && title) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), SEARCH_BUDGET_MS);
        const pool = orderedSources(sources).slice(0, 24);
        try {
          await Promise.race([
            mapLimit(pool, 8, async source => {
              if (candidates.length >= 10) return;
              if (candidates.some(item => item.source === source.id)) return;
              const hit = await searchCandidate(title, source, controller.signal);
              if (hit) candidates.push(hit);
            }),
            new Promise(resolve => setTimeout(resolve, SEARCH_BUDGET_MS + 150)),
          ]);
        } finally {
          clearTimeout(timer);
          controller.abort();
        }
      }

      const limit = Math.min(Math.max(input.maxCandidates || 12, 2), 12);
      const sourceOrder = (id: string) => {
        const index = PREFERRED_SOURCES.indexOf(id);
        return index === -1 ? 1000 : index;
      };
      // Probe the historically reliable / high-bitrate sources first instead of
      // whichever search response happened to arrive first.
      candidates = dedupeCandidates(candidates)
        .sort((a, b) => sourceOrder(a.source) - sourceOrder(b.source))
        .slice(0, limit);
      const attempted = candidates.length;

      const controller = new AbortController();
      const globalTimer = setTimeout(() => controller.abort(), PROBE_BUDGET_MS + 1500);
      let ranked: SmartSourceResult[] = [];
      try {
        const probed: SmartSourceResult[] = [];
        let completed = 0;
        let releaseEarly: (() => void) | null = null;
        const early = new Promise<void>(resolve => {
          releaseEarly = resolve;
        });

        const probeAll = mapLimit(candidates, PROBE_CONCURRENCY, async candidate => {
          const source = byId.get(candidate.source);
          if (!source) return null;
          const result = await probeCandidate(candidate, source, episodeIndex, controller.signal);
          completed += 1;
          if (result) probed.push(result);
          const hasUhd = probed.some(item => item.quality.height >= 1080);
          // Stop as soon as a verified 1080P source exists; otherwise probe every
          // candidate (up to the 12-candidate cap and the 11s budget) so a
          // high-quality source late in the list is not missed.
          const probeTarget = hasUhd ? 4 : candidates.length;
          if (completed >= Math.min(probeTarget, candidates.length)) {
            releaseEarly?.();
          }
          return result;
        });

        await Promise.race([
          probeAll,
          early,
          new Promise(resolve => setTimeout(resolve, PROBE_BUDGET_MS - 500)),
        ]);

        ranked = [...probed].sort((a, b) => b.score - a.score);
      } finally {
        clearTimeout(globalTimer);
        controller.abort();
      }

      // Transient proxy/upstream congestion can make every probe fail in one
      // burst. Give the top candidates one short second chance before giving up.
      if (ranked.length === 0 && candidates.length > 0) {
        const retryController = new AbortController();
        const retryTimer = setTimeout(() => retryController.abort(), 7000);
        try {
          const retried: SmartSourceResult[] = [];
          await mapLimit(candidates.slice(0, 4), 2, async candidate => {
            const source = byId.get(candidate.source);
            if (!source) return null;
            const result = await probeCandidate(candidate, source, episodeIndex, retryController.signal);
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
        error: error instanceof Error ? error.message : 'resolve failed',
      };
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, job);
  return job;
}

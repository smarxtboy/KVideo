'use client';

import type { VideoSource } from '@/lib/types';
import { normalizeTitle } from '@/lib/utils/title-match';

export interface SmartQuality {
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
  quality: SmartQuality;
  latencyMs: number;
  score: number;
  verified: true;
}

export interface SmartResolveResponse {
  success: boolean;
  best?: SmartSourceResult;
  current?: SmartSourceResult;
  ranked: SmartSourceResult[];
  attempted: number;
  elapsedMs: number;
  cached: boolean;
  tried?: string[];
  searched?: string[];
  exhausted?: boolean;
  totalSources?: number;
  deep?: boolean;
  error?: string;
}

export interface SmartCandidate {
  id: string | number;
  source: string;
  sourceName?: string;
  name?: string;
}

export interface SmartResolveInput {
  title: string;
  id?: string;
  source?: string;
  episode?: number;
  candidates?: SmartCandidate[];
  sources?: VideoSource[];
  maxCandidates?: number;
  force?: boolean;
  deep?: boolean;
  exclude?: string[];
  excludeSources?: string[];
}

const CACHE_PREFIX = 'kvideo:smart-source:v1:';
const CLIENT_TTL_MS = 20 * 60 * 1000;
const prefetched = new Set<string>();

function cacheKey(title: string, episode: number): string {
  return `${CACHE_PREFIX}${normalizeTitle(title)}:${episode}`;
}

export function getCachedSmartSource(title: string, episode: number): SmartSourceResult | null {
  if (typeof window === 'undefined' || !title) return null;
  try {
    const raw = sessionStorage.getItem(cacheKey(title, episode));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; best: SmartSourceResult };
    if (!parsed?.best || Date.now() - parsed.at > CLIENT_TTL_MS) {
      sessionStorage.removeItem(cacheKey(title, episode));
      return null;
    }
    return parsed.best;
  } catch {
    return null;
  }
}

export function rememberSmartSource(title: string, episode: number, best: SmartSourceResult): void {
  if (typeof window === 'undefined' || !title || !best) return;
  try {
    sessionStorage.setItem(cacheKey(title, episode), JSON.stringify({ at: Date.now(), best }));
  } catch {
    // quota / private mode: ignore
  }
}

export function qualityRank(result?: SmartSourceResult | null): number {
  if (!result) return -1;
  if (result.quality.height > 0) return result.quality.height;
  return result.quality.bitrateKbps ? Math.min(1080, Math.round(result.quality.bitrateKbps / 5)) : 0;
}

export function qualityText(result?: SmartSourceResult | null): string {
  if (!result) return '未知';
  if (result.quality.label === '可用') return '可用';
  const bitrate = result.quality.bitrateKbps ? ` · ${Math.round(result.quality.bitrateKbps)}kbps` : '';
  return `${result.quality.label}${result.quality.estimated ? '（估算）' : ''}${bitrate}`;
}

export async function resolveSmartSource(
  input: SmartResolveInput,
  signal?: AbortSignal
): Promise<SmartResolveResponse> {
  const response = await fetch('/api/smart-resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`smart resolve HTTP ${response.status}`);
  }
  return (await response.json()) as SmartResolveResponse;
}

/**
 * Warm the server-side cache as soon as the user clicks a result. The player
 * then usually gets a cached answer in milliseconds instead of probing again.
 */
export function prefetchSmartResolution(input: SmartResolveInput): void {
  if (typeof window === 'undefined') return;
  const key = `${normalizeTitle(input.title)}:${input.episode || 0}`;
  if (prefetched.has(key)) return;
  prefetched.add(key);

  const payload = JSON.stringify({
    ...input,
    sources: input.sources?.slice(0, 120),
    candidates: input.candidates?.slice(0, 20),
  });

  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      if (navigator.sendBeacon('/api/smart-resolve', blob)) return;
    }
  } catch {
    // fall through to fetch
  }

  void fetch('/api/smart-resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    keepalive: true,
  }).catch(() => undefined);
}

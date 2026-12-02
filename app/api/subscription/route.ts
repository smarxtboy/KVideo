import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CONFIG_SOURCES: Record<string, string> = {
  lite: 'https://raw.githubusercontent.com/puppet680/KVideo-config/refs/heads/main/lite.json',
  adult: 'https://raw.githubusercontent.com/puppet680/KVideo-config/refs/heads/main/adult.json',
  full: 'https://raw.githubusercontent.com/puppet680/KVideo-config/refs/heads/main/KVideo-config.json',
};

const FORMAT_CONFIG: Record<string, { proxy: boolean }> = {
  '0': { proxy: false },
  raw: { proxy: false },
  '1': { proxy: true },
  proxy: { proxy: true },
};

const CACHE_TTL_MS = 10 * 60 * 1000;
const configCache = new Map<string, { expiresAt: number; data: unknown }>();

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function externalOrigin(request: NextRequest): string {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const proto = request.headers.get('x-forwarded-proto') || request.nextUrl.protocol.replace(':', '') || 'http';
  if (host && !host.startsWith('0.0.0.0') && !host.startsWith('127.0.0.1')) {
    return `${proto}://${host}`;
  }
  return request.nextUrl.origin;
}

async function getConfig(url: string): Promise<unknown> {
  const cached = configCache.get(url);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'KVideo/4.0.6 subscription-gateway',
    },
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`upstream HTTP ${response.status}`);
  }

  const data: unknown = await response.json();
  configCache.set(url, { expiresAt: Date.now() + CACHE_TTL_MS, data });
  return data;
}

function rewriteBaseUrls(value: unknown, proxyBase: string): unknown {
  if (Array.isArray(value)) {
    return value.map(item => rewriteBaseUrls(item, proxyBase));
  }
  if (!value || typeof value !== 'object') return value;

  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'baseUrl' && typeof child === 'string') {
      output[key] = /^https?:\/\//i.test(child) && !child.startsWith(proxyBase)
        ? `${proxyBase}${encodeURIComponent(child)}`
        : child;
    } else {
      output[key] = rewriteBaseUrls(child, proxyBase);
    }
  }
  return output;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: {
      ...CORS_HEADERS,
      'Cache-Control': 'public, max-age=300, s-maxage=600',
      ...headers,
    },
  });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(request: NextRequest) {
  const format = request.nextUrl.searchParams.get('format');
  if (format === null) {
    return jsonResponse({ error: 'Missing format parameter', formats: ['0', '1', 'raw', 'proxy'] }, 400);
  }

  const formatConfig = FORMAT_CONFIG[format];
  if (!formatConfig) {
    return jsonResponse({ error: 'Invalid format', format }, 400);
  }

  const sourceKey = request.nextUrl.searchParams.get('source') || 'full';
  const sourceUrl = CONFIG_SOURCES[sourceKey] || CONFIG_SOURCES.full;

  try {
    const data = await getConfig(sourceUrl);
    const output = formatConfig.proxy
      ? rewriteBaseUrls(data, `${externalOrigin(request)}/api/proxy?url=`)
      : data;

    return jsonResponse(output, 200, {
      'X-KVideo-Subscription-Source': CONFIG_SOURCES[sourceKey] ? sourceKey : 'full',
      'X-KVideo-Subscription-Format': formatConfig.proxy ? 'proxy' : 'raw',
    });
  } catch (error) {
    return jsonResponse({
      error: 'Failed to load subscription',
      message: error instanceof Error ? error.message : 'Unknown error',
    }, 502);
  }
}

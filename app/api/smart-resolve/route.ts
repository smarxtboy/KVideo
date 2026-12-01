import { NextRequest, NextResponse } from 'next/server';
import { resolveSmartSource, type SmartResolveInput } from '@/lib/server/smart-resolve';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as SmartResolveInput;
    if (!body || typeof body.title !== 'string' || body.title.trim().length === 0) {
      return NextResponse.json({ success: false, error: 'title required', ranked: [] }, { status: 400 });
    }

    const result = await resolveSmartSource({
      title: body.title.trim().slice(0, 120),
      id: body.id,
      source: body.source,
      episode: body.episode,
      candidates: Array.isArray(body.candidates) ? body.candidates.slice(0, 20) : [],
      sources: Array.isArray(body.sources) ? body.sources.slice(0, 120) : [],
      maxCandidates: body.maxCandidates,
      force: body.force === true,
      deep: body.deep === true,
      exclude: Array.isArray(body.exclude) ? body.exclude.slice(0, 200) : [],
      excludeSources: Array.isArray(body.excludeSources) ? body.excludeSources.slice(0, 200) : [],
    });

    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    console.error('[smart-resolve] failed', error);
    return NextResponse.json(
      {
        success: false,
        ranked: [],
        attempted: 0,
        elapsedMs: 0,
        cached: false,
        error: error instanceof Error ? error.message : 'resolve failed',
      },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({ success: false, error: 'use POST' }, { status: 405 });
}

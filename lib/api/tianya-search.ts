import type { VideoItem, VideoSource } from '@/lib/types';

const TIANYA_ORIGIN = 'https://tyyszy.com';

/**
 * 天涯资源的 CMS 接口关闭了 `wd=` 搜索（直接返回“暂不支持搜索”），但它的
 * 网页搜索仍然可用。这里把网页搜索结果转换成标准 VideoItem，详情/播放仍走
 * 原来的 `ac=detail&ids=` 接口。
 */
export function isTianyaSource(source: Pick<VideoSource, 'id' | 'baseUrl'>): boolean {
  if (source.id === 'tianya') return true;
  try {
    return new URL(source.baseUrl).hostname.toLowerCase().endsWith('tyyszy.com');
  } catch {
    return false;
  }
}

export function buildTianyaSearchUrl(query: string, page: number = 1): string {
  const keyword = encodeURIComponent(query.trim());
  if (page <= 1) {
    return `${TIANYA_ORIGIN}/index.php/vod/search.html?wd=${keyword}`;
  }
  return `${TIANYA_ORIGIN}/index.php/vod/search/page/${page}/wd/${keyword}.html`;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(parseInt(num, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripTags(value: string): string {
  return decodeHtml(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function parseTianyaSearchHtml(html: string, sourceId: string): VideoItem[] {
  const items: VideoItem[] = [];
  const seen = new Set<string>();
  const anchorPattern = /<a\b[^>]*class="[^"]*movie-card[^"]*"[^>]*>[\s\S]*?<\/a>/gi;

  for (const match of html.matchAll(anchorPattern)) {
    const block = match[0];
    const href = block.match(/href="([^"]*\/vod\/detail\/id\/(\d+)\.html)"/i);
    if (!href) continue;

    const id = href[2];
    if (seen.has(id)) continue;

    const dataName = block.match(/data-name="([^"]*)"/i);
    const titleSpan = block.match(/<div class="movie-name">[\s\S]*?<span>([\s\S]*?)<\/span>/i);
    const name = decodeHtml((dataName?.[1] || titleSpan?.[1] || '').trim());
    if (!name) continue;

    const pic = block.match(/data-src="([^"]+)"/i)?.[1]
      || block.match(/\bsrc="([^"]+)"/i)?.[1]
      || '';
    const category = block.match(/<span class="movie-category">([\s\S]*?)<\/span>/i)?.[1];
    const status = block.match(/<div class="episode-status">([\s\S]*?)<\/div>/i)?.[1];

    seen.add(id);
    items.push({
      vod_id: Number(id),
      vod_name: name,
      vod_pic: pic.startsWith('/') ? `${TIANYA_ORIGIN}${pic}` : pic,
      type_name: category ? stripTags(category) : undefined,
      vod_remarks: status ? stripTags(status) : undefined,
      source: sourceId,
    });
  }

  return items;
}

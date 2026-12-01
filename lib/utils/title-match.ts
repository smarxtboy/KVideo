/**
 * Title normalization and fuzzy matching shared by client and server.
 * Chinese VOD sites often decorate names with quality tags, brackets,
 * "全集", "更新至第N集" and punctuation, so exact string equality is useless.
 */

const NOISE_PATTERNS = [
  /\[[^\]]*\]/g,
  /【[^】]*】/g,
  /\([^)]*\)/g,
  /（[^）]*）/g,
  /\b(?:HD|BD|TC|TS|CAM|4K|1080P|720P|2160P|HDR|WEB-DL|BluRay)\b/gi,
  /(?:高清|超清|蓝光|国语|粤语|中字|双语|完整版|未删减|抢先版|枪版|修复版)/g,
  /(?:全集|完结|更新至第?\d+集?|第\d+集|共\d+集)/g,
];

export function normalizeTitle(input: string): string {
  if (!input) return '';
  let text = input.normalize('NFKC').toLowerCase();
  for (const pattern of NOISE_PATTERNS) {
    text = text.replace(pattern, '');
  }
  return text.replace(/[\s\-_·:：,，.。!！?？'"“”‘’、/\\|]+/g, '');
}

function bigrams(text: string): string[] {
  if (text.length < 2) return text ? [text] : [];
  const result: string[] = [];
  for (let i = 0; i < text.length - 1; i += 1) result.push(text.slice(i, i + 2));
  return result;
}

export function titleSimilarity(a: string, b: string): number {
  const left = normalizeTitle(a);
  const right = normalizeTitle(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.length >= 4 && right.length >= 4 && (left.includes(right) || right.includes(left))) {
    return Math.min(left.length, right.length) / Math.max(left.length, right.length);
  }
  const leftPairs = bigrams(left);
  const rightPairs = bigrams(right);
  if (leftPairs.length === 0 || rightPairs.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const pair of leftPairs) counts.set(pair, (counts.get(pair) || 0) + 1);
  let overlap = 0;
  for (const pair of rightPairs) {
    const count = counts.get(pair) || 0;
    if (count > 0) {
      overlap += 1;
      counts.set(pair, count - 1);
    }
  }
  return (2 * overlap) / (leftPairs.length + rightPairs.length);
}

export function isSameTitle(a: string, b: string): boolean {
  return titleSimilarity(a, b) >= 0.6;
}

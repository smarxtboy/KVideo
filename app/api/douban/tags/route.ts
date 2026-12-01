import { NextResponse } from 'next/server';
import { getTagGroups } from '@/lib/constants/tag-categories';

export const runtime = 'nodejs';

/**
 * 首页标签接口
 *
 * 早期实现直接代理豆瓣 /j/search_tags，只返回 8 个标签（热门/最新/豆瓣高分/
 * 冷门佳片/华语/欧美/韩国/日本）。现在改为返回本地整理并实测过的分组标签，
 * 同时保留顶层 tags 数组，兼容旧调用方。
 *
 * 豆瓣标签本身不会频繁变化，接口不再依赖外网，响应也更快。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const type = searchParams.get('type') === 'tv' ? 'tv' : 'movie';

  const groups = getTagGroups(type).map(group => ({
    key: group.key,
    name: group.name,
    tags: group.tags.map(tag => ({
      id: tag.id,
      label: tag.label,
      value: tag.value,
      group: tag.group,
      ...(tag.sort ? { sort: tag.sort } : {}),
    })),
  }));

  const tags = groups.flatMap(group => group.tags.map(tag => tag.label));

  return NextResponse.json({
    version: 2,
    type,
    tags,
    groups,
  });
}

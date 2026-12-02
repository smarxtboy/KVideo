/**
 * 首页标签分类定义
 *
 * 说明：标签并非随意堆砌，全部按豆瓣 search_subjects 逐条实测过。
 * - 精选 / 地区标签：sort=recommend 即可返回 20 条
 * - 影片类型标签：recommend 排序下大多只有 0~2 条，必须用 sort=rank 才能拿到整页结果
 * - 电视剧只保留实测有结果的剧集类型，避免出现空列表
 */

export type TagGroupKey = 'featured' | 'genre' | 'region' | 'series' | 'adult' | 'custom';
export type TagSort = 'recommend' | 'time' | 'rank';

export interface TagDef {
  id: string;
  label: string;
  value: string;
  group: TagGroupKey;
  sort?: TagSort;
}

export interface TagGroupDef {
  key: TagGroupKey;
  name: string;
  tags: TagDef[];
}

const make = (label: string, group: TagGroupKey, sort?: TagSort): TagDef => ({
  id: label === '热门' ? 'popular' : `tag_${label}`,
  label,
  value: label,
  group,
  ...(sort ? { sort } : {}),
});

const MOVIE_FEATURED = ['热门', '最新', '豆瓣高分', '冷门佳片'];

const MOVIE_GENRES = [
  '剧情', '喜剧', '动作', '爱情', '科幻', '动画', '悬疑', '惊悚', '恐怖',
  '纪录片', '短片', '情色', '音乐', '歌舞', '家庭', '儿童', '传记', '历史',
  '战争', '犯罪', '西部', '奇幻', '冒险', '灾难', '武侠', '古装', '运动',
  '同性', '黑色电影',
];

const MOVIE_REGIONS = [
  '华语', '欧美', '韩国', '日本', '中国大陆', '美国', '中国香港', '中国台湾',
  '英国', '法国', '德国', '意大利', '西班牙', '印度', '俄罗斯', '澳大利亚',
  '泰国', '加拿大',
];

const TV_SERIES = ['国产剧', '港剧', '日剧', '韩剧', '美剧', '英剧'];
const TV_TOPICS = ['综艺', '纪录片'];

/**
 * 首页“成人内容”入口标签。
 *
 * 这些不是豆瓣标签，而是 /premium 页面的搜索词。每个词都已对 8 个内置
 * 成人源实测，能返回真实结果（多数为 8/8 源命中）。
 */
export const ADULT_TAG_LABELS = [
  '国产', '日本', '无码', '制服', '人妻', '巨乳', '中文字幕',
  '麻豆', '探花', '网红', '素人', '熟女', '少妇', '丝袜',
];

const makeAdult = (label: string): TagDef => ({
  id: `adult_${label}`,
  label,
  value: label,
  group: 'adult',
});

export const ADULT_TAGS: TagDef[] = ADULT_TAG_LABELS.map(makeAdult);

export const MOVIE_TAG_GROUPS: TagGroupDef[] = [
  { key: 'featured', name: '精选', tags: MOVIE_FEATURED.map(t => make(t, 'featured')) },
  { key: 'genre', name: '影片类型', tags: MOVIE_GENRES.map(t => make(t, 'genre', 'rank')) },
  { key: 'region', name: '制片地区', tags: MOVIE_REGIONS.map(t => make(t, 'region')) },
  { key: 'adult', name: '成人内容', tags: ADULT_TAGS },
];

export const TV_TAG_GROUPS: TagGroupDef[] = [
  { key: 'featured', name: '精选', tags: [make('热门', 'featured')] },
  { key: 'series', name: '剧集类型', tags: TV_SERIES.map(t => make(t, 'series')) },
  { key: 'genre', name: '题材', tags: TV_TOPICS.map(t => make(t, 'genre')) },
  { key: 'adult', name: '成人内容', tags: ADULT_TAGS },
];

export const CUSTOM_GROUP_NAME = '自定义';

export function getTagGroups(type: 'movie' | 'tv'): TagGroupDef[] {
  return type === 'tv' ? TV_TAG_GROUPS : MOVIE_TAG_GROUPS;
}

export function getDefaultTags(type: 'movie' | 'tv'): TagDef[] {
  return getTagGroups(type).flatMap(g => g.tags);
}

/**
 * “制片地区”到豆瓣官方国家/地区参数的映射。
 *
 * 豆瓣新版选片接口（/j/new_search_subjects）只接受单一 country，
 * 不支持逗号多值，也不认识“华语”“欧美”这类聚合标签，
 * 因此聚合地区在 API 层拆成多个子请求并行拉取后合并。
 */
export const REGION_COUNTRY_MAP: Record<string, string[]> = {
  华语: ['中国大陆', '中国香港', '中国台湾'],
  欧美: ['美国', '英国', '法国', '德国', '意大利', '西班牙', '加拿大', '澳大利亚'],
};

export function resolveCountries(region?: string | null): string[] {
  if (!region) return [];
  return REGION_COUNTRY_MAP[region] || [region];
}

/** 精选标签到豆瓣 new_search_subjects 排序参数的映射 */
export function featuredToSearchSort(featured?: string | null): { sort: string; range: string } {
  switch (featured) {
    case '最新':
      return { sort: 'U', range: '0,10' };
    case '豆瓣高分':
      return { sort: 'S', range: '0,10' };
    case '冷门佳片':
      return { sort: 'S', range: '6,8' };
    case '热门':
    default:
      return { sort: 'T', range: '0,10' };
  }
}

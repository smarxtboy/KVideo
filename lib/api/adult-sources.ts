import type { VideoSource } from '@/lib/types';

/**
 * Adult sources that were verified end-to-end on 2026-12-02:
 * detail API -> HLS manifest -> first media segment (HTTP 206).
 *
 * This list is intentionally curated instead of importing the whole
 * KVideo-config adult.json, because a large part of that file is either
 * disabled or returns dead /share/ pages.  Only verified upstreams live here.
 */
export const ADULT_SOURCES: VideoSource[] = [
  {
    id: 'hsck',
    name: '🔞 黄色仓库',
    baseUrl: 'https://hsckzy.vip/api.php/provide/vod',
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 1,
    group: 'premium',
  },
  {
    id: 'msnii',
    name: '🔞 美少女资源站',
    baseUrl: 'https://www.msnii.com/api/json.php',
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 2,
    group: 'premium',
  },
  {
    id: 'xrbsp',
    name: '🔞 淫水机资源站',
    baseUrl: 'https://www.xrbsp.com/api/json.php',
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 3,
    group: 'premium',
  },
  {
    id: 'gdlsp',
    name: '🔞 香奶儿资源站',
    baseUrl: 'https://www.gdlsp.com/api/json.php',
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 4,
    group: 'premium',
  },
  {
    id: 'kxgav',
    name: '🔞 白嫖资源站',
    baseUrl: 'https://www.kxgav.com/api/json.php',
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 5,
    group: 'premium',
  },
  {
    id: 'pgxdy',
    name: '🔞 黄AV资源站',
    baseUrl: 'https://www.pgxdy.com/api/json.php',
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 6,
    group: 'premium',
  },
  {
    id: 'madou',
    name: '🔞 91麻豆',
    baseUrl: 'https://91md.me/api.php/provide/vod',
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 7,
    group: 'premium',
  },
  {
    id: 'heiliao',
    name: '🔞 黑料资源',
    baseUrl: 'https://www.heiliaozyapi.com/api.php/provide/vod',
    searchPath: '',
    detailPath: '',
    enabled: true,
    priority: 8,
    group: 'premium',
  },
];

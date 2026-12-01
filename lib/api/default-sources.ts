import type { VideoSource } from '@/lib/types';

// Default predefined video sources - Real Chinese video APIs
// These six upstreams are the same ones PandFlix exposes as
// bfzym3u8 / ffm3u8 / lzm3u8 / rym3u8 / tym3u8 / gsm3u8.  They are baked in so
// playback does not depend on the remote subscription being reachable.  The ids
// match the subscription ids on purpose: mergeSources() de-duplicates by id, so
// loading the subscription updates these entries in place instead of adding a
// second copy of every source.
export const DEFAULT_SOURCES: VideoSource[] = [
  {
    id: 'baofeng',
    name: '暴风资源',
    baseUrl: 'https://bfzyapi.com/api.php/provide/vod',
    searchPath: '',
    detailPath: '',
    group: 'normal',
    enabled: true,
    priority: 5,
  },
  {
    id: 'feifancj2',
    name: '非凡采集HTTPS',
    baseUrl: 'https://cj.ffzyapi.com/api.php/provide/vod',
    searchPath: '',
    detailPath: '',
    group: 'normal',
    enabled: true,
    priority: 27,
  },
  {
    id: 'lezi',
    name: '乐子资源',
    baseUrl: 'https://cj.lziapi.com/api.php/provide/vod',
    searchPath: '',
    detailPath: '',
    group: 'normal',
    enabled: true,
    priority: 20,
  },
  {
    id: 'ruyi',
    name: '如意资源',
    baseUrl: 'https://cj.rycjapi.com/api.php/provide/vod',
    searchPath: '',
    detailPath: '',
    group: 'normal',
    enabled: true,
    priority: 12,
  },
  {
    id: 'tianya',
    name: '天涯资源',
    baseUrl: 'https://tyyszy.com/api.php/provide/vod',
    searchPath: '',
    detailPath: '',
    group: 'normal',
    enabled: true,
    priority: 7,
  },
  {
    id: 'guangsu',
    name: '光速资源',
    baseUrl: 'https://api.guangsuapi.com/api.php/provide/vod',
    searchPath: '',
    detailPath: '',
    group: 'normal',
    enabled: true,
    priority: 15,
  },
];

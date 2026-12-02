import { useState, useEffect, useCallback, useRef } from 'react';
import { useInfiniteScroll } from '@/lib/hooks/useInfiniteScroll';
import { featuredToSearchSort } from '@/lib/constants/tag-categories';

interface DoubanMovie {
    id: string;
    title: string;
    cover: string;
    rate: string;
    url: string;
}

interface ManagedTagLike {
    id: string;
    label: string;
    value: string;
    group?: string;
    sort?: string;
}

const PAGE_LIMIT = 20;

export function usePopularMovies(
    selectedTags: Record<string, string>,
    tags: ManagedTagLike[],
    contentType: 'movie' | 'tv' = 'movie'
) {
    const [movies, setMovies] = useState<DoubanMovie[]>([]);
    const [loading, setLoading] = useState(false);
    const [hasMore, setHasMore] = useState(true);
    const [page, setPage] = useState(0);
    // 快速切换标签/分类时，旧请求可能后返回；用序号丢弃过期结果
    const requestIdRef = useRef(0);

    const loadMovies = useCallback(async (pageStart: number, append = false) => {
        const requestId = ++requestIdRef.current;

        const byId = (id?: string) => (id ? tags.find(t => t.id === id) : undefined);
        const customTag = byId(selectedTags.custom);
        const seriesTag = byId(selectedTags.series);
        const genreTag = byId(selectedTags.genre);
        const regionTag = byId(selectedTags.region);
        const featuredTag = byId(selectedTags.featured);

        const params = new URLSearchParams({
            type: contentType,
            page_limit: String(PAGE_LIMIT),
            page_start: String(pageStart),
        });

        if (customTag) {
            // 自定义标签：沿用单标签搜索
            params.set('tag', customTag.value);
        } else if (genreTag || regionTag) {
            // 类型 / 地区组合查询（AND）
            if (genreTag) params.set('genres', genreTag.value);
            if (regionTag) params.set('countries', regionTag.value);
            const { sort, range } = featuredToSearchSort(featuredTag?.value);
            params.set('sort', sort);
            if (range !== '0,10') params.set('range', range);
        } else {
            // 精选榜单 / 电视剧类型
            const tag = seriesTag || featuredTag || tags[0];
            params.set('tag', tag?.value || '热门');
            if (tag?.sort) params.set('sort', tag.sort);
        }

        setLoading(true);
        try {
            const response = await fetch(`/api/douban/recommend?${params.toString()}`);
            if (!response.ok) throw new Error('Failed to fetch');

            const data = await response.json();
            if (requestId !== requestIdRef.current) return;

            const newMovies = data.subjects || [];
            setMovies(prev => (append ? [...prev, ...newMovies] : newMovies));
            setHasMore(newMovies.length === PAGE_LIMIT);
        } catch (error) {
            if (requestId === requestIdRef.current) {
                console.error('Failed to load movies:', error);
                setHasMore(false);
            }
        } finally {
            if (requestId === requestIdRef.current) {
                setLoading(false);
            }
        }
    }, [tags, contentType, selectedTags]);

    useEffect(() => {
        setPage(0);
        setMovies([]);
        setHasMore(true);
        loadMovies(0, false);
    }, [selectedTags, contentType]); // eslint-disable-line react-hooks/exhaustive-deps

    const { prefetchRef, loadMoreRef } = useInfiniteScroll({
        hasMore,
        loading,
        page,
        onLoadMore: (nextPage) => {
            setPage(nextPage);
            loadMovies(nextPage * PAGE_LIMIT, true);
        },
    });

    return {
        movies,
        loading,
        hasMore,
        prefetchRef,
        loadMoreRef,
    };
}

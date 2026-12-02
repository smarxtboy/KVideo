import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import { DragEndEvent } from '@dnd-kit/core';
import { arrayMove } from '@dnd-kit/sortable';
import { ADULT_TAGS, type TagGroupKey, type TagSort } from '@/lib/constants/tag-categories';

export interface ManagedTag {
    id: string;
    label: string;
    value: string;
    group: TagGroupKey;
    sort?: TagSort;
}

export interface TagGroupView {
    key: TagGroupKey;
    name: string;
    tags: ManagedTag[];
}

const DEFAULT_TAG: ManagedTag = { id: 'popular', label: '热门', value: '热门', group: 'featured' };

const STORAGE_KEY_PREFIX = 'kvideo_custom_tags_v2_';
const LEGACY_STORAGE_KEY_PREFIX = 'kvideo_custom_tags_';

const CUSTOM_GROUP_NAME = '自定义';

function normalizeTag(tag: any): ManagedTag {
    const label = typeof tag?.label === 'string' ? tag.label : String(tag?.value ?? '');
    return {
        id: typeof tag?.id === 'string' && tag.id ? tag.id : label === '热门' ? 'popular' : `tag_${label}`,
        label,
        value: typeof tag?.value === 'string' && tag.value ? tag.value : label,
        group: (tag?.group as TagGroupKey) || 'custom',
        ...(tag?.sort ? { sort: tag.sort as TagSort } : {}),
    };
}

/**
 * Existing installs already have `kvideo_custom_tags_v2_*` in localStorage.
 * Always append the built-in adult group so the entry is visible without
 * asking users to clear their saved tag order.
 */
function withAdultTags(tags: ManagedTag[]): ManagedTag[] {
    const present = new Set(tags.map(tag => tag.id));
    const adult = ADULT_TAGS
        .map(tag => normalizeTag(tag))
        .filter(tag => !present.has(tag.id));
    return adult.length > 0 ? [...tags, ...adult] : tags;
}

export function useTagManager() {
    const searchParams = useSearchParams();
    const [contentType, setContentType] = useState<'movie' | 'tv'>('movie');
    // 每组可各选一个标签：精选（排序修饰）/ 影片类型 / 制片地区
    // 电影模式下三组可共存并做 AND 组合；电视剧与自定义标签保持单选语义
    const [selectedTags, setSelectedTags] = useState<Record<string, string>>({
        featured: DEFAULT_TAG.id,
    });

    const selectedTag = selectedTags.featured || selectedTags.custom || DEFAULT_TAG.id;

    const setSelectedTag = useCallback((tagId: string) => {
        setSelectedTags({ featured: tagId });
    }, []);
    const [tags, setTags] = useState<ManagedTag[]>([]);
    const [isLoadingTags, setIsLoadingTags] = useState(false);
    const [newTagInput, setNewTagInput] = useState('');
    const [showTagManager, setShowTagManager] = useState(false);
    const [justAddedTag, setJustAddedTag] = useState(false);

    const storageKey = `${STORAGE_KEY_PREFIX}${contentType}`;

    useEffect(() => {
        setContentType(searchParams.get('type') === 'tv' ? 'tv' : 'movie');
    }, [searchParams]);

    const changeContentType = useCallback((type: 'movie' | 'tv') => {
        setContentType(type);
        setSelectedTags({ featured: DEFAULT_TAG.id });
        if (typeof window !== 'undefined') {
            const url = new URL(window.location.href);
            url.searchParams.set('type', type);
            window.history.replaceState(null, '', url.toString());
        }
    }, []);

    const fetchDefaultTags = async (type: 'movie' | 'tv'): Promise<ManagedTag[]> => {
        const response = await fetch(`/api/douban/tags?type=${type}`);
        const data = await response.json();
        if (data && Array.isArray(data.groups) && data.groups.length > 0) {
            return data.groups.flatMap((group: any) =>
                (group.tags || []).map((tag: any) => normalizeTag({ ...tag, group: tag.group || group.key }))
            );
        }
        if (data && Array.isArray(data.tags)) {
            return data.tags.map((label: string) => normalizeTag({ label, value: label }));
        }
        return [DEFAULT_TAG];
    };

    // Load custom tags or fetch curated defaults
    useEffect(() => {
        const loadTags = async () => {
            const saved = localStorage.getItem(storageKey);
            if (saved) {
                try {
                    const parsed = JSON.parse(saved);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        setTags(withAdultTags(parsed.map(normalizeTag)));
                        return;
                    }
                } catch (e) {
                    console.error('Failed to parse saved tags', e);
                }
            }

            setIsLoadingTags(true);
            try {
                const defaults = await fetchDefaultTags(contentType);

                // 迁移旧版自定义标签：旧 key 里用户自己加的标签继续保留
                const legacyRaw = localStorage.getItem(`${LEGACY_STORAGE_KEY_PREFIX}${contentType}`);
                if (legacyRaw) {
                    try {
                        const legacy = JSON.parse(legacyRaw);
                        const known = new Set(defaults.map(t => t.value));
                        const custom = (Array.isArray(legacy) ? legacy : [])
                            .map((t: any) => t?.label || t?.value)
                            .filter((label: string) => label && !known.has(label))
                            .map((label: string, index: number) => ({
                                id: `custom_legacy_${index}`,
                                label,
                                value: label,
                                group: 'custom' as TagGroupKey,
                            }));
                        setTags([...defaults, ...custom]);
                    } catch (e) {
                        setTags(withAdultTags(defaults));
                    }
                } else {
                    setTags(withAdultTags(defaults));
                }
            } catch (error) {
                console.error('Fetch tags error:', error);
                setTags(withAdultTags([DEFAULT_TAG]));
            } finally {
                setIsLoadingTags(false);
            }
        };

        loadTags();
        setSelectedTag(DEFAULT_TAG.id);
        setShowTagManager(false);
    }, [contentType, storageKey]);

    const saveTags = (newTags: ManagedTag[]) => {
        setTags(newTags);
        localStorage.setItem(storageKey, JSON.stringify(newTags));
    };

    const handleAddTag = () => {
        if (!newTagInput.trim()) return;
        const label = newTagInput.trim();
        if (tags.some(t => t.value === label)) {
            setNewTagInput('');
            return;
        }
        const newTag: ManagedTag = {
            id: `custom_${Date.now()}`,
            label,
            value: label,
            group: 'custom',
        };
        saveTags([...tags, newTag]);
        setNewTagInput('');
        setJustAddedTag(true);
    };

    const handleDeleteTag = (tagId: string) => {
        saveTags(tags.filter(t => t.id !== tagId));
        setSelectedTags(prev => {
            const next: Record<string, string> = { ...prev };
            for (const key of Object.keys(next)) {
                if (next[key] === tagId) delete next[key];
            }
            return next;
        });
    };

    /**
     * 组内单选、跨组组合：
     * - 电影：精选 / 影片类型 / 制片地区 可各选一个，共同组成 AND 查询
     * - 再次点击已选中的标签 = 取消该组条件
     * - 自定义标签独占，保持原有的“按单标签搜索”行为
     */
    const toggleTag = useCallback((tagId: string) => {
        const tag = tags.find(t => t.id === tagId);
        if (!tag) return;
        const group = tag.group || 'custom';

        setSelectedTags(prev => {
            if (group === 'custom') {
                return prev.custom === tagId ? {} : { custom: tagId };
            }

            if (contentType === 'tv') {
                const next: Record<string, string> = {};
                if (prev.featured) next.featured = prev.featured;
                if (group === 'featured') {
                    if (prev.featured === tagId) delete next.featured;
                    else next.featured = tagId;
                    return next;
                }
                if (prev[group] === tagId) delete next[group];
                else next[group] = tagId;
                return next;
            }

            const next: Record<string, string> = { ...prev };
            delete next.custom;
            if (next[group] === tagId) delete next[group];
            else next[group] = tagId;
            return next;
        });
    }, [tags, contentType]);

    const handleRestoreDefaults = async () => {
        localStorage.removeItem(storageKey);
        localStorage.removeItem(`${LEGACY_STORAGE_KEY_PREFIX}${contentType}`);
        setIsLoadingTags(true);
        try {
            setTags(await fetchDefaultTags(contentType));
        } catch (error) {
            setTags([DEFAULT_TAG]);
        } finally {
            setIsLoadingTags(false);
        }
        setSelectedTag(DEFAULT_TAG.id);
        setShowTagManager(false);
    };

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;

        if (over && active.id !== over.id) {
            const oldIndex = tags.findIndex((tag) => tag.id === active.id);
            const newIndex = tags.findIndex((tag) => tag.id === over.id);
            if (oldIndex >= 0 && newIndex >= 0) {
                saveTags(arrayMove(tags, oldIndex, newIndex));
            }
        }
    };

    const groupOrder: TagGroupKey[] = contentType === 'tv'
        ? ['featured', 'series', 'genre', 'adult', 'custom']
        : ['featured', 'genre', 'region', 'adult', 'custom'];

    const groupNames: Record<TagGroupKey, string> = {
        featured: '精选',
        genre: contentType === 'tv' ? '题材' : '影片类型',
        region: '制片地区',
        series: '剧集类型',
        adult: '成人内容',
        custom: CUSTOM_GROUP_NAME,
    };

    const groups: TagGroupView[] = groupOrder
        .map(key => ({
            key,
            name: groupNames[key],
            tags: tags.filter(t => (t.group || 'custom') === key),
        }))
        .filter(group => group.tags.length > 0);

    return {
        tags,
        groups,
        selectedTag,
        selectedTags,
        toggleTag,
        contentType,
        newTagInput,
        showTagManager,
        justAddedTag,
        isLoadingTags,
        setContentType: changeContentType,
        setSelectedTag,
        setNewTagInput,
        setShowTagManager,
        setJustAddedTag,
        handleAddTag,
        handleDeleteTag,
        handleRestoreDefaults,
        handleDragEnd,
    };
}

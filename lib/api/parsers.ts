/**
 * API Response Parsers
 */

import type { Episode } from '@/lib/types';

/**
 * Parse episode URL string into structured array
 */
export function parseEpisodes(playUrl: string): Episode[] {
    if (!playUrl) return [];

    try {
        // Format: "Episode1$url1#Episode2$url2#..."
        const episodes = playUrl.split('#').filter(Boolean);

        return episodes.map((episode, index) => {
            const separator = episode.indexOf('$');
            const rawName = separator >= 0 ? episode.slice(0, separator) : episode;
            const rawUrl = separator >= 0 ? episode.slice(separator + 1) : '';

            // Some upstreams (mostly single-file adult sources) return a bare
            // m3u8 URL without the usual "name$url" pair.  Treat it as the
            // media URL instead of putting it in the episode title.
            const isBareUrl = separator < 0 && /^(https?:\/\/|\/\/)/i.test(rawName.trim());
            const name = isBareUrl ? (index === 0 ? '正片' : `第${index + 1}集`) : rawName;
            const url = isBareUrl ? rawName.trim() : rawUrl;

            // Clean up URL: remove double slashes but keep protocol (http:// or https://)
            const cleanUrl = url.replace(/([^:])\/\//g, '$1/');
            return {
                name: name || `Episode ${index + 1}`,
                url: cleanUrl,
                index,
            };
        });
    } catch (error) {
        console.error('Failed to parse episodes:', error);
        return [];
    }
}

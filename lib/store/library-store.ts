/**
 * Library Store - Watch Later and user playlists
 * Persisted locally, mirroring the favorites/history stores.
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { FavoriteItem, Playlist } from '@/lib/types';

const MAX_ITEMS = 200;
export const DEFAULT_PLAYLIST_ID = 'default';

const defaultPlaylist = (): Playlist => ({
  id: DEFAULT_PLAYLIST_ID,
  name: '我的播放列表',
  createdAt: 0,
  items: [],
});

function itemKey(item: Pick<FavoriteItem, 'videoId' | 'source'>) {
  return `${item.source}:${item.videoId}`;
}

interface LibraryState {
  watchLater: FavoriteItem[];
  playlists: Playlist[];
}

interface LibraryActions {
  toggleWatchLater: (item: Omit<FavoriteItem, 'addedAt'>) => boolean;
  isInWatchLater: (videoId: string | number, source: string) => boolean;
  removeWatchLater: (videoId: string | number, source: string) => void;
  clearWatchLater: () => void;

  createPlaylist: (name: string) => string;
  deletePlaylist: (playlistId: string) => void;
  toggleInPlaylist: (playlistId: string, item: Omit<FavoriteItem, 'addedAt'>) => boolean;
  isInPlaylist: (playlistId: string, videoId: string | number, source: string) => boolean;
  removeFromPlaylist: (playlistId: string, videoId: string | number, source: string) => void;
}

interface LibraryStore extends LibraryState, LibraryActions {}

export const useLibraryStore = create<LibraryStore>()(
  persist(
    (set, get) => ({
      watchLater: [],
      playlists: [defaultPlaylist()],

      toggleWatchLater: (item) => {
        const key = itemKey(item);
        const exists = get().watchLater.some((entry) => itemKey(entry) === key);
        if (exists) {
          set((state) => ({
            watchLater: state.watchLater.filter((entry) => itemKey(entry) !== key),
          }));
          return false;
        }

        const next: FavoriteItem = { ...item, addedAt: Date.now() };
        set((state) => ({
          watchLater: [next, ...state.watchLater].slice(0, MAX_ITEMS),
        }));
        return true;
      },

      isInWatchLater: (videoId, source) => {
        const key = `${source}:${videoId}`;
        return get().watchLater.some((entry) => itemKey(entry) === key);
      },

      removeWatchLater: (videoId, source) => {
        const key = `${source}:${videoId}`;
        set((state) => ({
          watchLater: state.watchLater.filter((entry) => itemKey(entry) !== key),
        }));
      },

      clearWatchLater: () => set({ watchLater: [] }),

      createPlaylist: (name) => {
        const trimmed = name.trim();
        const id = `pl_${Date.now()}`;
        if (!trimmed) return id;
        set((state) => ({
          playlists: [
            ...state.playlists,
            { id, name: trimmed, createdAt: Date.now(), items: [] },
          ],
        }));
        return id;
      },

      deletePlaylist: (playlistId) => {
        if (playlistId === DEFAULT_PLAYLIST_ID) return;
        set((state) => ({
          playlists: state.playlists.filter((playlist) => playlist.id !== playlistId),
        }));
      },

      toggleInPlaylist: (playlistId, item) => {
        const key = itemKey(item);
        const playlist = get().playlists.find((entry) => entry.id === playlistId);
        if (!playlist) return false;
        const exists = playlist.items.some((entry) => itemKey(entry) === key);

        set((state) => ({
          playlists: state.playlists.map((entry) => {
            if (entry.id !== playlistId) return entry;
            if (exists) {
              return { ...entry, items: entry.items.filter((row) => itemKey(row) !== key) };
            }
            return {
              ...entry,
              items: [{ ...item, addedAt: Date.now() }, ...entry.items].slice(0, MAX_ITEMS),
            };
          }),
        }));
        return !exists;
      },

      isInPlaylist: (playlistId, videoId, source) => {
        const key = `${source}:${videoId}`;
        const playlist = get().playlists.find((entry) => entry.id === playlistId);
        return Boolean(playlist?.items.some((entry) => itemKey(entry) === key));
      },

      removeFromPlaylist: (playlistId, videoId, source) => {
        const key = `${source}:${videoId}`;
        set((state) => ({
          playlists: state.playlists.map((entry) =>
            entry.id === playlistId
              ? { ...entry, items: entry.items.filter((row) => itemKey(row) !== key) }
              : entry
          ),
        }));
      },
    }),
    {
      name: 'kvideo-library-store',
      version: 1,
      merge: (persisted, current) => {
        const saved = persisted as Partial<LibraryState> | undefined;
        const savedPlaylists = Array.isArray(saved?.playlists) ? saved.playlists : [];
        const hasDefault = savedPlaylists.some((playlist) => playlist.id === DEFAULT_PLAYLIST_ID);
        return {
          ...current,
          ...saved,
          watchLater: Array.isArray(saved?.watchLater) ? saved.watchLater : [],
          playlists: hasDefault ? savedPlaylists : [defaultPlaylist(), ...savedPlaylists],
        };
      },
    }
  )
);

export function useLibrary() {
  return useLibraryStore();
}

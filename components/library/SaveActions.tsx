'use client';

import { useEffect, useRef, useState } from 'react';
import { useLibraryStore } from '@/lib/store/library-store';
import { Icons } from '@/components/ui/Icon';

interface SaveActionsProps {
  videoId: string | number;
  source: string;
  title: string;
  poster?: string;
  type?: string;
  year?: string;
  remarks?: string;
}

export function SaveActions({
  videoId,
  source,
  title,
  poster,
  type,
  year,
  remarks,
}: SaveActionsProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const {
    watchLater,
    playlists,
    toggleWatchLater,
    toggleInPlaylist,
    createPlaylist,
  } = useLibraryStore();

  const item = { videoId, source, title, poster, type, year, remarks };
  const key = `${source}:${videoId}`;
  const savedForLater = watchLater.some((entry) => `${entry.source}:${entry.videoId}` === key);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleCreatePlaylist = () => {
    if (!newName.trim()) return;
    const id = createPlaylist(newName);
    toggleInPlaylist(id, item);
    setNewName('');
  };

  return (
    <div className="yt-save-actions" ref={rootRef}>
      <button
        type="button"
        className={`yt-save-btn ${savedForLater ? 'is-active' : ''}`}
        aria-pressed={savedForLater}
        onClick={() => toggleWatchLater(item)}
        title={savedForLater ? '从稍后观看移除' : '稍后观看'}
      >
        <Icons.Clock size={20} />
        <span>{savedForLater ? '已加入稍后观看' : '稍后观看'}</span>
      </button>

      <button
        type="button"
        className="yt-save-btn"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        onClick={() => setIsOpen((value) => !value)}
        title="加入播放列表"
      >
        <Icons.List size={20} />
        <span>加入播放列表</span>
      </button>

      {isOpen && (
        <div className="yt-save-popover" role="dialog" aria-label="保存到播放列表">
          <div className="yt-save-popover-head">
            <strong>保存到播放列表</strong>
            <button type="button" aria-label="关闭" onClick={() => setIsOpen(false)}>
              <Icons.X size={18} />
            </button>
          </div>

          <div className="yt-save-playlists">
            {playlists.map((playlist) => {
              const checked = playlist.items.some(
                (entry) => `${entry.source}:${entry.videoId}` === key
              );
              return (
                <button
                  type="button"
                  key={playlist.id}
                  className={`yt-save-playlist-row ${checked ? 'is-checked' : ''}`}
                  aria-pressed={checked}
                  onClick={() => toggleInPlaylist(playlist.id, item)}
                >
                  <span className="yt-save-check">
                    {checked ? <Icons.Check size={15} /> : <Icons.List size={17} />}
                  </span>
                  <span>{playlist.name}</span>
                  <small>{playlist.items.length}</small>
                </button>
              );
            })}
          </div>

          <div className="yt-save-create">
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleCreatePlaylist();
              }}
              placeholder="新建播放列表"
              aria-label="新播放列表名称"
              maxLength={40}
            />
            <button
              type="button"
              aria-label="创建并添加"
              disabled={!newName.trim()}
              onClick={handleCreatePlaylist}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

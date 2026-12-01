'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFavorites } from '@/lib/store/favorites-store';
import { useHistory } from '@/lib/store/history-store';
import { useLibraryStore } from '@/lib/store/library-store';
import { Icons } from '@/components/ui/Icon';
import { FavoritesItem } from '@/components/favorites/FavoritesItem';
import { HistoryItem } from '@/components/history/HistoryItem';
import { trapFocus } from '@/lib/accessibility/focus-management';

type MenuSection = 'menu' | 'playlists' | 'playlist' | 'favorites' | 'history' | 'later';

interface SideMenuProps {
  isPremium?: boolean;
  onNavigate?: () => void;
}

function MenuIcon({ name, size = 24 }: { name: 'home' | 'movie' | 'tv' | 'list' | 'heart' | 'history' | 'clock'; size?: number }) {
  if (name === 'home') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 3 2 12h3v9h6v-6h2v6h6v-9h3L12 3Z" />
      </svg>
    );
  }
  if (name === 'movie') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <path d="m7 4 3 4M13 4l3 4M19 4l-3 4M5 8h14v12H5z" />
      </svg>
    );
  }
  if (name === 'tv') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="2" y="7" width="20" height="15" rx="2" />
        <path d="m17 2-5 5-5-5" />
      </svg>
    );
  }
  if (name === 'heart') return <Icons.Heart size={size} />;
  if (name === 'history') return <Icons.History size={size} />;
  if (name === 'clock') return <Icons.Clock size={size} />;
  return <Icons.List size={size} />;
}

function EmptyLibrary({ icon, title, hint }: { icon: 'list' | 'heart' | 'history' | 'clock'; title: string; hint: string }) {
  return (
    <div className="yt-drawer-empty">
      <div className="yt-drawer-empty-icon">
        <MenuIcon name={icon} size={42} />
      </div>
      <p className="yt-drawer-empty-title">{title}</p>
      <p className="yt-drawer-empty-hint">{hint}</p>
    </div>
  );
}

export function SideMenu({ isPremium = false, onNavigate }: SideMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [section, setSection] = useState<MenuSection>('menu');
  const [playlistId, setPlaylistId] = useState<string | null>(null);
  const [newPlaylistName, setNewPlaylistName] = useState('');

  const triggerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const { favorites, removeFavorite } = useFavorites(isPremium);
  const { viewingHistory, removeFromHistory } = useHistory(isPremium);
  const {
    watchLater,
    playlists,
    removeWatchLater,
    createPlaylist,
    deletePlaylist,
    removeFromPlaylist,
  } = useLibraryStore();

  const activePlaylist = playlistId
    ? playlists.find((playlist) => playlist.id === playlistId)
    : undefined;
  const playlistItemCount = playlists.reduce((sum, playlist) => sum + playlist.items.length, 0);

  const closeMenu = useCallback(() => {
    setIsOpen(false);
    setSection('menu');
    setPlaylistId(null);
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  }, []);

  const openMenu = useCallback(() => {
    setSection('menu');
    setPlaylistId(null);
    setIsOpen(true);
  }, []);

  useEffect(() => {
    if (!isOpen || !drawerRef.current) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const cleanupFocusTrap = trapFocus(drawerRef.current);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      cleanupFocusTrap();
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen, closeMenu]);

  const openSection = (next: MenuSection) => {
    setPlaylistId(null);
    setSection(next);
  };

  const handleNavigate = () => {
    closeMenu();
    onNavigate?.();
  };

  const handleCreatePlaylist = () => {
    if (!newPlaylistName.trim()) return;
    createPlaylist(newPlaylistName);
    setNewPlaylistName('');
  };

  const sectionTitle = section === 'playlist'
    ? activePlaylist?.name || '播放列表'
    : section === 'playlists'
      ? '我的播放列表'
      : section === 'favorites'
        ? '我的收藏'
        : section === 'history'
          ? '历史记录'
          : section === 'later'
            ? '稍后观看'
            : '菜单';

  const renderMenu = () => (
    <div className="yt-drawer-scroll">
      <nav aria-label="主导航">
        <Link href="/" className="yt-drawer-item" onClick={handleNavigate}>
          <MenuIcon name="home" />
          <span>首页</span>
        </Link>
        <Link href="/?type=movie" className="yt-drawer-item" onClick={closeMenu}>
          <MenuIcon name="movie" />
          <span>电影</span>
        </Link>
        <Link href="/?type=tv" className="yt-drawer-item" onClick={closeMenu}>
          <MenuIcon name="tv" />
          <span>电视剧</span>
        </Link>
      </nav>

      <div className="yt-drawer-divider" />
      <p className="yt-drawer-label">我的</p>

      <button type="button" className="yt-drawer-item" onClick={() => openSection('playlists')}>
        <MenuIcon name="list" />
        <span>我的播放列表</span>
        <span className="yt-drawer-count">{playlistItemCount}</span>
      </button>
      <button type="button" className="yt-drawer-item" onClick={() => openSection('favorites')}>
        <MenuIcon name="heart" />
        <span>我的收藏</span>
        <span className="yt-drawer-count">{favorites.length}</span>
      </button>
      <button type="button" className="yt-drawer-item" onClick={() => openSection('history')}>
        <MenuIcon name="history" />
        <span>历史记录</span>
        <span className="yt-drawer-count">{viewingHistory.length}</span>
      </button>
      <button type="button" className="yt-drawer-item" onClick={() => openSection('later')}>
        <MenuIcon name="clock" />
        <span>稍后观看</span>
        <span className="yt-drawer-count">{watchLater.length}</span>
      </button>

      <div className="yt-drawer-divider" />
      <Link href={isPremium ? '/premium/settings' : '/settings'} className="yt-drawer-item" onClick={closeMenu}>
        <Icons.Settings size={24} />
        <span>设置</span>
      </Link>
      <a
        href="https://github.com/smarxtboy/KVideo"
        target="_blank"
        rel="noopener noreferrer"
        className="yt-drawer-item"
        onClick={closeMenu}
      >
        <Icons.Github size={24} />
        <span>GitHub 仓库</span>
      </a>
    </div>
  );

  const renderPlaylists = () => (
    <div className="yt-drawer-section-body">
      <div className="yt-playlist-create">
        <input
          value={newPlaylistName}
          onChange={(event) => setNewPlaylistName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') handleCreatePlaylist();
          }}
          placeholder="新建播放列表"
          aria-label="播放列表名称"
          maxLength={40}
        />
        <button
          type="button"
          onClick={handleCreatePlaylist}
          disabled={!newPlaylistName.trim()}
          aria-label="创建播放列表"
        >
          <Icons.Check size={18} />
        </button>
      </div>

      <div className="yt-drawer-list">
        {playlists.map((playlist) => (
          <div className="yt-playlist-row" key={playlist.id}>
            <button
              type="button"
              className="yt-playlist-main"
              onClick={() => {
                setPlaylistId(playlist.id);
                setSection('playlist');
              }}
            >
              <span className="yt-playlist-icon"><Icons.List size={22} /></span>
              <span className="yt-playlist-text">
                <span>{playlist.name}</span>
                <small>{playlist.items.length} 个视频</small>
              </span>
              <Icons.ChevronLeft size={17} className="yt-playlist-chevron" />
            </button>
            {playlist.id !== 'default' && (
              <button
                type="button"
                className="yt-playlist-delete"
                aria-label={`删除播放列表 ${playlist.name}`}
                onClick={() => deletePlaylist(playlist.id)}
              >
                <Icons.Trash size={15} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );

  const renderPlaylistDetail = () => (
    <div className="yt-drawer-section-body">
      {!activePlaylist || activePlaylist.items.length === 0 ? (
        <EmptyLibrary
          icon="list"
          title="播放列表还是空的"
          hint="在播放页点击“加入播放列表”即可添加视频"
        />
      ) : (
        <div className="yt-drawer-list">
          {activePlaylist.items.map((item) => (
            <FavoritesItem
              key={`${item.source}:${item.videoId}`}
              item={item}
              onRemove={() => removeFromPlaylist(activePlaylist.id, item.videoId, item.source)}
              isPremium={isPremium}
            />
          ))}
        </div>
      )}
    </div>
  );

  const renderFavorites = () => (
    <div className="yt-drawer-section-body">
      {favorites.length === 0 ? (
        <EmptyLibrary icon="heart" title="暂无收藏" hint="点击视频上的心形按钮即可收藏" />
      ) : (
        <div className="yt-drawer-list">
          {favorites.map((item) => (
            <FavoritesItem
              key={`${item.source}:${item.videoId}`}
              item={item}
              onRemove={() => removeFavorite(item.videoId, item.source)}
              isPremium={isPremium}
            />
          ))}
        </div>
      )}
    </div>
  );

  const renderHistory = () => (
    <div className="yt-drawer-section-body">
      {viewingHistory.length === 0 ? (
        <EmptyLibrary icon="history" title="暂无观看历史" hint="您观看的视频会自动记录在这里" />
      ) : (
        <div className="yt-drawer-list yt-drawer-list-history">
          {viewingHistory.map((item) => (
            <HistoryItem
              key={`${item.videoId}-${item.source}-${item.timestamp}`}
              item={item}
              onRemove={() => removeFromHistory(item.videoId, item.source)}
              isPremium={isPremium}
            />
          ))}
        </div>
      )}
    </div>
  );

  const renderLater = () => (
    <div className="yt-drawer-section-body">
      {watchLater.length === 0 ? (
        <EmptyLibrary icon="clock" title="暂无稍后观看" hint="在播放页点击时钟按钮，稍后再看" />
      ) : (
        <div className="yt-drawer-list">
          {watchLater.map((item) => (
            <FavoritesItem
              key={`${item.source}:${item.videoId}`}
              item={item}
              onRemove={() => removeWatchLater(item.videoId, item.source)}
              isPremium={isPremium}
            />
          ))}
        </div>
      )}
    </div>
  );

  const renderSection = () => {
    if (section === 'playlists') return renderPlaylists();
    if (section === 'playlist') return renderPlaylistDetail();
    if (section === 'favorites') return renderFavorites();
    if (section === 'history') return renderHistory();
    if (section === 'later') return renderLater();
    return renderMenu();
  };

  const drawer = (
    <div className={`yt-drawer-root ${isOpen ? 'is-open' : ''}`} aria-hidden={!isOpen}>
      <div className="yt-drawer-backdrop" onClick={closeMenu} />
      <aside
        id="yt-side-menu"
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="主菜单"
        className="yt-drawer"
      >
        <div className="yt-drawer-head">
          <button
            type="button"
            className="yt-icon-btn"
            aria-label={section === 'menu' ? '关闭菜单' : '返回菜单'}
            onClick={() => {
              if (section === 'menu') closeMenu();
              else if (section === 'playlist') setSection('playlists');
              else setSection('menu');
            }}
          >
            {section === 'menu' ? (
              <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M3 6h18v2H3zm0 5h18v2H3zm0 5h18v2H3z" />
              </svg>
            ) : (
              <Icons.ChevronLeft size={24} />
            )}
          </button>
          <span className="yt-drawer-title">{sectionTitle}</span>
          <button type="button" className="yt-icon-btn" aria-label="关闭菜单" onClick={closeMenu}>
            <Icons.X size={22} />
          </button>
        </div>
        {renderSection()}
      </aside>
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="yt-icon-btn"
        aria-label="菜单"
        aria-expanded={isOpen}
        aria-controls="yt-side-menu"
        onClick={isOpen ? closeMenu : openMenu}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M3 6h18v2H3zm0 5h18v2H3zm0 5h18v2H3z" />
        </svg>
      </button>
      {typeof document !== 'undefined' ? createPortal(drawer, document.body) : null}
    </>
  );
}

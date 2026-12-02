/**
 * PopularFeatures - Main component for popular movies section
 * Displays Douban movie recommendations with tag filtering and infinite scroll
 */

'use client';

import { TagManager } from './TagManager';
import { MovieGrid } from './MovieGrid';
import { useTagManager } from './hooks/useTagManager';
import { usePopularMovies } from './hooks/usePopularMovies';

interface PopularFeaturesProps {
  onSearch?: (query: string) => void;
}

export function PopularFeatures({ onSearch }: PopularFeaturesProps) {
  const {
    tags,
    groups,
    selectedTag,
    selectedTags,
    toggleTag,
    contentType,
    newTagInput,
    showTagManager,
    justAddedTag,
    setContentType,
    setNewTagInput,
    setShowTagManager,
    setJustAddedTag,
    handleAddTag,
    handleDeleteTag,
    handleRestoreDefaults,
    handleDragEnd,
    isLoadingTags,
  } = useTagManager();

  const {
    movies,
    loading,
    hasMore,
    prefetchRef,
    loadMoreRef,
  } = usePopularMovies(selectedTags, tags, contentType);

  const handleMovieClick = (movie: { title: string }) => {
    if (onSearch) {
      onSearch(movie.title);
    }
  };

  return (
    <div className="animate-fade-in">
      {/* 影片分类：电影 / 电视剧 */}
      <div className="mb-3 tag-group-row">
        <span className="tag-group-label">影片分类</span>
        <div className="tag-group-items">
          <button
            onClick={() => setContentType('movie')}
            className={`yt-chip ${contentType === 'movie' ? 'yt-chip-active' : ''}`}
          >
            电影
          </button>
          <button
            onClick={() => setContentType('tv')}
            className={`yt-chip ${contentType === 'tv' ? 'yt-chip-active' : ''}`}
          >
            电视剧
          </button>
        </div>
      </div>
      <TagManager
        tags={tags}
        groups={groups}
        selectedTag={selectedTag}
        selectedTags={selectedTags}
        showTagManager={showTagManager}
        newTagInput={newTagInput}
        justAddedTag={justAddedTag}
        onTagSelect={(tagId) => {
          const tag = tags.find(t => t.id === tagId);
          if (tag?.group === 'adult') {
            window.location.href = `/premium?q=${encodeURIComponent(tag.value)}`;
            return;
          }
          if (tagId === 'custom_高级' || tag?.label === '高级') {
            window.location.href = '/premium';
            return;
          }
          toggleTag(tagId);
        }}
        onTagDelete={handleDeleteTag}
        onToggleManager={() => setShowTagManager(!showTagManager)}
        onRestoreDefaults={handleRestoreDefaults}
        onNewTagInputChange={setNewTagInput}
        onAddTag={handleAddTag}
        onDragEnd={handleDragEnd}
        onJustAddedTagHandled={() => setJustAddedTag(false)}
        isLoadingTags={isLoadingTags}
      />

      <MovieGrid
        movies={movies}
        loading={loading}
        hasMore={hasMore}
        onMovieClick={handleMovieClick}
        prefetchRef={prefetchRef}
        loadMoreRef={loadMoreRef}
      />
    </div>
  );
}

/**
 * MovieCard - YouTube 风格视频卡
 * 16:9 缩略图 + 12px 圆角 + 两行标题 + 次要信息
 */

import { memo, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { Icons } from '@/components/ui/Icon';

interface DoubanMovie {
  id: string;
  title: string;
  cover: string;
  rate: string;
  url: string;
}

interface MovieCardProps {
  movie: DoubanMovie;
  onMovieClick: (movie: DoubanMovie) => void;
}

export const MovieCard = memo(function MovieCard({ movie, onMovieClick }: MovieCardProps) {
  const [imageError, setImageError] = useState(false);
  const [fallbackError, setFallbackError] = useState(false);

  return (
    <Link
      href={`/?q=${encodeURIComponent(movie.title)}`}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onMovieClick(movie);
      }}
      className="yt-card group"
    >
      <div className="yt-thumb">
        {!imageError ? (
          <Image
            src={movie.cover}
            alt={movie.title}
            fill
            className="object-cover"
            sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 25vw"
            loading="lazy"
            unoptimized
            referrerPolicy="no-referrer"
            onError={() => setImageError(true)}
          />
        ) : !fallbackError ? (
          <Image
            src="/placeholder-poster.svg"
            alt={movie.title}
            fill
            className="object-contain p-8"
            sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 25vw"
            unoptimized
            onError={() => setFallbackError(true)}
          />
        ) : (
          <div className="yt-thumb-fallback">暂无图片</div>
        )}

        {movie.rate && parseFloat(movie.rate) > 0 && (
          <div className="yt-rate">
            <Icons.Star size={11} className="text-yellow-400 fill-yellow-400" />
            <span>{movie.rate}</span>
          </div>
        )}
      </div>

      <div className="yt-card-meta">
        <div className="yt-avatar">{movie.title.slice(0, 1)}</div>
        <div className="yt-card-text">
          <h3 className="yt-card-title">{movie.title}</h3>
          <div className="yt-card-sub">
            豆瓣 {movie.rate || '—'} · 影视
          </div>
        </div>
      </div>
    </Link>
  );
});

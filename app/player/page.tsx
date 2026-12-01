'use client';

import { Suspense, useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { VideoPlayer } from '@/components/player/VideoPlayer';
import { VideoMetadata } from '@/components/player/VideoMetadata';
import { EpisodeList } from '@/components/player/EpisodeList';
import { PlayerError } from '@/components/player/PlayerError';
import { SourceSelector, SourceInfo } from '@/components/player/SourceSelector';
import { useVideoPlayer } from '@/lib/hooks/useVideoPlayer';
import { useHistory } from '@/lib/store/history-store';
import { FavoritesSidebar } from '@/components/favorites/FavoritesSidebar';
import { FavoriteButton } from '@/components/favorites/FavoriteButton';
import { SaveActions } from '@/components/library/SaveActions';
import { PlayerNavbar } from '@/components/player/PlayerNavbar';
import { settingsStore } from '@/lib/store/settings-store';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import Image from 'next/image';
import {
  getCachedSmartSource,
  qualityRank,
  qualityText,
  rememberSmartSource,
  resolveSmartSource,
  type SmartResolveResponse,
  type SmartSourceResult,
} from '@/lib/utils/smart-source';

async function isManifestPlayable(url: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/proxy?url=${encodeURIComponent(url)}`, { cache: 'no-store' });
    if (!res.ok) return false;
    const text = await res.text();
    return text.trimStart().startsWith('#EXTM3U');
  } catch {
    return false;
  }
}

function PlayerContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const isPremium = searchParams.get('premium') === '1';
  const { addToHistory } = useHistory(isPremium);

  const videoId = searchParams.get('id');
  const source = searchParams.get('source');
  const title = searchParams.get('title');
  const episodeParam = searchParams.get('episode');
  const groupedSourcesParam = searchParams.get('groupedSources');

  // Track settings
  const [isReversed, setIsReversed] = useState(() =>
    typeof window !== 'undefined' ? settingsStore.getSettings().episodeReverseOrder : false
  );

  // Mobile tab state
  const [activeTab, setActiveTab] = useState<'episodes' | 'info' | 'sources'>('episodes');

  // Allow a few cross-source fallback attempts per playback, but never spin
  // forever on the same failing source.
  const fallbackTriedRef = useRef(0);
  const smartTriedRef = useRef<string[]>([]);
  const smartSearchedRef = useRef<string[]>([]);

  // Smart source selection state
  const [smartStatus, setSmartStatus] = useState<{
    state: 'idle' | 'resolving' | 'resolved' | 'none';
    text?: string;
    best?: SmartSourceResult;
  }>({ state: 'idle' });
  const smartResultRef = useRef<SmartResolveResponse | null>(null);
  const smartPromiseRef = useRef<Promise<SmartResolveResponse | null> | null>(null);
  const smartAbortRef = useRef<AbortController | null>(null);
  const smartGenerationRef = useRef(0);
  const playStartedAtRef = useRef(Date.now());
  const autoSwitchKeyRef = useRef('');
  const autoRunKeyRef = useRef('');

  // Sync with store changes if any (though usually it's one-way from UI to store)
  useEffect(() => {
    setIsReversed(settingsStore.getSettings().episodeReverseOrder);
  }, []);

  // Redirect if no video ID or source
  if (!videoId || !source) {
    router.push('/');
    return null;
  }

  const {
    videoData,
    loading,
    videoError,
    currentEpisode,
    playUrl,
    setCurrentEpisode,
    setPlayUrl,
    setVideoError,
    fetchVideoDetails,
  } = useVideoPlayer(videoId, source, episodeParam, isReversed);

  // Parse grouped sources if available
  const groupedSources = useMemo<SourceInfo[]>(() => {
    let sources: SourceInfo[] = [];
    if (groupedSourcesParam) {
      try {
        sources = JSON.parse(groupedSourcesParam);
      } catch {
        sources = [];
      }
    }

    // Always ensure the current source is in the list
    if (source && !sources.find(s => s.source === source)) {
      sources.unshift({
        id: videoId || '',
        source: source,
        sourceName: source,
        pic: videoData?.vod_pic
      });
    }
    return sources;
  }, [groupedSourcesParam, source, videoId, videoData?.vod_pic]);

  // Track current source for switching
  const [currentSourceId, setCurrentSourceId] = useState(source);

  // Add initial history entry when video data is loaded
  useEffect(() => {
    if (videoData && playUrl && videoId) {
      // Map episodes to include index
      const mappedEpisodes = videoData.episodes?.map((ep, idx) => ({
        name: ep.name || `第${idx + 1}集`,
        url: ep.url,
        index: idx,
      })) || [];

      addToHistory(
        videoId,
        videoData.vod_name || title || '未知视频',
        playUrl,
        currentEpisode,
        source,
        0, // Initial playback position
        0, // Will be updated by VideoPlayer
        videoData.vod_pic,
        mappedEpisodes
      );
    }
  }, [videoData, playUrl, videoId, currentEpisode, source, title, addToHistory]);

  const handleEpisodeClick = useCallback((episode: any, index: number) => {
    setCurrentEpisode(index);
    setPlayUrl(episode.url);
    setVideoError('');

    // Update URL to reflect current episode
    const params = new URLSearchParams(searchParams.toString());
    params.set('episode', index.toString());
    router.replace(`/player?${params.toString()}`, { scroll: false });
  }, [searchParams, router, setCurrentEpisode, setPlayUrl, setVideoError]);

  const handleToggleReverse = (reversed: boolean) => {
    setIsReversed(reversed);
    const settings = settingsStore.getSettings();
    settingsStore.saveSettings({
      ...settings,
      episodeReverseOrder: reversed
    });
  };

  // Handle auto-next episode
  const handleNextEpisode = useCallback(() => {
    const episodes = videoData?.episodes;
    if (!episodes) return;

    let nextIndex;
    if (!isReversed) {
      if (currentEpisode >= episodes.length - 1) return;
      nextIndex = currentEpisode + 1;
    } else {
      if (currentEpisode <= 0) return;
      nextIndex = currentEpisode - 1;
    }

    const nextEpisode = episodes[nextIndex];
    if (nextEpisode) {
      handleEpisodeClick(nextEpisode, nextIndex); // handleEpisodeClick relies on state setters, which are stable
    }
  }, [videoData, currentEpisode, isReversed, router, searchParams]); // handleEpisodeClick is not memoized, but uses stable hooks setters. wait, handleEpisodeClick is inline too!

  const switchToSource = useCallback((best: SmartSourceResult, reason: 'auto' | 'error' | 'cache') => {
    if (!best) return false;
    if (String(best.id) === String(videoId) && best.source === source) return false;
    const switchKey = `${best.source}:${best.id}:${best.episode}`;
    if (autoSwitchKeyRef.current === switchKey) return false;
    autoSwitchKeyRef.current = switchKey;
    playStartedAtRef.current = Date.now();

    const params = new URLSearchParams();
    params.set('id', String(best.id));
    params.set('source', best.source);
    params.set('title', best.title || videoData?.vod_name || title || '');
    params.set('episode', String(best.episode));
    params.set('autobest', '1');
    if (reason === 'error') params.set('fallback', '1');
    if (isPremium) params.set('premium', '1');
    if (groupedSourcesParam) params.set('groupedSources', groupedSourcesParam);

    router.replace(`/player?${params.toString()}`);
    return true;
  }, [videoId, source, videoData?.vod_name, title, isPremium, groupedSourcesParam, router]);

  const runSmartResolve = useCallback(async (reason: 'auto' | 'error') => {
    const query = (videoData?.vod_name || title || '').trim();
    if (!query) return null;
    if (smartPromiseRef.current) return smartPromiseRef.current;

    const generation = smartGenerationRef.current;
    const controller = new AbortController();
    smartAbortRef.current = controller;
    setSmartStatus({
      state: 'resolving',
      text: reason === 'error' ? '当前源不可用，正在匹配可用高清源…' : '正在自动优选高清源…',
    });

    let promise: Promise<SmartResolveResponse | null> | null = null;
    promise = (async () => {
      try {
        const settings = settingsStore.getSettings();
        const sources = [...settings.sources, ...settings.premiumSources];

        const candidates: Array<{ id: string | number; source: string; sourceName?: string; name?: string }> = [];
        if (videoId && source) {
          candidates.push({ id: videoId, source, sourceName: source, name: query });
        }
        for (const item of groupedSources) {
          if (!item?.id || !item?.source) continue;
          candidates.push({
            id: String(item.id),
            source: item.source,
            sourceName: item.sourceName,
            name: query,
          });
        }

        let result: SmartResolveResponse | null = null;
        // Accumulated across every attempt of this playback, so a retry after a
        // dead end never probes the same source twice.
        const tried: string[] = [...smartTriedRef.current];
        const searched: string[] = [...smartSearchedRef.current];
        const triedSourceCount = () => new Set(tried.map(item => item.split(':')[0])).size;
        const resolveStartedAt = Date.now();
        const MAX_ROUNDS = 8;
        const MAX_TOTAL_MS = 150000;
        let playbackHealthy = false;

        // Keep searching instead of giving up after the first batch: round 0 is
        // the fast pass, later rounds sweep every remaining source until one is
        // verified or the whole source list is genuinely exhausted.
        for (let round = 0; round < MAX_ROUNDS; round += 1) {
          if (controller.signal.aborted) break;
          if (Date.now() - resolveStartedAt > MAX_TOTAL_MS) break;
          if (round > 0) {
            setSmartStatus({
              state: 'resolving',
              text: `已试 ${triedSourceCount()} 个源，正在继续搜索…`,
            });
          }
          const attempt = await resolveSmartSource({
            title: query,
            id: round === 0 ? videoId || undefined : undefined,
            source: round === 0 ? source || undefined : undefined,
            episode: currentEpisode,
            candidates,
            sources,
            deep: round > 0,
            exclude: [...tried],
            excludeSources: [...searched],
            force: round > 0 || reason === 'error',
          }, controller.signal);
          result = attempt;
          for (const item of attempt.tried || []) if (!tried.includes(item)) tried.push(item);
          for (const item of attempt.searched || []) if (!searched.includes(item)) searched.push(item);
          smartTriedRef.current = [...tried];
          smartSearchedRef.current = [...searched];
          if (attempt.best || attempt.exhausted) break;

          // The current source is already playing well in this browser. Do not
          // keep the user waiting on a background sweep just to chase a higher
          // number on the badge.
          if (reason === 'auto' && round === 0) {
            const live = typeof document !== 'undefined' ? document.querySelector('video') : null;
            if (
              live &&
              live.readyState >= 3 &&
              live.videoHeight >= 720 &&
              live.currentTime > 1 &&
              !live.error
            ) {
              playbackHealthy = true;
              break;
            }
          }
        }

        if (playbackHealthy) {
          setSmartStatus({
            state: 'resolved',
            text: '当前源播放正常，已跳过换源',
          });
          return null;
        }

        if (generation !== smartGenerationRef.current) return null;
        if (!result) return null;
        smartResultRef.current = result;

        const best = result.best;
        if (!best) {
          setSmartStatus({
            state: 'none',
            text: triedSourceCount() > 0
              ? `已遍历 ${triedSourceCount()} 个源，均无可用播放源`
              : '暂未找到可验证的播放源',
          });
          return result;
        }

        rememberSmartSource(query, currentEpisode, best);
        const isCurrent = String(best.id) === String(videoId) && best.source === source;
        setSmartStatus({
          state: 'resolved',
          best,
          text: isCurrent
            ? `当前源已优选：${qualityText(best)}`
            : `已优选 ${qualityText(best)} · ${best.sourceName}`,
        });

        // The <video> element reports what is actually decoded right now, which
        // is more trustworthy than probing the current source again.
        const liveVideo = typeof document !== 'undefined' ? document.querySelector('video') : null;
        const liveHeight =
          liveVideo && liveVideo.readyState >= 2 && liveVideo.videoHeight > 0 ? liveVideo.videoHeight : 0;
        const currentRank = Math.max(qualityRank(result.current), liveHeight);
        const bestRank = qualityRank(best);
        const elapsed = Date.now() - playStartedAtRef.current;
        const liveUsable = Boolean(
          liveVideo && liveVideo.readyState >= 2 && liveVideo.videoHeight > 0 && !liveVideo.error
        );
        // A black screen must never be kept just because the only working
        // source is 480P: any verified playable source beats a dead one.
        const currentLooksDead =
          reason === 'error' || (elapsed > 4000 && currentRank <= 0 && !liveUsable);
        const shouldSwitch =
          !isCurrent &&
          (currentLooksDead ||
            (elapsed < 90000 && bestRank > currentRank + 240));

        if (shouldSwitch) {
          switchToSource(best, reason);
        }
        return result;
      } catch (error) {
        if (!controller.signal.aborted && generation === smartGenerationRef.current) {
          setSmartStatus({ state: 'none', text: '自动选源失败，已保留当前源' });
        }
        return null;
      } finally {
        if (smartPromiseRef.current === promise) smartPromiseRef.current = null;
        if (smartAbortRef.current === controller) smartAbortRef.current = null;
      }
    })();

    smartPromiseRef.current = promise;
    return promise;
  }, [
    videoData?.vod_name,
    title,
    videoId,
    source,
    groupedSources,
    currentEpisode,
    switchToSource,
  ]);

  const handlePlaybackError = useCallback(async () => {
    if (fallbackTriedRef.current >= 3) return;
    fallbackTriedRef.current += 1;
    const result = await runSmartResolve('error');
    if (result?.best) switchToSource(result.best, 'error');
  }, [runSmartResolve, switchToSource]);

  // New episode / new play URL: reset per-playback guards and smart state.
  useEffect(() => {
    if (!playUrl) return;
    playStartedAtRef.current = Date.now();
    smartGenerationRef.current += 1;
    smartResultRef.current = null;
    smartPromiseRef.current = null;
    fallbackTriedRef.current = 0;
  }, [playUrl]);

  // A previous resolve for the same title lets repeat clicks start playing the
  // proven best source immediately, without waiting for probes again.
  useEffect(() => {
    if (loading || !title || !videoId || !source) return;
    if (searchParams.get('autobest') === '1') return;
    const cached = getCachedSmartSource(title, currentEpisode);
    if (!cached) return;
    if (String(cached.id) === String(videoId) && cached.source === source) return;
    setSmartStatus({
      state: 'resolved',
      best: cached,
      text: `已优选 ${qualityText(cached)} · ${cached.sourceName}`,
    });
    switchToSource(cached, 'cache');
  }, [loading, title, videoId, source, currentEpisode, searchParams, switchToSource]);

  // Resolve in the background as soon as details are ready. Playback is never
  // blocked: a good current source keeps playing while probes run in parallel.
  useEffect(() => {
    if (loading || !title || !videoId || !source) return;
    const runKey = `${videoId}:${source}:${currentEpisode}:${title}`;
    if (autoRunKeyRef.current === runKey) return;
    autoRunKeyRef.current = runKey;
    const timer = setTimeout(() => {
      void runSmartResolve('auto');
    }, videoError ? 0 : 600);
    return () => clearTimeout(timer);
  }, [loading, videoError, title, videoId, source, currentEpisode, runSmartResolve]);

  useEffect(() => () => {
    smartAbortRef.current?.abort();
  }, []);

  // Preflight the manifest so a region-blocked source fails over in seconds
  // instead of leaving Hls.js retrying at 0:00 for a minute or more.
  useEffect(() => {
    if (!playUrl) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const playable = await isManifestPlayable(playUrl);
      if (!cancelled && !playable) {
        setSmartStatus({ state: 'resolving', text: '当前源不可用，正在匹配可用高清源…' });
        handlePlaybackError();
      }
    }, 800);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [playUrl, handlePlaybackError]);

  return (
    <div className="yt-watch-page min-h-screen bg-[var(--bg-color)]">
      {/* Glass Navbar */}
      <PlayerNavbar isPremium={isPremium} />

      <main className="mx-auto w-full max-w-[1754px] px-4 sm:px-6 pb-20 pt-2">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20">
            <div className="animate-spin rounded-full h-16 w-16 border-4 border-[var(--accent-color)] border-t-transparent mb-4"></div>
            <p className="text-[var(--text-color-secondary)]">正在加载视频详情...</p>
          </div>
        ) : videoError && !videoData ? (
          <PlayerError
            error={videoError}
            onBack={() => router.back()}
            onRetry={fetchVideoDetails}
          />
        ) : (
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_402px]">
            {/* Video Player Section */}
            <div className="min-w-0 space-y-6">
              {smartStatus.state !== 'idle' && (
                <div
                  data-testid="smart-source-status"
                  className="flex items-center gap-2 rounded-full border border-[var(--glass-border)] bg-[color-mix(in_srgb,var(--glass-bg)_80%,transparent)] px-3 py-1.5 text-xs text-[var(--text-color-secondary)]"
                >
                  {smartStatus.state === 'resolving' ? (
                    <span className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--accent-color)] border-t-transparent" />
                  ) : (
                    <span
                      className={`h-2 w-2 rounded-full ${
                        smartStatus.state === 'resolved' ? 'bg-emerald-500' : 'bg-amber-500'
                      }`}
                    />
                  )}
                  <span className="truncate">{smartStatus.text || '自动选源'}</span>
                  <span className="ml-auto shrink-0 rounded-full bg-[var(--accent-color)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--accent-color)]">
                    自动选源
                  </span>
                </div>
              )}
              <VideoPlayer
                playUrl={playUrl}
                videoId={videoId || undefined}
                currentEpisode={currentEpisode}
                onBack={() => router.back()}
                totalEpisodes={videoData?.episodes?.length || 0}
                onNextEpisode={handleNextEpisode}
                isReversed={isReversed}
                isPremium={isPremium}
                onPlaybackError={handlePlaybackError}
              />
              <div className="hidden lg:block">
                <VideoMetadata
                  videoData={videoData}
                  source={source}
                  title={title}
                />
              </div>

              {/* Favorite Button for current video */}
              {videoData && videoId && (
                <div className="flex flex-wrap items-center gap-3 mt-4">
                  <FavoriteButton
                    videoId={videoId}
                    source={source}
                    title={videoData.vod_name || title || '未知视频'}
                    poster={videoData.vod_pic}
                    type={videoData.type_name}
                    year={videoData.vod_year}
                    size={20}
                    isPremium={isPremium}
                  />
                  <span className="text-sm text-[var(--text-color-secondary)]">
                    收藏这个视频
                  </span>
                  <SaveActions
                    videoId={videoId}
                    source={source}
                    title={videoData.vod_name || title || '未知视频'}
                    poster={videoData.vod_pic}
                    type={videoData.type_name}
                    year={videoData.vod_year}
                  />
                </div>
              )}
            </div>

            {/* Sidebar with sticky wrapper */}
            <div className="min-w-0">
              <div className="xl:sticky xl:top-24 space-y-6">
                {/* Mobile Tabs */}
                {groupedSources.length > 0 && (
                  <SegmentedControl
                    options={[
                      { label: '选集', value: 'episodes' },
                      { label: '简介', value: 'info' },
                      ...(groupedSources.length > 1 ? [{ label: '来源', value: 'sources' as const }] : []),
                    ]}
                    value={activeTab}
                    onChange={setActiveTab}
                    className="lg:hidden mb-4"
                  />
                )}

                {/* Info Tab Content - Mobile Only */}
                <div className={activeTab !== 'info' ? 'hidden' : 'block lg:hidden'}>
                  <VideoMetadata
                    videoData={videoData}
                    source={source}
                    title={title}
                  />
                </div>

                {/* Episode List - Visible if desktop OR active mobile tab */}
                <div className={activeTab !== 'episodes' ? 'hidden lg:block' : 'block'}>
                  <EpisodeList
                    episodes={videoData?.episodes || null}
                    currentEpisode={currentEpisode}
                    isReversed={isReversed}
                    onEpisodeClick={handleEpisodeClick}
                    onToggleReverse={handleToggleReverse}
                  />
                </div>

                {/* Source Selector - Visible if (desktop AND grouped sources) OR (active mobile tab AND grouped sources) */}
                {groupedSources.length > 0 && (
                  <div className={activeTab !== 'sources' ? 'hidden lg:block' : 'block'}>
                    <SourceSelector
                      sources={groupedSources}
                      currentSource={currentSourceId || source || ''}
                      onSourceChange={(newSource) => {
                        // Navigate to same video with different source
                        const params = new URLSearchParams();
                        params.set('id', String(newSource.id));
                        params.set('source', newSource.source);
                        params.set('title', title || '');
                        if (groupedSourcesParam) {
                          params.set('groupedSources', groupedSourcesParam);
                        }
                        setCurrentSourceId(newSource.source);
                        router.replace(`/player?${params.toString()}`, { scroll: false });
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Favorites Sidebar - Left */}
      <FavoritesSidebar isPremium={isPremium} />
    </div>
  );
}

export default function PlayerPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-color)]">
        <div className="animate-spin rounded-full h-16 w-16 border-4 border-[var(--accent-color)] border-t-transparent"></div>
      </div>
    }>
      <PlayerContent />
    </Suspense>
  );
}

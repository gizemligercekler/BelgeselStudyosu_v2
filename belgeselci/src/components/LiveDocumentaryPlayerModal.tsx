import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Music,
  Pause,
  Pencil,
  Play,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  AtmosphereFxMode,
  BrandMusicTrackInfo,
  BrandPackagingConfig,
  ChapterTitleEntry,
  RealSfxEvent,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';
import {
  CinemaVfxPreviewOverlay,
  resolvePreviewAtmosphereProfile,
} from './CinemaVfxPreviewOverlay';
import {
  buildProjectAudioUrl,
  fetchBrandStatus,
  getSfxPreviewUrl,
} from '../services/editorApi';
import { buildProjectMediaUrl } from '../utils/sceneMediaMeta';
import { resolveEffectiveSceneMoodGrade, type VisualMoodPreset } from '../utils/visualMood';
import {
  computeKenBurnsCssTransform,
  dbToLinearGain,
  findActiveChapterAtTime,
  findActiveSceneAtTime,
  findActiveSubtitleCue,
  formatLiveTimecode,
  parseSrtText,
  resolveSceneEffectiveLiveSfx,
  subtitleSegmentsToLiveCues,
} from '../utils/livePlayerMath';

interface LiveDocumentaryPlayerModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectSlug: string | null;
  projectTitle?: string;
  audioUrl: string | null;
  totalDurationSec: number;
  scenes: TimelineScene[];
  chapters?: ChapterTitleEntry[];
  subtitleSegments?: TranscriptSegment[];
  subtitlesSrtText?: string;
  subtitleSyncOffsetSec?: number;
  dissolveDurationSec?: number;
  zoomSpeedPerSec?: number;
  visualMoodPreset?: VisualMoodPreset | string;
  atmosphereFxMode?: AtmosphereFxMode;
  realSfxEvents?: RealSfxEvent[];
  userSfxDefaults?: Record<string, number> | null;
  brandConfig?: BrandPackagingConfig | null;
  brandMusicTracks?: BrandMusicTrackInfo[];
  initialSceneIndex?: number;
  onMuteSceneSfx?: (sceneId: string) => void | Promise<void>;
  onJumpToScene?: (sceneIndex: number, sceneId: string) => void;
}

const PLAYBACK_RATES = [1, 1.25, 1.5] as const;

function resolveSceneVisualSource(
  scene: TimelineScene | null | undefined,
  projectSlug: string | null
): {
  kind: 'video' | 'image' | 'missing_motion' | 'empty';
  url: string | null;
  fallbackImageUrl: string | null;
  isMotionGraphic: boolean;
} {
  if (!scene) return { kind: 'empty', url: null, fallbackImageUrl: null, isMotionGraphic: false };
  const isMotion = scene.mediaType === 'motion_graphic';
  const renderedMotionPath = String(scene.motionSpec?.renderedPath || '').trim();
  const backdropPath = String(
    (scene.motionSpec?.data as Record<string, unknown> | undefined)?.imagePath ||
      (scene.motionSpec?.data as Record<string, unknown> | undefined)?.backdrop ||
      scene.imagePath ||
      scene.filename ||
      ''
  ).trim();
  const fallbackImageUrl =
    (projectSlug && backdropPath && !/\.(mp4|mov|webm|mkv)$/i.test(backdropPath)
      ? buildProjectMediaUrl(projectSlug, backdropPath)
      : null) ||
    scene.previewUrl ||
    null;

  if (isMotion) {
    if (renderedMotionPath && projectSlug) {
      return {
        kind: 'video',
        url: buildProjectMediaUrl(projectSlug, renderedMotionPath),
        fallbackImageUrl,
        isMotionGraphic: true,
      };
    }
    return {
      kind: 'missing_motion',
      url: fallbackImageUrl,
      fallbackImageUrl,
      isMotionGraphic: true,
    };
  }

  const clipPath = String(scene.videoClips?.[0]?.path || '').trim();
  if (
    (scene.mediaType === 'stock_video' || scene.mediaType === 'ai_video' || /\.(mp4|mov|webm|mkv)$/i.test(scene.filename || '')) &&
    projectSlug
  ) {
    const vidPath = clipPath || scene.filename;
    if (vidPath) {
      return {
        kind: 'video',
        url: buildProjectMediaUrl(projectSlug, vidPath),
        fallbackImageUrl,
        isMotionGraphic: false,
      };
    }
  }

  if (projectSlug && (scene.imagePath || scene.filename)) {
    const url = buildProjectMediaUrl(projectSlug, scene.imagePath || scene.filename);
    return { kind: 'image', url, fallbackImageUrl: url, isMotionGraphic: false };
  }
  if (scene.previewUrl) {
    return { kind: 'image', url: scene.previewUrl, fallbackImageUrl: scene.previewUrl, isMotionGraphic: false };
  }
  return { kind: 'empty', url: null, fallbackImageUrl: null, isMotionGraphic: false };
}

export const LiveDocumentaryPlayerModal: React.FC<LiveDocumentaryPlayerModalProps> = ({
  isOpen,
  onClose,
  projectSlug,
  projectTitle,
  audioUrl,
  totalDurationSec,
  scenes,
  chapters = [],
  subtitleSegments,
  subtitlesSrtText,
  subtitleSyncOffsetSec = 0,
  dissolveDurationSec = 0.8,
  zoomSpeedPerSec = 0.0085,
  visualMoodPreset = 'neutral',
  atmosphereFxMode = 'subtle',
  realSfxEvents = [],
  userSfxDefaults,
  brandConfig: brandConfigProp,
  brandMusicTracks: brandMusicTracksProp,
  initialSceneIndex = 0,
  onMuteSceneSfx,
  onJumpToScene,
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<(typeof PLAYBACK_RATES)[number]>(1);
  const [bgmMuted, setBgmMuted] = useState(false);
  const [sfxMutedGlobal, setSfxMutedGlobal] = useState(false);
  const [localMutedSceneIds, setLocalMutedSceneIds] = useState<Set<string>>(() => new Set());
  const [loadedBrandConfig, setLoadedBrandConfig] = useState<BrandPackagingConfig | null>(brandConfigProp || null);
  const [loadedMusicTracks, setLoadedMusicTracks] = useState<BrandMusicTrackInfo[]>(brandMusicTracksProp || []);
  const [sfxMuteFeedback, setSfxMuteFeedback] = useState<string | null>(null);

  const narratorAudioRef = useRef<HTMLAudioElement | null>(null);
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const wallLastTsRef = useRef<number | null>(null);
  const currentTimeRef = useRef<number>(0);

  // Web Audio API refs for precise dB-calibrated SFX playback + smooth fade-in/out
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sfxBufferCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const activeSfxSourceRef = useRef<{
    sceneId: string;
    filePath: string;
    source: AudioBufferSourceNode;
    gainNode: GainNode;
  } | null>(null);
  const sfxLoadTokenRef = useRef<number>(0);

  const effectiveDuration = useMemo(() => {
    const lastEnd = scenes.length > 0 ? scenes[scenes.length - 1].endSec : 0;
    return Math.max(1, Number(totalDurationSec || 0), Number(lastEnd || 0));
  }, [scenes, totalDurationSec]);

  const effectiveAudioUrl = useMemo(() => {
    if (audioUrl) return audioUrl;
    if (projectSlug) return buildProjectAudioUrl(projectSlug);
    return null;
  }, [audioUrl, projectSlug]);

  // Fetch brand music info if not supplied by caller (e.g., opened from Step2Timeline)
  useEffect(() => {
    if (!isOpen) return;
    if (brandConfigProp) setLoadedBrandConfig(brandConfigProp);
    if (brandMusicTracksProp && brandMusicTracksProp.length > 0) {
      setLoadedMusicTracks(brandMusicTracksProp);
      return;
    }
    if (!projectSlug) return;
    let cancelled = false;
    fetchBrandStatus(projectSlug)
      .then((res) => {
        if (cancelled) return;
        if (res?.defaults && !brandConfigProp) setLoadedBrandConfig(res.defaults);
        if (Array.isArray(res?.musicTracks)) setLoadedMusicTracks(res.musicTracks);
      })
      .catch(() => {
        // BGM is optional
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, projectSlug, brandConfigProp, brandMusicTracksProp]);

  const activeBgmTrackUrl = useMemo(() => {
    const cfg = brandConfigProp || loadedBrandConfig;
    if (!cfg?.musicEnabled) return null;
    const tracks = brandMusicTracksProp?.length ? brandMusicTracksProp : loadedMusicTracks;
    if (!tracks.length) return null;
    const selectedNames = Array.isArray(cfg.musicTracks) ? cfg.musicTracks : [];
    if (selectedNames.length > 0) {
      const firstMatch = tracks.find(
        (t) => selectedNames.includes(t.filename) || selectedNames.includes(t.path)
      );
      if (firstMatch?.url) return firstMatch.url;
    }
    return tracks[0]?.url || null;
  }, [brandConfigProp, loadedBrandConfig, brandMusicTracksProp, loadedMusicTracks]);

  const bgmGainLinear = useMemo(() => {
    const cfg = brandConfigProp || loadedBrandConfig;
    const duckDb = typeof cfg?.musicDuckDb === 'number' && Number.isFinite(cfg.musicDuckDb) ? cfg.musicDuckDb : -22;
    return Math.min(1, dbToLinearGain(duckDb));
  }, [brandConfigProp, loadedBrandConfig]);

  const subtitleCues = useMemo(() => {
    if (subtitlesSrtText && subtitlesSrtText.trim().length > 0) {
      const parsed = parseSrtText(subtitlesSrtText);
      if (parsed.length > 0) return parsed;
    }
    return subtitleSegmentsToLiveCues(subtitleSegments);
  }, [subtitlesSrtText, subtitleSegments]);

  const matchedRealSfxByIndex = useMemo(() => {
    const map = new Map<number, RealSfxEvent>();
    for (const ev of realSfxEvents || []) {
      if (typeof ev.sceneIndex === 'number' && !map.has(ev.sceneIndex)) {
        map.set(ev.sceneIndex, ev);
      }
    }
    return map;
  }, [realSfxEvents]);

  const activeSnapshot = useMemo(
    () => findActiveSceneAtTime(scenes, currentTimeSec, dissolveDurationSec),
    [scenes, currentTimeSec, dissolveDurationSec]
  );

  const activeScene = activeSnapshot?.scene || null;
  const activeSceneIndex = activeSnapshot?.index ?? 0;

  const activeSceneWithLocalMute = useMemo(() => {
    if (!activeScene) return null;
    if (localMutedSceneIds.has(activeScene.id)) {
      return { ...activeScene, muteAutoSfx: true };
    }
    return activeScene;
  }, [activeScene, localMutedSceneIds]);

  const activeSfxPlan = useMemo(
    () =>
      resolveSceneEffectiveLiveSfx(
        activeSceneWithLocalMute,
        activeSceneIndex,
        matchedRealSfxByIndex,
        userSfxDefaults
      ),
    [activeSceneWithLocalMute, activeSceneIndex, matchedRealSfxByIndex, userSfxDefaults]
  );

  const activeSubtitle = useMemo(
    () => findActiveSubtitleCue(subtitleCues, currentTimeSec, subtitleSyncOffsetSec),
    [subtitleCues, currentTimeSec, subtitleSyncOffsetSec]
  );

  const activeChapter = useMemo(
    () => findActiveChapterAtTime(chapters, currentTimeSec),
    [chapters, currentTimeSec]
  );

  const activeVisual = useMemo(
    () => resolveSceneVisualSource(activeScene, projectSlug),
    [activeScene, projectSlug]
  );

  const nextVisual = useMemo(
    () => resolveSceneVisualSource(activeSnapshot?.nextScene, projectSlug),
    [activeSnapshot?.nextScene, projectSlug]
  );

  const activeMoodGrade = useMemo(
    () => resolveEffectiveSceneMoodGrade(visualMoodPreset, activeScene),
    [visualMoodPreset, activeScene]
  );

  const activeVfxProfile = useMemo(
    () => resolvePreviewAtmosphereProfile(activeScene, atmosphereFxMode),
    [activeScene, atmosphereFxMode]
  );

  const stopActiveSfx = useCallback((immediate = false) => {
    sfxLoadTokenRef.current += 1;
    const current = activeSfxSourceRef.current;
    if (!current) return;
    activeSfxSourceRef.current = null;
    try {
      const ctx = audioCtxRef.current;
      if (!immediate && ctx && ctx.state === 'running') {
        const now = ctx.currentTime;
        current.gainNode.gain.cancelScheduledValues(now);
        current.gainNode.gain.setValueAtTime(current.gainNode.gain.value, now);
        current.gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.12);
        setTimeout(() => {
          try {
            current.source.stop();
            current.source.disconnect();
            current.gainNode.disconnect();
          } catch {
            // already stopped
          }
        }, 140);
      } else {
        current.source.stop();
        current.source.disconnect();
        current.gainNode.disconnect();
      }
    } catch {
      // ignore teardown race
    }
  }, []);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const AudioCtxCtor =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) return null;
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioCtxCtor();
    }
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  // Trigger scene SFX via Web Audio API whenever playing scene changes
  useEffect(() => {
    if (!isOpen || !isPlaying || sfxMutedGlobal || !activeScene || !activeSfxPlan.active || !activeSfxPlan.filePath) {
      stopActiveSfx(false);
      return;
    }

    const existing = activeSfxSourceRef.current;
    if (existing && existing.sceneId === activeScene.id && existing.filePath === activeSfxPlan.filePath) {
      // Already playing this scene's SFX — live-update gain if dB changed
      const ctx = audioCtxRef.current;
      if (ctx) {
        existing.gainNode.gain.setTargetAtTime(activeSfxPlan.linearGain, ctx.currentTime, 0.05);
      }
      return;
    }

    stopActiveSfx(false);
    const token = ++sfxLoadTokenRef.current;
    const filePath = activeSfxPlan.filePath;
    const sceneId = activeScene.id;
    const targetGain = activeSfxPlan.linearGain;
    const fadeIn = Math.min(1.5, Math.max(0.05, activeSfxPlan.fadeInSec));
    const sceneRemainingSec = Math.max(0.4, (activeSnapshot?.durationSec || 4) - (activeSnapshot?.localTimeSec || 0));
    const fadeOut = Math.min(sceneRemainingSec * 0.4, Math.max(0.1, activeSfxPlan.fadeOutSec));

    const startBuffer = (ctx: AudioContext, buf: AudioBuffer) => {
      if (token !== sfxLoadTokenRef.current) return;
      try {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const gain = ctx.createGain();
        const now = ctx.currentTime;
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(Math.max(0.0001, targetGain), now + fadeIn);

        const playDur = Math.min(buf.duration, sceneRemainingSec);
        if (playDur > fadeIn + fadeOut) {
          gain.gain.setValueAtTime(Math.max(0.0001, targetGain), now + playDur - fadeOut);
          gain.gain.linearRampToValueAtTime(0.0001, now + playDur);
        }

        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(now, 0, Math.max(0.1, playDur + 0.05));
        activeSfxSourceRef.current = { sceneId, filePath, source: src, gainNode: gain };
        src.onended = () => {
          if (activeSfxSourceRef.current?.source === src) {
            activeSfxSourceRef.current = null;
          }
        };
      } catch {
        // ignore audio decode/start race
      }
    };

    const ctx = ensureAudioContext();
    if (!ctx) return;

    const cached = sfxBufferCacheRef.current.get(filePath);
    if (cached) {
      startBuffer(ctx, cached);
      return;
    }

    fetch(getSfxPreviewUrl(filePath))
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((arr) => (arr ? ctx.decodeAudioData(arr.slice(0)) : null))
      .then((decoded) => {
        if (!decoded || token !== sfxLoadTokenRef.current) return;
        sfxBufferCacheRef.current.set(filePath, decoded);
        startBuffer(ctx, decoded);
      })
      .catch(() => {
        // Missing/undecodable SFX should never interrupt playback
      });
  }, [
    isOpen,
    isPlaying,
    sfxMutedGlobal,
    activeScene?.id,
    activeSfxPlan.active,
    activeSfxPlan.filePath,
    activeSfxPlan.linearGain,
    activeSfxPlan.fadeInSec,
    activeSfxPlan.fadeOutSec,
    ensureAudioContext,
    stopActiveSfx,
  ]);

  // Reset to initialSceneIndex whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    setLocalMutedSceneIds(new Set());
    setSfxMuteFeedback(null);
    const startIdx = Math.max(0, Math.min(scenes.length - 1, initialSceneIndex || 0));
    const startSec = scenes[startIdx]?.startSec ?? 0;
    currentTimeRef.current = startSec;
    setCurrentTimeSec(startSec);
    setIsPlaying(false);
    if (narratorAudioRef.current) {
      narratorAudioRef.current.pause();
      try {
        narratorAudioRef.current.currentTime = startSec;
      } catch {
        // audio metadata not yet loaded
      }
    }
    if (bgmAudioRef.current) {
      bgmAudioRef.current.pause();
    }
  }, [isOpen, initialSceneIndex, scenes]);

  // Full cleanup when closing or unmounting
  useEffect(() => {
    if (isOpen) return;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    stopActiveSfx(true);
    if (narratorAudioRef.current) {
      narratorAudioRef.current.pause();
    }
    if (bgmAudioRef.current) {
      bgmAudioRef.current.pause();
    }
    if (videoRef.current) {
      videoRef.current.pause();
    }
  }, [isOpen, stopActiveSfx]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      stopActiveSfx(true);
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, [stopActiveSfx]);

  // Sync playback rate & BGM volume
  useEffect(() => {
    if (narratorAudioRef.current) {
      narratorAudioRef.current.playbackRate = playbackRate;
    }
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    const bgm = bgmAudioRef.current;
    if (!bgm) return;
    bgm.volume = bgmMuted ? 0 : Math.max(0, Math.min(1, bgmGainLinear));
  }, [bgmMuted, bgmGainLinear, activeBgmTrackUrl]);

  // Sync foreground <video> element (motion MP4 / stock video / AI video) to scene local time
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || activeVisual.kind !== 'video' || !activeSnapshot) return;
    const targetLocal = Math.max(0, activeSnapshot.localTimeSec);
    if (Number.isFinite(vid.duration) && vid.duration > 0.1) {
      const clampedTarget = Math.min(Math.max(0, vid.duration - 0.05), targetLocal);
      if (Math.abs(vid.currentTime - clampedTarget) > 0.35) {
        try {
          vid.currentTime = clampedTarget;
        } catch {
          // wait for metadata
        }
      }
    }
    vid.playbackRate = playbackRate;
    if (isPlaying && vid.paused) {
      vid.play().catch(() => {});
    } else if (!isPlaying && !vid.paused) {
      vid.pause();
    }
  }, [isPlaying, activeVisual.kind, activeVisual.url, activeSnapshot?.localTimeSec, playbackRate]);

  // Master clock loop (`requestAnimationFrame` driven by narrator `<audio>` or monotonic wall clock fallback)
  useEffect(() => {
    if (!isOpen || !isPlaying) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      wallLastTsRef.current = null;
      return;
    }

    const tick = (nowTs: number) => {
      const audioEl = narratorAudioRef.current;
      if (audioEl && effectiveAudioUrl && !audioEl.paused && !audioEl.ended && Number.isFinite(audioEl.currentTime)) {
        currentTimeRef.current = audioEl.currentTime;
        setCurrentTimeSec(audioEl.currentTime);
      } else {
        if (wallLastTsRef.current === null) wallLastTsRef.current = nowTs;
        const dt = ((nowTs - wallLastTsRef.current) / 1000) * playbackRate;
        wallLastTsRef.current = nowTs;
        const nextT = currentTimeRef.current + dt;
        if (nextT >= effectiveDuration) {
          currentTimeRef.current = effectiveDuration;
          setCurrentTimeSec(effectiveDuration);
          setIsPlaying(false);
          if (bgmAudioRef.current) bgmAudioRef.current.pause();
          stopActiveSfx(false);
          return;
        }
        currentTimeRef.current = nextT;
        setCurrentTimeSec(nextT);
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isOpen, isPlaying, effectiveAudioUrl, effectiveDuration, playbackRate, stopActiveSfx]);

  const seekTo = useCallback(
    (targetSec: number) => {
      const clamped = Math.max(0, Math.min(effectiveDuration, targetSec));
      currentTimeRef.current = clamped;
      setCurrentTimeSec(clamped);
      stopActiveSfx(true);
      if (narratorAudioRef.current) {
        try {
          narratorAudioRef.current.currentTime = clamped;
        } catch {
          // ignore before loadedmetadata
        }
      }
      if (bgmAudioRef.current && bgmAudioRef.current.duration > 1) {
        try {
          bgmAudioRef.current.currentTime = clamped % bgmAudioRef.current.duration;
        } catch {
          // ignore
        }
      }
    },
    [effectiveDuration, stopActiveSfx]
  );

  const togglePlay = useCallback(() => {
    ensureAudioContext();
    setIsPlaying((prev) => {
      const next = !prev;
      const audioEl = narratorAudioRef.current;
      const bgmEl = bgmAudioRef.current;
      if (next) {
        if (currentTimeRef.current >= effectiveDuration - 0.15) {
          currentTimeRef.current = 0;
          setCurrentTimeSec(0);
          if (audioEl) {
            try {
              audioEl.currentTime = 0;
            } catch {
              // ignore
            }
          }
        }
        if (audioEl && effectiveAudioUrl) {
          audioEl.playbackRate = playbackRate;
          audioEl.play().catch(() => {});
        }
        if (bgmEl && activeBgmTrackUrl) {
          bgmEl.volume = bgmMuted ? 0 : Math.max(0, Math.min(1, bgmGainLinear));
          bgmEl.play().catch(() => {});
        }
      } else {
        if (audioEl) audioEl.pause();
        if (bgmEl) bgmEl.pause();
        stopActiveSfx(false);
      }
      return next;
    });
  }, [
    ensureAudioContext,
    effectiveDuration,
    effectiveAudioUrl,
    playbackRate,
    activeBgmTrackUrl,
    bgmMuted,
    bgmGainLinear,
    stopActiveSfx,
  ]);

  const jumpToSceneOffset = useCallback(
    (delta: number) => {
      if (!scenes.length) return;
      const targetIdx = Math.max(0, Math.min(scenes.length - 1, activeSceneIndex + delta));
      seekTo(scenes[targetIdx].startSec);
    },
    [scenes, activeSceneIndex, seekTo]
  );

  const handleMuteActiveSceneSfx = useCallback(async () => {
    if (!activeScene) return;
    stopActiveSfx(true);
    setLocalMutedSceneIds((prev) => {
      const next = new Set(prev);
      next.add(activeScene.id);
      return next;
    });
    setSfxMuteFeedback(`Sahne #${activeScene.orderNumber} SFX susturuldu ve kilitlendi`);
    setTimeout(() => setSfxMuteFeedback(null), 2600);
    if (onMuteSceneSfx) {
      await onMuteSceneSfx(activeScene.id);
    }
  }, [activeScene, onMuteSceneSfx, stopActiveSfx]);

  // Keyboard shortcuts (`Space`, `ArrowLeft`, `ArrowRight`, `Escape`)
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        seekTo(currentTimeRef.current - 5);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        seekTo(currentTimeRef.current + 5);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, togglePlay, onClose, seekTo]);

  if (!isOpen) return null;

  const kenBurnsTransform = activeSnapshot
    ? computeKenBurnsCssTransform(activeSnapshot.scene, activeSnapshot.progress, zoomSpeedPerSec)
    : 'none';
  const dissolveAlpha = activeSnapshot?.dissolveAlpha ?? 0;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/90 backdrop-blur-md p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Canlı Tam-Belgesel Önizleme"
    >
      {/* Hidden Master Audio & BGM Audio */}
      {effectiveAudioUrl && (
        <audio
          ref={narratorAudioRef}
          src={effectiveAudioUrl}
          preload="auto"
          onEnded={() => {
            setIsPlaying(false);
            if (bgmAudioRef.current) bgmAudioRef.current.pause();
            stopActiveSfx(false);
          }}
        />
      )}
      {activeBgmTrackUrl && (
        <audio ref={bgmAudioRef} src={activeBgmTrackUrl} loop preload="auto" />
      )}

      <div className="w-full max-w-6xl rounded-3xl bg-[#0D0F14] border border-white/10 shadow-2xl overflow-hidden flex flex-col">
        {/* Top Minimalist Apple Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10 bg-white/[0.02]">
          <div className="flex items-center gap-3 min-w-0">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-[11px] font-semibold tracking-wide">
              <Sparkles className="w-3.5 h-3.5" />
              Canlı Önizleme · 0 sn Render
            </span>
            <h2 className="text-sm font-semibold text-white truncate">
              {projectTitle || projectSlug || 'Belgesel Önizleme'}
            </h2>
            {activeScene && (
              <span className="hidden md:inline-flex items-center px-2.5 py-0.5 rounded-full bg-white/5 border border-white/10 text-[11px] text-slate-300 truncate max-w-[340px]">
                Sahne #{activeScene.orderNumber}/{scenes.length} · {activeScene.cleanTitle || activeScene.mediaType}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
            title="Kapat (Esc)"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 16:9 Cinema Stage */}
        <div className="relative w-full aspect-video max-h-[68vh] bg-black overflow-hidden select-none mx-auto">
          {/* Primary Scene Layer */}
          <div
            className="absolute inset-0"
            style={{
              filter: activeMoodGrade.mediaFilterCss,
              opacity: dissolveAlpha > 0 && nextVisual.url ? 1 - dissolveAlpha : 1,
            }}
          >
            {activeVisual.kind === 'video' && activeVisual.url ? (
              <video
                key={activeVisual.url}
                ref={videoRef}
                src={activeVisual.url}
                muted
                playsInline
                preload="auto"
                className="w-full h-full object-cover"
              />
            ) : activeVisual.url ? (
              <img
                src={activeVisual.url}
                alt={activeScene?.cleanTitle || 'Sahne'}
                className="w-full h-full object-cover will-change-transform"
                style={{
                  transform: activeVisual.isMotionGraphic ? 'none' : kenBurnsTransform,
                }}
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center bg-slate-950 text-slate-500 text-sm">
                Bu sahne için görsel/video bulunamadı (#{activeScene?.orderNumber})
              </div>
            )}
          </div>

          {/* Cross-Fade Dissolve Incoming Next Scene Layer */}
          {dissolveAlpha > 0.01 && nextVisual.url && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                opacity: dissolveAlpha,
                filter: resolveEffectiveSceneMoodGrade(visualMoodPreset, activeSnapshot?.nextScene).mediaFilterCss,
              }}
            >
              {nextVisual.kind === 'video' ? (
                <video
                  src={nextVisual.url}
                  muted
                  playsInline
                  preload="metadata"
                  className="w-full h-full object-cover"
                />
              ) : (
                <img
                  src={nextVisual.url}
                  alt={activeSnapshot?.nextScene?.cleanTitle || 'Sonraki sahne'}
                  className="w-full h-full object-cover"
                />
              )}
            </div>
          )}

          {/* Visual Mood Tint / Vignette / Glow Overlays (1:1 Step2 parity; exempt on motion_graphic) */}
          {!activeMoodGrade.exempt && activeMoodGrade.tintOverlayCss && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: activeMoodGrade.tintOverlayCss,
                mixBlendMode: activeMoodGrade.tintBlendMode || 'soft-light',
              }}
            />
          )}
          {!activeMoodGrade.exempt && activeMoodGrade.vignetteOverlayCss && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{ background: activeMoodGrade.vignetteOverlayCss }}
            />
          )}
          {!activeMoodGrade.exempt && activeMoodGrade.glowOverlayCss && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{ background: activeMoodGrade.glowOverlayCss }}
            />
          )}

          {/* v5.0.9: 1:1 Cinema Volumetric VFX Live Overlay (honors per-scene atmosphereFxOverride) */}
          {activeVfxProfile && (
            <CinemaVfxPreviewOverlay
              profile={activeVfxProfile}
              elapsedSec={activeSnapshot?.localTimeSec ?? 0}
              sceneOrder={activeScene?.orderNumber ?? 1}
              mode={atmosphereFxMode}
            />
          )}

          {/* Unrendered Motion Graphic Notice Badge */}
          {activeVisual.kind === 'missing_motion' && (
            <div className="absolute top-4 left-4 px-3 py-1.5 rounded-full bg-amber-500/20 border border-amber-400/40 backdrop-blur-md text-amber-200 text-xs font-medium">
              Animasyon henüz render edilmedi — arka plan gösteriliyor
            </div>
          )}

          {/* Chapter Title Overlay */}
          {activeChapter && (
            <div className="absolute top-6 inset-x-0 flex justify-center px-6 pointer-events-none">
              <div className="px-5 py-2 rounded-2xl bg-black/65 border border-amber-400/35 backdrop-blur-md text-center shadow-xl">
                <p className="text-[11px] uppercase tracking-[0.22em] text-amber-300/90 font-semibold">
                  Bölüm
                </p>
                <p className="text-base sm:text-lg font-semibold text-white tracking-tight">
                  {activeChapter.title}
                </p>
              </div>
            </div>
          )}

          {/* Live Subtitle Overlay (with subtitleSyncOffsetSec applied) */}
          {activeSubtitle && (
            <div className="absolute bottom-5 inset-x-6 flex justify-center pointer-events-none">
              <div className="max-w-3xl px-4 py-2 rounded-xl bg-black/75 backdrop-blur-sm border border-white/10 text-center shadow-lg">
                <p className="text-sm sm:text-base md:text-lg font-medium text-white leading-snug whitespace-pre-line drop-shadow">
                  {activeSubtitle.text}
                </p>
              </div>
            </div>
          )}

          {/* Center Play Overlay when Paused */}
          {!isPlaying && (
            <button
              type="button"
              onClick={togglePlay}
              className="absolute inset-0 m-auto w-16 h-16 rounded-full bg-white/90 hover:bg-white text-slate-950 flex items-center justify-center shadow-2xl transition-transform hover:scale-105"
              title="Oynat (Space)"
            >
              <Play className="w-7 h-7 fill-current ml-0.5" />
            </button>
          )}
        </div>

        {/* Minimalist Director Transport & Live SFX Bar */}
        <div className="px-5 py-4 bg-[#12151D] border-t border-white/10 space-y-3">
          {/* Interactive Scrubber with Chapter Ticks */}
          <div className="space-y-1.5">
            <div className="relative flex items-center">
              <input
                type="range"
                min={0}
                max={effectiveDuration}
                step={0.05}
                value={Math.min(effectiveDuration, currentTimeSec)}
                onChange={(e) => seekTo(Number(e.target.value))}
                className="w-full h-1.5 accent-white bg-white/15 rounded-full cursor-pointer"
                aria-label="Belgesel zaman çizelgesi"
              />
              {chapters.map((ch) => {
                if (!Number.isFinite(ch.startSec)) return null;
                const leftPct = Math.max(0, Math.min(100, (ch.startSec / effectiveDuration) * 100));
                return (
                  <span
                    key={ch.id}
                    title={`${ch.title} (${formatLiveTimecode(ch.startSec)})`}
                    className="pointer-events-none absolute top-1/2 -translate-y-1/2 w-1.5 h-3 rounded-full bg-amber-400/90"
                    style={{ left: `${leftPct}%` }}
                  />
                );
              })}
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span>{formatLiveTimecode(currentTimeSec)}</span>
              {sfxMuteFeedback ? (
                <span className="text-emerald-300 font-sans font-medium">{sfxMuteFeedback}</span>
              ) : (
                <span className="font-sans text-slate-400 truncate max-w-[60%] text-center">
                  {activeScene
                    ? `#${activeScene.orderNumber} · ${activeScene.cleanTitle || activeScene.filename || 'Sahne'}`
                    : ''}
                </span>
              )}
              <span>{formatLiveTimecode(effectiveDuration)}</span>
            </div>
          </div>

          {/* Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {/* Left: Play / Prev / Next / Scene Jump / Speed */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={togglePlay}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white text-slate-950 hover:bg-slate-100 text-xs font-semibold transition-colors"
                title="Oynat / Duraklat (Space)"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                {isPlaying ? 'Duraklat' : 'Oynat'}
              </button>

              <div className="inline-flex items-center rounded-full bg-white/5 border border-white/10 p-0.5">
                <button
                  type="button"
                  onClick={() => jumpToSceneOffset(-1)}
                  disabled={activeSceneIndex <= 0}
                  className="p-1.5 rounded-full text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-35 transition-colors"
                  title="Önceki Sahne"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <select
                  value={activeSceneIndex}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    if (scenes[idx]) seekTo(scenes[idx].startSec);
                  }}
                  className="bg-transparent text-xs text-slate-200 px-1.5 py-1 focus:outline-none max-w-[170px]"
                  aria-label="Sahne seç"
                >
                  {scenes.map((sc, idx) => (
                    <option key={sc.id} value={idx} className="bg-slate-900 text-white">
                      #{sc.orderNumber} ({formatLiveTimecode(sc.startSec)}) {(sc.cleanTitle || '').slice(0, 26)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => jumpToSceneOffset(1)}
                  disabled={activeSceneIndex >= scenes.length - 1}
                  className="p-1.5 rounded-full text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-35 transition-colors"
                  title="Sonraki Sahne"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="inline-flex items-center rounded-full bg-white/5 border border-white/10 p-0.5">
                {PLAYBACK_RATES.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => setPlaybackRate(rate)}
                    className={`px-2 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                      playbackRate === rate
                        ? 'bg-white/20 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {rate}×
                  </button>
                ))}
              </div>
            </div>

            {/* Right: Live Audio Mixer Pills + Instant Mute Scene SFX + Jump to Edit */}
            <div className="flex items-center gap-2 flex-wrap">
              {activeBgmTrackUrl && (
                <button
                  type="button"
                  onClick={() => setBgmMuted((m) => !m)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11px] font-medium transition-colors ${
                    bgmMuted
                      ? 'bg-white/5 border-white/10 text-slate-400'
                      : 'bg-indigo-500/15 border-indigo-400/30 text-indigo-200'
                  }`}
                  title="Fon müziğini aç/kapat"
                >
                  <Music className="w-3.5 h-3.5" />
                  {bgmMuted ? 'BGM Kapalı' : 'BGM Açık'}
                </button>
              )}

              <button
                type="button"
                onClick={() => setSfxMutedGlobal((m) => !m)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11px] font-medium transition-colors ${
                  sfxMutedGlobal
                    ? 'bg-white/5 border-white/10 text-slate-400'
                    : 'bg-white/5 border-white/15 text-slate-200 hover:bg-white/10'
                }`}
                title="Tüm sahne SFX önizlemesini aç/kapat"
              >
                {sfxMutedGlobal ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                {activeSfxPlan.active && !sfxMutedGlobal
                  ? `${activeSfxPlan.label} (${activeSfxPlan.volumeDb} dB)`
                  : activeSfxPlan.source === 'muted'
                    ? 'Sahne SFX Susturuldu'
                    : 'SFX Yok'}
              </button>

              {activeScene && activeSfxPlan.active && onMuteSceneSfx && (
                <button
                  type="button"
                  onClick={handleMuteActiveSceneSfx}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-rose-200 text-[11px] font-semibold transition-colors"
                  title="Bu sahnenin otomatik SFX efektini kalıcı olarak sustur ve kilitle"
                >
                  <VolumeX className="w-3.5 h-3.5" />
                  Bu Sahnenin SFX&apos;ini Sustur
                </button>
              )}

              {activeScene && onJumpToScene && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onJumpToScene(activeSceneIndex, activeScene.id);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/15 border border-white/15 text-white text-[11px] font-semibold transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Sahneye Git
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

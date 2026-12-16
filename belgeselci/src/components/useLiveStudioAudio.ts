/**
 * v5.1.0 Unified Live Studio Player — real BGM + scene SFX playback hook for the inline `02 Stüdyo` player.
 * Narration (`input.mp3`) stays owned by Step2Timeline; this hook slaves BGM and SFX to its playhead.
 * Layer toggles here only affect the live preview — they never touch timeline.json / final render settings.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AutoSfxPlanPreviewItem,
  BrandMusicTrackInfo,
  BrandPackagingConfig,
  RealSfxEvent,
  TimelineScene,
} from '../types/editor';
import { fetchBrandStatus, getSfxPreviewUrl } from '../services/editorApi';
import {
  resolveLiveBgmTrack,
  resolveLiveBgmVolume,
  resolveSceneEffectiveLiveSfx,
  resolveSceneEffectiveLiveSfxList,
  type EffectiveLiveSfxPlan,
  type EffectiveLiveSfxTrack,
  type LiveLayerState,
} from '../utils/livePlayerMath';

export type LiveBgmStatus = 'none' | 'loading' | 'ready' | 'error';

export interface UseLiveStudioAudioParams {
  projectSlug: string | null;
  scenes: TimelineScene[];
  activeIdx: number;
  isPlaying: boolean;
  playheadSec: number;
  playbackRate: number;
  /** 0..1 — already 0 when the player is muted */
  masterVolume: number;
  layers: LiveLayerState;
  matchedRealSfxBySceneIndex: Map<number, RealSfxEvent>;
  autoSfxPreviewMap: Record<string, AutoSfxPlanPreviewItem>;
  userSfxDefaults: Record<string, number> | null;
}

export interface UseLiveStudioAudioResult {
  bgmTrack: BrandMusicTrackInfo | null;
  bgmStatus: LiveBgmStatus;
  sfxPlan: EffectiveLiveSfxPlan;
  sfxTracks: EffectiveLiveSfxTrack[];
  stopAllSfx: (immediate?: boolean) => void;
}

interface ActiveSfxHandle {
  handleKey: string;
  sceneId: string;
  filePath: string;
  source: AudioBufferSourceNode;
  gainNode: GainNode;
}

export function useLiveStudioAudio(params: UseLiveStudioAudioParams): UseLiveStudioAudioResult {
  const {
    projectSlug,
    scenes,
    activeIdx,
    isPlaying,
    playheadSec,
    playbackRate,
    masterVolume,
    layers,
    matchedRealSfxBySceneIndex,
    autoSfxPreviewMap,
    userSfxDefaults,
  } = params;

  const [brandCfg, setBrandCfg] = useState<BrandPackagingConfig | null>(null);
  const [tracks, setTracks] = useState<BrandMusicTrackInfo[]>([]);
  const [bgmStatus, setBgmStatus] = useState<LiveBgmStatus>('none');

  const bgmRef = useRef<HTMLAudioElement | null>(null);
  const lastPlayheadRef = useRef(0);
  const playheadRef = useRef(playheadSec);
  playheadRef.current = playheadSec;

  const audioCtxRef = useRef<AudioContext | null>(null);
  const bufferCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const activeSfxMapRef = useRef<Map<string, ActiveSfxHandle>>(new Map());
  const sfxTokenRef = useRef(0);

  // ---- Project BGM resolution (project-isolated brand_config.json + projects/<slug>/media/music) ----
  useEffect(() => {
    setBrandCfg(null);
    setTracks([]);
    if (!projectSlug) return;
    let cancelled = false;
    fetchBrandStatus(projectSlug)
      .then((res) => {
        if (cancelled) return;
        setBrandCfg(res?.defaults || null);
        setTracks(Array.isArray(res?.musicTracks) ? res.musicTracks : []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectSlug]);

  const bgmTrack = useMemo(() => resolveLiveBgmTrack(brandCfg, tracks), [brandCfg, tracks]);
  const bgmUrl = bgmTrack?.url
    ? bgmTrack.url
    : bgmTrack && projectSlug
      ? `/api/brand/music/${encodeURIComponent(bgmTrack.filename)}?projectSlug=${encodeURIComponent(projectSlug)}`
      : null;
  const bgmBaseVolume = useMemo(() => resolveLiveBgmVolume(brandCfg), [brandCfg]);

  // ---- BGM element lifecycle ----
  useEffect(() => {
    if (!bgmUrl) {
      setBgmStatus('none');
      return;
    }
    setBgmStatus('loading');
    const el = new Audio();
    el.preload = 'auto';
    el.loop = true;
    el.src = bgmUrl;
    const onReady = () => setBgmStatus('ready');
    const onError = () => setBgmStatus('error');
    el.addEventListener('canplay', onReady);
    el.addEventListener('error', onError);
    bgmRef.current = el;
    return () => {
      el.removeEventListener('canplay', onReady);
      el.removeEventListener('error', onError);
      el.pause();
      el.removeAttribute('src');
      el.load();
      if (bgmRef.current === el) bgmRef.current = null;
    };
  }, [bgmUrl]);

  const syncBgmPosition = useCallback((el: HTMLAudioElement) => {
    const apply = () => {
      const dur = el.duration;
      if (Number.isFinite(dur) && dur > 1) {
        try {
          el.currentTime = playheadRef.current % dur;
        } catch {
          // metadata race
        }
      }
    };
    if (el.readyState >= 1) apply();
    else el.addEventListener('loadedmetadata', apply, { once: true });
  }, []);

  // Play / pause / volume / rate / layer toggle
  useEffect(() => {
    const el = bgmRef.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, bgmBaseVolume * masterVolume));
    el.playbackRate = playbackRate;
    const shouldPlay = isPlaying && layers.music && masterVolume > 0.001;
    if (shouldPlay) {
      if (el.paused) {
        syncBgmPosition(el);
        el.play().catch(() => setBgmStatus((s) => (s === 'ready' ? s : 'error')));
      }
    } else if (!el.paused) {
      el.pause();
    }
  }, [isPlaying, layers.music, masterVolume, bgmBaseVolume, playbackRate, bgmUrl, bgmStatus, syncBgmPosition]);

  // Re-sync BGM after seeks (playhead jumps)
  useEffect(() => {
    const prev = lastPlayheadRef.current;
    lastPlayheadRef.current = playheadSec;
    const el = bgmRef.current;
    if (!el || el.paused) return;
    if (Math.abs(playheadSec - prev) > 1.2) syncBgmPosition(el);
  }, [playheadSec, syncBgmPosition]);

  // ---- Scene SFX (Web Audio, multi-layer WYSIWYG with SceneSfxPopover) ----
  const activeScene = activeIdx >= 0 ? scenes[activeIdx] || null : null;

  const sfxPlan = useMemo(() => {
    if (!activeScene) return resolveSceneEffectiveLiveSfx(null, 0, matchedRealSfxBySceneIndex, userSfxDefaults);
    const autoMatch = autoSfxPreviewMap[activeScene.id] || autoSfxPreviewMap[`order:${activeScene.orderNumber}`] || null;
    return resolveSceneEffectiveLiveSfx(activeScene, activeIdx, matchedRealSfxBySceneIndex, userSfxDefaults, autoMatch);
  }, [activeScene, activeIdx, matchedRealSfxBySceneIndex, userSfxDefaults, autoSfxPreviewMap]);

  const sfxTracks = useMemo(() => {
    if (!activeScene) return [] as EffectiveLiveSfxTrack[];
    const autoMatch = autoSfxPreviewMap[activeScene.id] || autoSfxPreviewMap[`order:${activeScene.orderNumber}`] || null;
    return resolveSceneEffectiveLiveSfxList({
      scene: activeScene,
      sceneIndex: activeIdx,
      matchedRealSfxByIndex: matchedRealSfxBySceneIndex,
      userDefaults: userSfxDefaults,
      autoSfxMatch: autoMatch,
    });
  }, [activeScene, activeIdx, matchedRealSfxBySceneIndex, userSfxDefaults, autoSfxPreviewMap]);

  const stopHandle = useCallback((handle: ActiveSfxHandle, immediate = false) => {
    const teardown = () => {
      try {
        handle.source.stop();
      } catch {
        // already stopped
      }
      try {
        handle.source.disconnect();
        handle.gainNode.disconnect();
      } catch {
        // ignore
      }
    };
    const ctx = audioCtxRef.current;
    if (!immediate && ctx && ctx.state === 'running') {
      const now = ctx.currentTime;
      try {
        handle.gainNode.gain.cancelScheduledValues(now);
        handle.gainNode.gain.setValueAtTime(handle.gainNode.gain.value, now);
        handle.gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.18);
      } catch {
        // ignore
      }
      window.setTimeout(teardown, 220);
    } else {
      teardown();
    }
  }, []);

  const stopAllSfx = useCallback(
    (immediate = false) => {
      sfxTokenRef.current += 1;
      const entries = Array.from(activeSfxMapRef.current.values());
      activeSfxMapRef.current.clear();
      for (const cur of entries) {
        stopHandle(cur, immediate);
      }
    },
    [stopHandle]
  );

  const ensureCtx = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const Ctor =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtxRef.current) audioCtxRef.current = new Ctor();
    if (audioCtxRef.current.state === 'suspended') audioCtxRef.current.resume().catch(() => undefined);
    return audioCtxRef.current;
  }, []);

  const sfxTracksSignature = useMemo(
    () =>
      sfxTracks
        .map(
          (t) =>
            `${t.key}|${t.filePath}|${t.linearGain.toFixed(5)}|${t.fadeInSec.toFixed(2)}|${t.fadeOutSec.toFixed(2)}`
        )
        .join(';;'),
    [sfxTracks]
  );

  const sfxActive = Boolean(isPlaying && layers.sfx && activeScene && sfxTracks.length > 0 && masterVolume > 0.001);

  useEffect(() => {
    if (!sfxActive || !activeScene || sfxTracks.length === 0) {
      // Paused / layer off / muted scene / no SFX -> silence all layers immediately (0 leak)
      stopAllSfx(!isPlaying || !layers.sfx);
      return;
    }

    const sceneId = activeScene.id;
    const ctx = ensureCtx();
    if (!ctx) return;

    const desiredKeys = new Set(sfxTracks.map((track) => `${sceneId}::${track.key}`));

    // Stop any handles that belong to another scene or were removed from extraSfx
    for (const [hKey, handle] of Array.from(activeSfxMapRef.current.entries())) {
      if (!desiredKeys.has(hKey)) {
        activeSfxMapRef.current.delete(hKey);
        stopHandle(handle, false);
      }
    }

    const remaining = Math.max(0.4, activeScene.endSec - playheadRef.current);
    const generationToken = ++sfxTokenRef.current;

    for (const track of sfxTracks) {
      const handleKey = `${sceneId}::${track.key}`;
      const targetGain = Math.max(0.0001, track.linearGain * masterVolume);
      const existing = activeSfxMapRef.current.get(handleKey);
      if (existing && existing.sceneId === sceneId && existing.filePath === track.filePath) {
        try {
          existing.gainNode.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.05);
        } catch {
          // ignore
        }
        continue;
      }

      const fadeIn = Math.min(1.5, Math.max(0.05, track.fadeInSec));
      const fadeOut = Math.min(remaining * 0.4, Math.max(0.1, track.fadeOutSec));
      const filePath = track.filePath;

      const startTrack = (buf: AudioBuffer) => {
        if (generationToken !== sfxTokenRef.current) return;
        // Avoid double-starting if already active
        if (activeSfxMapRef.current.has(handleKey)) return;
        try {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const gain = ctx.createGain();
          const now = ctx.currentTime;
          gain.gain.setValueAtTime(0.0001, now);
          gain.gain.linearRampToValueAtTime(targetGain, now + fadeIn);
          const playDur = Math.min(buf.duration, remaining);
          if (playDur > fadeIn + fadeOut) {
            gain.gain.setValueAtTime(targetGain, now + playDur - fadeOut);
            gain.gain.linearRampToValueAtTime(0.0001, now + playDur);
          }
          src.connect(gain);
          gain.connect(ctx.destination);
          src.start(now, 0, Math.max(0.1, playDur + 0.05));
          const handle: ActiveSfxHandle = {
            handleKey,
            sceneId,
            filePath,
            source: src,
            gainNode: gain,
          };
          activeSfxMapRef.current.set(handleKey, handle);
          src.onended = () => {
            if (activeSfxMapRef.current.get(handleKey)?.source === src) {
              activeSfxMapRef.current.delete(handleKey);
            }
          };
        } catch {
          // decode/start race — never interrupt playback
        }
      };

      const cached = bufferCacheRef.current.get(filePath);
      if (cached) {
        startTrack(cached);
        continue;
      }
      fetch(getSfxPreviewUrl(filePath))
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((arr) => (arr ? ctx.decodeAudioData(arr.slice(0)) : null))
        .then((decoded) => {
          if (!decoded) return;
          bufferCacheRef.current.set(filePath, decoded);
          startTrack(decoded);
        })
        .catch(() => undefined);
    }
  }, [
    sfxActive,
    activeScene?.id,
    sfxTracksSignature,
    masterVolume,
    isPlaying,
    layers.sfx,
    ensureCtx,
    stopHandle,
    stopAllSfx,
    sfxTracks,
  ]);

  // Unmount: kill every sound
  useEffect(() => {
    return () => {
      sfxTokenRef.current += 1;
      const entries = Array.from(activeSfxMapRef.current.values());
      activeSfxMapRef.current.clear();
      for (const cur of entries) {
        try {
          cur.source.stop();
          cur.source.disconnect();
          cur.gainNode.disconnect();
        } catch {
          // ignore
        }
      }
      bgmRef.current?.pause();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => undefined);
        audioCtxRef.current = null;
      }
    };
  }, []);

  return { bgmTrack, bgmStatus, sfxPlan, sfxTracks, stopAllSfx };
}

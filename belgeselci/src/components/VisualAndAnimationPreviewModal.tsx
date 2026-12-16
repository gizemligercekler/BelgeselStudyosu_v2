import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Film,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import {
  AtmosphereFxMode,
  AtmosphereFxOverride,
  AtmosphereFxProfile,
  CinemaActorConfig,
  MAX_SCENE_VISUAL_FX,
  TimelineScene,
} from '../types/editor';
import { fetchCustomMotionHtml } from '../services/editorApi';
import { buildProjectMediaUrl } from '../utils/sceneMediaMeta';
import { resolveSceneMediaType } from '../utils/timelineMath';
import {
  forceMuteVideoElement,
  handleForceMuteVideoEvent,
} from '../utils/videoMute';
import {
  buildActiveFlatVfxList,
  normalizeAtmosphereFxLayers,
  serializeFlatVfxListToScenePatch,
  type SceneVfxPatch,
} from '../utils/vfxFlatList';
import {
  CinemaVfxPreviewOverlay,
  CinemaVfxPreviewProfile,
} from './CinemaVfxPreviewOverlay';
import {
  ATMOSPHERE_VFX_LABEL_MAP,
  ATMOSPHERE_VFX_PROFILE_OPTIONS,
  mapVfxProfileToMotionAtmosphere,
  MotionAtmosphereChoice,
  normalizeMotionAtmosphereChoice,
} from './SceneVisualFxPopover';

export type VisualAndAnimationPreviewMode = 'vfx' | 'animation';

export interface VisualAndAnimationPreviewModalProps {
  isOpen: boolean;
  mode: VisualAndAnimationPreviewMode;
  scene: TimelineScene | null;
  projectSlug: string | null;
  mediaUrl?: string | null;
  mediaIsVideo?: boolean;
  initialVfxProfile?: CinemaVfxPreviewProfile | 'none';
  initialVfxProfiles?: CinemaVfxPreviewProfile[];
  atmosphereFxMode: AtmosphereFxMode;
  sceneSfxSummary?: string | null;
  focusActorLabel?: string | null;
  isRenderingMotion?: boolean;
  onApplyVfxPatch?: (sceneId: string, patch: SceneVfxPatch) => void;
  onApplyVfxOverride?: (sceneId: string, override: AtmosphereFxOverride) => void;
  onApplyMotionAtmosphere?: (sceneId: string, atmosphere: MotionAtmosphereChoice) => void;
  onReRenderMotion?: (scene: TimelineScene) => void | Promise<void>;
  onClose: () => void;
}

function qrand(idx: number, salt: number): number {
  const v = (idx + 1) * 0.6180339887498949 + salt * 0.7548776662466927;
  return v - Math.floor(v);
}

/**
 * Lightweight 100% deterministic canvas preview of `living_photo` CinemaActors
 * so directors immediately see actor movement, placement, and atmosphere over the
 * scene's own backdrop image without waiting for headless Playwright render.
 */
function drawLiveActorsPreviewFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  actors: CinemaActorConfig[],
  t: number
): void {
  ctx.clearRect(0, 0, w, h);
  if (!Array.isArray(actors) || actors.length === 0) return;

  for (let ai = 0; ai < actors.length; ai++) {
    const actor = actors[ai];
    if (!actor || !actor.type) continue;
    const speed = Number(actor.speed ?? 1.0) || 1.0;
    const scale = Number(actor.scale ?? 1.0) || 1.0;
    const dir = actor.direction === -1 || actor.direction === 'left' ? -1 : 1;
    const baseY = Math.max(0.05, Math.min(0.95, Number(actor.y ?? 0.5))) * h;
    const baseX = Math.max(0.05, Math.min(0.95, Number(actor.x ?? 0.5))) * w;
    const opacity = Math.max(0.15, Math.min(1, Number(actor.opacity ?? 0.85)));

    ctx.save();
    ctx.globalAlpha = opacity;

    if (actor.type === 'bird_flock') {
      const count = Math.max(2, Math.min(18, Number(actor.count ?? 6)));
      for (let i = 0; i < count; i++) {
        const lane = qrand(i + ai * 19, 1.7);
        const speedMul = 0.75 + lane * 0.5;
        const progress = (((qrand(i, 3.1) + (t * 0.085 * speed * speedMul * dir)) % 1) + 1) % 1;
        const bx = progress * (w + 90) - 45;
        const by = baseY + (qrand(i, 5.3) - 0.5) * h * 0.18 + Math.sin(t * 1.4 + i * 1.3) * 8;
        const flap = actor.soaring
          ? Math.sin(t * 2.2 + i * 1.7) * 0.25
          : Math.sin(t * 7.5 + i * 1.9) * 0.85;
        const sz = (7 + lane * 6) * scale;
        ctx.strokeStyle = actor.color || '#15120F';
        ctx.lineWidth = Math.max(1.4, 2.0 * scale);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(bx - sz, by + flap * sz * 0.45);
        ctx.quadraticCurveTo(bx - sz * 0.4, by - sz * 0.45, bx, by);
        ctx.quadraticCurveTo(bx + sz * 0.4, by - sz * 0.45, bx + sz, by + flap * sz * 0.45);
        ctx.stroke();
      }
    } else if (actor.type === 'torch_fire') {
      const intensity = Math.max(0.3, Math.min(2.0, Number(actor.intensity ?? 1.0)));
      const flicker = 0.82 + 0.18 * Math.sin(t * 11.3 + ai) * Math.cos(t * 6.7);
      const glowR = 54 * scale * intensity * flicker;
      const g = ctx.createRadialGradient(baseX, baseY, 2, baseX, baseY, glowR);
      g.addColorStop(0, 'rgba(255, 240, 170, 0.85)');
      g.addColorStop(0.35, 'rgba(255, 138, 42, 0.55)');
      g.addColorStop(1, 'rgba(220, 60, 15, 0)');
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(baseX, baseY, glowR, 0, Math.PI * 2);
      ctx.fill();

      const emberN = Math.max(10, Math.min(36, Math.round(Number(actor.emberCount ?? 28) * 0.6)));
      for (let i = 0; i < emberN; i++) {
        const p = (qrand(i, 7.1) + t * 0.35 * speed) % 1;
        const ex = baseX + Math.sin(t * 3 + i * 2.1) * 26 * scale + (Number(actor.wind ?? -0.25) * 45 * p);
        const ey = baseY - p * h * 0.38;
        const a = Math.sin(Math.PI * p) * 0.85;
        ctx.fillStyle = `rgba(255, 196, 92, ${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(ex, ey, 1.5 + qrand(i, 9.3) * 2.0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (actor.type === 'walking_caravan' || actor.type === 'running_animals') {
      const count = Math.max(2, Math.min(12, Number(actor.count ?? 5)));
      const stepFreq = actor.type === 'running_animals' ? 9.0 : 4.2;
      for (let i = 0; i < count; i++) {
        const prog = (((qrand(i, 11.7) * 0.45 + 0.15 + t * 0.055 * speed * dir) % 1) + 1) % 1;
        const px = prog * (w + 60) - 30;
        const bob = Math.abs(Math.sin(t * stepFreq + i * 1.4)) * (actor.type === 'running_animals' ? 5 : 2.5);
        const py = baseY - bob;
        const figH = (actor.type === 'running_animals' ? 14 : 20) * scale;
        const figW = (actor.type === 'running_animals' ? 20 : 8) * scale;
        ctx.fillStyle = actor.color || '#14100D';
        ctx.beginPath();
        ctx.ellipse(px, py - figH * 0.45, figW * 0.55, figH * 0.52, 0, 0, Math.PI * 2);
        ctx.fill();
        // Ground dust shadow
        ctx.fillStyle = 'rgba(218, 196, 158, 0.22)';
        ctx.beginPath();
        ctx.ellipse(px - dir * 8, baseY + 3, figW * 0.9, 3.2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (actor.type === 'sailing_ship') {
      const prog = (((0.25 + t * 0.045 * speed * dir) % 1) + 1) % 1;
      const sx = prog * (w + 100) - 50;
      const rock = Math.sin(t * 2.4) * 0.06;
      const sy = baseY + Math.sin(t * 2.0) * 3.5;
      ctx.translate(sx, sy);
      ctx.rotate(rock);
      ctx.scale(scale * dir, scale);
      ctx.fillStyle = actor.color || '#181C26';
      ctx.beginPath();
      ctx.moveTo(-28, 0);
      ctx.lineTo(28, 0);
      ctx.lineTo(18, 10);
      ctx.lineTo(-20, 10);
      ctx.closePath();
      ctx.fill();
      // Sail
      ctx.fillStyle = 'rgba(236, 224, 200, 0.82)';
      ctx.beginPath();
      ctx.moveTo(-2, -32);
      ctx.quadraticCurveTo(18, -16, -2, -2);
      ctx.closePath();
      ctx.fill();
    } else if (actor.type === 'aircraft_route') {
      const prog = (((0.12 + t * 0.09 * speed * dir) % 1) + 1) % 1;
      const ax = prog * w;
      const ay = baseY + Math.sin(prog * Math.PI) * -28;
      ctx.strokeStyle = 'rgba(248, 224, 152, 0.55)';
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(dir > 0 ? 0 : w, baseY);
      ctx.quadraticCurveTo(w * 0.5, baseY - 40, ax, ay);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#F8FAFC';
      ctx.beginPath();
      ctx.arc(ax, ay, 4 * scale, 0, Math.PI * 2);
      ctx.fill();
    } else if (actor.type === 'monument_rise') {
      const riseP = Math.min(1, t / Math.max(1.2, Number(actor.duration ?? 3.6)));
      const eased = 1 - Math.pow(1 - riseP, 3);
      const pillarH = 95 * scale * eased;
      ctx.fillStyle = actor.color || '#1C1612';
      for (let p = -1; p <= 1; p++) {
        const px = baseX + p * 44 * scale;
        const hMul = p === 0 ? 1.15 : 0.85;
        ctx.fillRect(px - 10 * scale, baseY - pillarH * hMul, 20 * scale, pillarH * hMul);
      }
    } else if (actor.type === 'atmosphere') {
      const mode = String(actor.mode || 'god_rays');
      if (mode === 'water_shimmer') {
        ctx.globalCompositeOperation = 'screen';
        for (let i = 0; i < 24; i++) {
          const sx = qrand(i, 41.3) * w;
          const sy = h * (0.64 + qrand(i, 43.1) * 0.32);
          const pulse = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(t * 2.8 + i * 1.9), 2);
          ctx.fillStyle = `rgba(220, 238, 255, ${(0.24 * pulse).toFixed(3)})`;
          ctx.fillRect(sx - 18, sy, 36, 1.8);
        }
      } else if (mode === 'starfall') {
        ctx.globalCompositeOperation = 'screen';
        for (let i = 0; i < 42; i++) {
          const sx = qrand(i, 51.1) * w;
          const sy = qrand(i, 53.7) * h * 0.65;
          const tw = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(t * 2.4 + i));
          ctx.fillStyle = `rgba(244, 246, 255, ${(0.65 * tw).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(sx, sy, 1.1 + qrand(i, 57.3) * 1.4, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (mode === 'clouds') {
        ctx.globalCompositeOperation = 'screen';
        for (let i = 0; i < 7; i++) {
          const cx = (((qrand(i, 61.1) + t * 0.028 * speed) % 1) * (w + 220)) - 110;
          const cy = h * (0.1 + qrand(i, 63.7) * 0.22);
          const rx = 110 + qrand(i, 67.3) * 90;
          const g = ctx.createRadialGradient(cx, cy, 8, cx, cy, rx);
          g.addColorStop(0, 'rgba(226, 234, 248, 0.22)');
          g.addColorStop(1, 'rgba(200, 214, 236, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(cx, cy, rx, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.restore();
  }
}

export const VisualAndAnimationPreviewModal: React.FC<VisualAndAnimationPreviewModalProps> = ({
  isOpen,
  mode,
  scene,
  projectSlug,
  mediaUrl = null,
  mediaIsVideo = false,
  initialVfxProfile,
  initialVfxProfiles,
  atmosphereFxMode,
  sceneSfxSummary = null,
  focusActorLabel = null,
  isRenderingMotion = false,
  onApplyVfxPatch,
  onApplyVfxOverride,
  onApplyMotionAtmosphere,
  onReRenderMotion,
  onClose,
}) => {
  const isMotionScene = scene ? resolveSceneMediaType(scene) === 'motion_graphic' : false;
  const renderedMotionRelPath = String(scene?.motionSpec?.renderedPath || '').trim();
  const renderedMotionUrl = useMemo(() => {
    if (!projectSlug || !renderedMotionRelPath) return null;
    return buildProjectMediaUrl(projectSlug, renderedMotionRelPath);
  }, [projectSlug, renderedMotionRelPath]);

  const isCustomHtmlScene = Boolean(
    scene?.motionSpec?.template === 'custom_html' ||
      scene?.motionSpec?.customHtmlPath ||
      scene?.motionSpec?.inlineHtml
  );

  const sceneBackdropUrl = useMemo(() => {
    if (mediaUrl && !mediaIsVideo) return mediaUrl;
    if (!scene || !projectSlug) return mediaUrl || null;
    const msData = (scene.motionSpec?.data || {}) as Record<string, unknown>;
    const rawImg =
      (typeof msData.imagePath === 'string' && msData.imagePath.trim()) ||
      (typeof msData.backgroundImage === 'string' && msData.backgroundImage.trim()) ||
      (typeof msData.backdrop === 'string' && msData.backdrop.trim()) ||
      scene.imagePath ||
      (scene.filename && !/\.(mp4|mov|webm|mkv)$/i.test(scene.filename) ? scene.filename : '');
    if (rawImg) return buildProjectMediaUrl(projectSlug, rawImg);
    return scene.previewUrl || mediaUrl || null;
  }, [scene, projectSlug, mediaUrl, mediaIsVideo]);

  const livingPhotoActors = useMemo<CinemaActorConfig[]>(() => {
    const raw = (scene?.motionSpec?.data as Record<string, unknown> | undefined)?.actors;
    return Array.isArray(raw) ? (raw as CinemaActorConfig[]) : [];
  }, [scene]);

  // Determine initial VFX profiles (v5.1.4 multi-VFX up to 3 simultaneous layers)
  const [selectedVfxList, setSelectedVfxList] = useState<AtmosphereFxProfile[]>(['lightning']);
  const [previewIntensity, setPreviewIntensity] = useState<'subtle' | 'vivid'>(
    atmosphereFxMode === 'vivid' ? 'vivid' : 'subtle'
  );
  const [animTab, setAnimTab] = useState<'rendered' | 'live'>('rendered');
  const [isPlaying, setIsPlaying] = useState(true);
  const [loopVideo, setLoopVideo] = useState(true);
  const [elapsedSec, setElapsedSec] = useState(0);

  // Custom HTML iframe srcDoc state
  const [customHtmlDoc, setCustomHtmlDoc] = useState<string | null>(null);
  const [loadingCustomHtml, setLoadingCustomHtml] = useState(false);

  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const actorsCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Sync state when modal opens
  useEffect(() => {
    if (!isOpen || !scene) return;
    setIsPlaying(true);
    setElapsedSec(0);
    lastTsRef.current = null;
    setPreviewIntensity(atmosphereFxMode === 'vivid' ? 'vivid' : 'subtle');

    if (mode === 'vfx') {
      if (isMotionScene) {
        if (initialVfxProfile === 'none') {
          setSelectedVfxList([]);
        } else if (initialVfxProfile) {
          setSelectedVfxList([initialVfxProfile]);
        } else {
          const mAtmo = normalizeMotionAtmosphereChoice(
            (scene.motionSpec?.data as Record<string, unknown> | undefined)?.atmosphere
          );
          if (mAtmo === 'none') setSelectedVfxList([]);
          else if (mAtmo === 'lightning') setSelectedVfxList(['lightning']);
          else if (mAtmo === 'storm') setSelectedVfxList(['rain']);
          else if (mAtmo === 'ember') setSelectedVfxList(['embers']);
          else if (mAtmo === 'archival') setSelectedVfxList(['smoke']);
          else if (mAtmo === 'cosmos') setSelectedVfxList(['mist_wind']);
          else setSelectedVfxList(['god_rays']);
        }
      } else if (Array.isArray(initialVfxProfiles)) {
        setSelectedVfxList(normalizeAtmosphereFxLayers(initialVfxProfiles));
      } else if (initialVfxProfile === 'none') {
        setSelectedVfxList([]);
      } else if (initialVfxProfile) {
        setSelectedVfxList([initialVfxProfile]);
      } else {
        const activeFromScene = buildActiveFlatVfxList(scene).map((x) => x.profile);
        setSelectedVfxList(activeFromScene.length > 0 ? activeFromScene : ['lightning']);
      }
    } else {
      // Animation mode: if focusActorLabel was requested, jump straight to live actor canvas;
      // otherwise prefer rendered MP4 if available, else live preview.
      setAnimTab(renderedMotionUrl && !focusActorLabel ? 'rendered' : 'live');
    }
  }, [isOpen, mode, scene, initialVfxProfile, initialVfxProfiles, atmosphereFxMode, isMotionScene, renderedMotionUrl, focusActorLabel]);

  // Fetch custom_html document safely when previewing live HTML tab
  useEffect(() => {
    if (!isOpen || !scene || mode !== 'animation' || animTab !== 'live' || !isCustomHtmlScene) {
      return;
    }
    let cancelled = false;
    const inlineHtml = String(scene.motionSpec?.inlineHtml || '').trim();
    const prepareDoc = (rawHtml: string): string => {
      if (!rawHtml) return '';
      let out = rawHtml;
      if (sceneBackdropUrl) {
        out = out.replace(/\{\{SCENE_IMAGE\}\}/g, sceneBackdropUrl);
      }
      // Ensure live auto-playback inside preview iframe if template exposes window.setTime
      const tickerSnippet = `
<script>
(function(){
  var dur = ${Math.max(3, Number(scene.durationSec || 6)).toFixed(2)};
  var start = performance.now();
  function step(now){
    var t = ((now - start) / 1000) % dur;
    try { if (typeof window.setTime === 'function') window.setTime(t, dur); } catch(e){}
    requestAnimationFrame(step);
  }
  window.addEventListener('load', function(){ requestAnimationFrame(step); });
})();
</script>`;
      if (/<\/body>/i.test(out)) {
        out = out.replace(/<\/body>/i, `${tickerSnippet}</body>`);
      } else {
        out += tickerSnippet;
      }
      return out;
    };

    if (inlineHtml) {
      setCustomHtmlDoc(prepareDoc(inlineHtml));
      return;
    }
    if (!projectSlug) {
      setCustomHtmlDoc(null);
      return;
    }
    setLoadingCustomHtml(true);
    fetchCustomMotionHtml(projectSlug, scene.id, scene.motionSpec?.customHtmlPath)
      .then((res) => {
        if (cancelled) return;
        if (res?.found && res.html) {
          setCustomHtmlDoc(prepareDoc(res.html));
        } else {
          setCustomHtmlDoc(null);
        }
      })
      .catch(() => {
        if (!cancelled) setCustomHtmlDoc(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingCustomHtml(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, scene, mode, animTab, isCustomHtmlScene, projectSlug, sceneBackdropUrl]);

  // Real-time requestAnimationFrame clock for VFX & Live Actor Canvas preview
  useEffect(() => {
    const needsRaf =
      isOpen &&
      isPlaying &&
      (mode === 'vfx' || (mode === 'animation' && animTab === 'live' && !isCustomHtmlScene));

    if (!needsRaf) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTsRef.current = null;
      return;
    }

    const tick = (nowTs: number) => {
      if (lastTsRef.current === null) lastTsRef.current = nowTs;
      const dt = Math.min(0.1, (nowTs - lastTsRef.current) / 1000);
      lastTsRef.current = nowTs;
      setElapsedSec((prev) => prev + dt);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTsRef.current = null;
    };
  }, [isOpen, isPlaying, mode, animTab, isCustomHtmlScene]);

  // Draw live actors on canvas when in animation live preview
  useEffect(() => {
    if (!isOpen || mode !== 'animation' || animTab !== 'live' || isCustomHtmlScene) return;
    const canvas = actorsCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawLiveActorsPreviewFrame(ctx, canvas.width, canvas.height, livingPhotoActors, elapsedSec);
  }, [isOpen, mode, animTab, isCustomHtmlScene, livingPhotoActors, elapsedSec]);

  // Sync rendered MP4 video playback & guaranteed cleanup on close/unmount
  useEffect(() => {
    const vid = videoElRef.current;
    if (!vid) return;
    forceMuteVideoElement(vid);
    if (!isOpen) {
      vid.pause();
      return;
    }
    if (isPlaying && vid.paused) {
      vid.play().catch(() => {});
    } else if (!isPlaying && !vid.paused) {
      vid.pause();
    }
  }, [isOpen, isPlaying, mode, animTab, renderedMotionUrl, mediaUrl]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (videoElRef.current) {
        videoElRef.current.pause();
        videoElRef.current.src = '';
      }
    };
  }, []);

  // Escape key closes cleanly
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.code === 'Space') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && tag !== 'BUTTON') {
          e.preventDefault();
          setIsPlaying((v) => !v);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !scene) return null;

  // Derive live atmosphere overlay for animation live preview
  const liveAnimVfxProfile: CinemaVfxPreviewProfile | null = (() => {
    const msData = (scene.motionSpec?.data || {}) as Record<string, unknown>;
    const rawAtmo = normalizeMotionAtmosphereChoice(msData.atmosphere);
    if (rawAtmo === 'none') return null;
    if (rawAtmo === 'lightning') return 'lightning';
    if (rawAtmo === 'storm') return 'rain';
    if (rawAtmo === 'ember') return 'embers';
    if (rawAtmo === 'golden') return 'god_rays';
    if (rawAtmo === 'archival') return 'smoke';
    if (rawAtmo === 'cosmos') return 'mist_wind';
    // Check living_photo atmosphere actor
    const atmoActor = livingPhotoActors.find((a) => a.type === 'atmosphere');
    if (atmoActor?.mode === 'mist') return 'mist_wind';
    if (atmoActor?.mode === 'god_rays') return 'god_rays';
    if (livingPhotoActors.some((a) => a.type === 'torch_fire')) return 'embers';
    return null;
  })();

  const handleToggleVfxPill = (profile: AtmosphereFxProfile) => {
    if (isMotionScene) {
      setSelectedVfxList((prev) => (prev.includes(profile) ? [] : [profile]));
      return;
    }
    setSelectedVfxList((prev) => {
      if (prev.includes(profile)) {
        return prev.filter((p) => p !== profile);
      }
      if (prev.length >= MAX_SCENE_VISUAL_FX) {
        return prev;
      }
      return [...prev, profile];
    });
  };

  const handleApplyVfx = () => {
    if (isMotionScene && onApplyMotionAtmosphere) {
      const single = selectedVfxList[0] ?? 'none';
      onApplyMotionAtmosphere(scene.id, mapVfxProfileToMotionAtmosphere(single));
    } else {
      const patch = serializeFlatVfxListToScenePatch(selectedVfxList);
      if (onApplyVfxPatch) {
        onApplyVfxPatch(scene.id, patch);
      } else if (onApplyVfxOverride) {
        onApplyVfxOverride(scene.id, patch.atmosphereFxOverride);
      }
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/88 p-3 backdrop-blur-md sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Sahne #${scene.orderNumber} Canlı 16:9 Önizleme`}
      onClick={onClose}
    >
      <div
        className="flex w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-white/12 bg-[#0D1119] shadow-2xl shadow-black/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Apple Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-white/[0.025] px-5 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                mode === 'vfx'
                  ? 'border-[#D99B26]/45 bg-[#D99B26]/15 text-[#FDE68A]'
                  : 'border-violet-400/45 bg-violet-500/15 text-violet-200'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {mode === 'vfx' ? 'Canlı 16:9 VFX Önizleme' : 'Canlı 16:9 Animasyon Önizleme'}
            </span>
            <h2 className="truncate text-sm font-semibold text-white">
              Sahne #{scene.orderNumber} · {scene.cleanTitle || scene.filename || 'Sahne'}
            </h2>
            {focusActorLabel && (
              <span className="hidden rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-200 sm:inline-flex">
                {focusActorLabel}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {mode === 'animation' && (
              <div className="inline-flex items-center rounded-full border border-white/12 bg-white/[0.04] p-0.5 text-[11px]">
                {renderedMotionUrl && (
                  <button
                    type="button"
                    onClick={() => setAnimTab('rendered')}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 font-medium transition-colors ${
                      animTab === 'rendered'
                        ? 'bg-violet-500 text-white shadow'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    <Film className="h-3 w-3" />
                    Render MP4
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAnimTab('live')}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 font-medium transition-colors ${
                    animTab === 'live'
                      ? 'bg-emerald-500/90 text-white shadow'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {isCustomHtmlScene ? <Code2 className="h-3 w-3" /> : <Sparkles className="h-3 w-3" />}
                  {isCustomHtmlScene ? 'Canlı HTML' : 'Canlı Katman'}
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat (Esc)"
              title="Kapat (Esc)"
              className="cursor-pointer rounded-full border border-white/10 bg-white/[0.05] p-1.5 text-slate-300 transition-colors hover:border-white/25 hover:bg-white/12 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 16:9 Cinema Preview Stage */}
        <div className="relative mx-auto aspect-video w-full max-h-[62vh] overflow-hidden bg-gradient-to-br from-[#0A0F1A] via-[#111827] to-[#090D16] select-none">
          {mode === 'vfx' ? (
            <>
              {/* Scene Real Media Backdrop */}
              {mediaUrl && mediaIsVideo ? (
                <video
                  ref={videoElRef}
                  src={mediaUrl}
                  autoPlay
                  loop
                  muted={true}
                  playsInline
                  onLoadedMetadata={handleForceMuteVideoEvent}
                  onPlay={handleForceMuteVideoEvent}
                  className="h-full w-full object-cover"
                />
              ) : sceneBackdropUrl ? (
                <img
                  src={sceneBackdropUrl}
                  alt={scene.cleanTitle || 'Sahne görseli'}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center bg-[radial-gradient(ellipse_at_center,_rgba(30,41,59,0.55)_0%,_rgba(7,10,18,0.96)_75%)] text-center">
                  <Sparkles className="mb-2 h-8 w-8 text-[#D99B26]/55" />
                  <p className="text-xs font-medium text-slate-300">
                    Koyu Belgesel Önizleme Zemini
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Sahneye görsel eklendiğinde efekt doğrudan görselin üzerinde görünür
                  </p>
                </div>
              )}

              {/* 1:1 Real-time Cinema Volumetric Multi-VFX Overlay */}
              {selectedVfxList.length > 0 && (
                <CinemaVfxPreviewOverlay
                  profiles={selectedVfxList}
                  elapsedSec={elapsedSec}
                  sceneOrder={scene.orderNumber || 1}
                  mode={previewIntensity}
                />
              )}

              {/* Subtle Status Pill */}
              <div className="pointer-events-none absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/60 px-3 py-1 text-[11px] font-medium text-white backdrop-blur-md">
                {selectedVfxList.length === 0 ? (
                  <span>🚫 Efekt Yok (Orijinal Sahne)</span>
                ) : selectedVfxList.length === 1 ? (
                  <>
                    <span>{ATMOSPHERE_VFX_LABEL_MAP[selectedVfxList[0]].emoji}</span>
                    <span>{ATMOSPHERE_VFX_LABEL_MAP[selectedVfxList[0]].labelTr}</span>
                    <span className="text-white/50">·</span>
                    <span className="text-amber-200">
                      {previewIntensity === 'vivid' ? 'Belirgin' : 'İnce'}
                    </span>
                  </>
                ) : (
                  <>
                    <span>✨</span>
                    <span>
                      {selectedVfxList
                        .map((p) => ATMOSPHERE_VFX_LABEL_MAP[p].shortLabelTr)
                        .join(' + ')}
                    </span>
                    <span className="text-white/50">·</span>
                    <span className="text-amber-200">
                      {previewIntensity === 'vivid' ? 'Belirgin' : 'İnce'}
                    </span>
                  </>
                )}
              </div>
            </>
          ) : animTab === 'rendered' && renderedMotionUrl ? (
            <>
              <video
                ref={videoElRef}
                key={renderedMotionUrl}
                src={renderedMotionUrl}
                autoPlay
                loop={loopVideo}
                muted={true}
                controls
                playsInline
                onLoadedMetadata={handleForceMuteVideoEvent}
                onPlay={handleForceMuteVideoEvent}
                className="h-full w-full object-contain bg-black"
              />
              {sceneSfxSummary && (
                <div className="pointer-events-none absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full border border-sky-400/35 bg-black/65 px-3 py-1 text-[11px] text-sky-200 backdrop-blur-md">
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>{sceneSfxSummary}</span>
                </div>
              )}
            </>
          ) : isCustomHtmlScene ? (
            <div className="relative h-full w-full bg-black">
              {loadingCustomHtml ? (
                <div className="flex h-full w-full items-center justify-center gap-2 text-xs text-slate-300">
                  <Loader2 className="h-4 w-4 animate-spin text-violet-400" />
                  <span>Özel HTML animasyonu yükleniyor...</span>
                </div>
              ) : customHtmlDoc ? (
                <iframe
                  title={`Sahne #${scene.orderNumber} Özel HTML Önizleme`}
                  sandbox="allow-scripts"
                  srcDoc={customHtmlDoc}
                  className="h-full w-full border-0 bg-black"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-center px-6">
                  <Code2 className="h-7 w-7 text-violet-400/70" />
                  <p className="text-xs font-medium text-slate-200">
                    Canlı HTML kaynağı bulunamadı — önce kodu oluşturun veya animasyonu render edin.
                  </p>
                </div>
              )}
            </div>
          ) : (
            /* Live Canvas Actor & Atmosphere Pre-Render Preview */
            <div className="relative h-full w-full overflow-hidden bg-black">
              {sceneBackdropUrl ? (
                <img
                  src={sceneBackdropUrl}
                  alt={scene.cleanTitle || 'Animasyon arka planı'}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="h-full w-full bg-[radial-gradient(ellipse_at_center,_rgba(30,41,59,0.55)_0%,_rgba(7,10,18,0.96)_75%)]" />
              )}

              {liveAnimVfxProfile && (
                <CinemaVfxPreviewOverlay
                  profile={liveAnimVfxProfile}
                  elapsedSec={elapsedSec}
                  sceneOrder={scene.orderNumber || 1}
                  mode={previewIntensity}
                />
              )}

              <canvas
                ref={actorsCanvasRef}
                width={640}
                height={360}
                className="pointer-events-none absolute inset-0 z-[8] h-full w-full"
              />

              <div className="pointer-events-none absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full border border-emerald-400/40 bg-black/65 px-3 py-1 text-[11px] font-medium text-emerald-200 backdrop-blur-md">
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  Render Öncesi Canlı Katman Önizleme · Şablon: {scene.motionSpec?.template || 'motion'}
                </span>
              </div>
              {sceneSfxSummary && (
                <div className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-full border border-sky-400/35 bg-black/65 px-2.5 py-1 text-[10.5px] text-sky-200 backdrop-blur-md">
                  <Volume2 className="h-3 w-3" />
                  <span>{sceneSfxSummary}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Tactile Apple Bottom Control Bar */}
        {mode === 'vfx' ? (
          <div className="space-y-3 border-t border-white/10 bg-[#121620] px-5 py-3.5">
            {/* Multi-VFX Toggle Pills (en fazla 3 efekt aynı anda) */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedVfxList([])}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-all active:scale-[0.98] ${
                  selectedVfxList.length === 0
                    ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                    : 'border-white/12 bg-white/[0.04] text-slate-300 hover:border-white/25 hover:bg-white/[0.08]'
                }`}
              >
                <span>🚫 Yok</span>
              </button>
              {ATMOSPHERE_VFX_PROFILE_OPTIONS.map((opt) => {
                const active = selectedVfxList.includes(opt.id);
                const disabledByLimit =
                  !isMotionScene && !active && selectedVfxList.length >= MAX_SCENE_VISUAL_FX;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabledByLimit}
                    onClick={() => handleToggleVfxPill(opt.id)}
                    title={
                      disabledByLimit
                        ? `En fazla ${MAX_SCENE_VISUAL_FX} görsel efekt aynı anda seçilebilir`
                        : active
                          ? `${opt.labelTr} efektini çıkar`
                          : `${opt.labelTr} efektini ekle`
                    }
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all ${
                      active
                        ? 'cursor-pointer border-[#D99B26]/80 bg-[#D99B26]/22 text-[#FDE68A] shadow-sm active:scale-[0.98]'
                        : disabledByLimit
                          ? 'cursor-not-allowed border-white/[0.07] bg-white/[0.02] text-slate-500 opacity-60'
                          : 'cursor-pointer border-white/12 bg-white/[0.04] text-slate-300 hover:border-white/25 hover:bg-white/[0.08] hover:text-white active:scale-[0.98]'
                    }`}
                  >
                    <span>{opt.emoji}</span>
                    <span>{opt.shortLabelTr}</span>
                    {!isMotionScene && (
                      <span
                        className={`text-[10px] font-semibold ${
                          active ? 'text-[#FDE68A]' : 'text-slate-400'
                        }`}
                      >
                        {active ? '×' : '+'}
                      </span>
                    )}
                  </button>
                );
              })}
              {!isMotionScene && (
                <span className="ml-auto font-mono text-[10.5px] text-slate-400">
                  {selectedVfxList.length}/{MAX_SCENE_VISUAL_FX} katman
                </span>
              )}
            </div>

            {/* Bottom Row: Intensity + Play/Pause + Apply */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsPlaying((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/12 hover:text-white"
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                  <span>{isPlaying ? 'Duraklat' : 'Oynat'}</span>
                </button>

                <div className="inline-flex items-center rounded-full border border-white/12 bg-white/[0.04] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPreviewIntensity('subtle')}
                    className={`cursor-pointer rounded-full px-2.5 py-1 font-semibold transition-colors ${
                      previewIntensity === 'subtle'
                        ? 'bg-white/20 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    İnce
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewIntensity('vivid')}
                    className={`cursor-pointer rounded-full px-2.5 py-1 font-semibold transition-colors ${
                      previewIntensity === 'vivid'
                        ? 'bg-[#D99B26] text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Belirgin
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="cursor-pointer rounded-full border border-white/12 bg-white/[0.04] px-3.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
                >
                  Vazgeç
                </button>
                <button
                  type="button"
                  data-testid="vfx-preview-apply-btn"
                  onClick={handleApplyVfx}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#D99B26] px-4 py-1.5 text-xs font-semibold text-slate-950 shadow transition-all hover:bg-[#E5AA36] active:scale-[0.98]"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Bu Sahneye Uygula</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-white/10 bg-[#121620] px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setIsPlaying((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-slate-100"
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                <span>{isPlaying ? 'Duraklat' : 'Oynat'}</span>
              </button>

              {animTab === 'rendered' && renderedMotionUrl && (
                <button
                  type="button"
                  onClick={() => setLoopVideo((v) => !v)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                    loopVideo
                      ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                      : 'border-white/12 bg-white/[0.04] text-slate-400 hover:text-white'
                  }`}
                >
                  <Repeat className="h-3.5 w-3.5" />
                  <span>Döngü {loopVideo ? 'Açık' : 'Kapalı'}</span>
                </button>
              )}

              {livingPhotoActors.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  {livingPhotoActors.map((a, idx) => (
                    <span
                      key={`${a.type}_${idx}`}
                      className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200"
                    >
                      {a.type === 'atmosphere' ? `✨ ${a.mode || 'atmosfer'}` : a.type}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              {onReRenderMotion && (
                <button
                  type="button"
                  disabled={isRenderingMotion}
                  onClick={() => void onReRenderMotion(scene)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-violet-400/50 bg-violet-500/20 px-3.5 py-1.5 text-xs font-semibold text-violet-100 transition-all hover:border-violet-400/80 hover:bg-violet-500/30 active:scale-[0.98] disabled:opacity-50"
                >
                  {isRenderingMotion ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {renderedMotionUrl ? '⚡ Bu Animasyonu Yeniden Render Et' : '⚡ Bu Animasyonu Render Et'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-full border border-white/15 bg-white/[0.06] px-3.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/12 hover:text-white"
              >
                Kapat
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

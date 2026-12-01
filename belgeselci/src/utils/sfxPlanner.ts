import {
  ChapterTitleEntry,
  SfxEvent,
  StudioFlowSettings,
  TimelineScene,
} from '../types/editor';
import {
  isStaticSceneMediaType,
  resolveSceneMediaType,
  round2,
} from './timelineMath';

export const DEFAULT_SFX_CATALOG: ReadonlyArray<{
  file: string;
  label: string;
}> = [
  { file: 'chapter_whoosh.wav', label: 'Bölüm Geçiş Rüzgârı (Whoosh)' },
  { file: 'marker_highlight.wav', label: 'Fosforlu Kalem Sürtme (Marker)' },
  { file: 'chart_tick.wav', label: 'Veri / Kronoloji Tıkı (Tick)' },
  { file: 'map_chime.wav', label: 'Harita Durağı Tınısı (Chime)' },
  { file: 'scene_swell.wav', label: 'Yumuşak Sahne Nefesi (Swell)' },
];

const MIN_SFX_COLLISION_GAP_SEC = 1.5;
const MIN_SWELL_GAP_SEC = 14.0;

interface CandidateSfx {
  atSec: number;
  file: string;
  volumeDb: number;
  label: string;
  priority: number; // lower number = higher priority
}

function clampVolumeDb(db: number): number {
  return Math.max(-40, Math.min(0, Math.round(db)));
}

/**
 * Generates a balanced, non-overlapping automatic documentary SFX track:
 * - 0.25s before each chapter title -> chapter_whoosh.wav (volumeDb)
 * - motion_graphic scenes by template:
 *     * highlighter_doc -> startSec + 0.9s: marker_highlight.wav (volumeDb + 2)
 *     * data_chart / timeline_bar -> startSec + 0.3s: chart_tick.wav (volumeDb)
 *     * route_map -> startSec + 0.4s: map_chime.wav (volumeDb)
 * - Major transitions (static image -> video) if >= 14s since last SFX -> scene_swell.wav (volumeDb - 3)
 * - Collision guard: skips any second SFX within 1.5s of an already-placed SFX, clamps negative times to 0.
 */
export function generateAutoSfxTrack(
  scenes: TimelineScene[],
  chapterTitles: ChapterTitleEntry[],
  studioFlow: Pick<StudioFlowSettings, 'sfxVolumeDb'>
): SfxEvent[] {
  const baseDb =
    typeof studioFlow?.sfxVolumeDb === 'number' && Number.isFinite(studioFlow.sfxVolumeDb)
      ? studioFlow.sfxVolumeDb
      : -20;

  const primaryCandidates: CandidateSfx[] = [];

  // 1. Chapter title transitions (highest priority)
  for (const ch of chapterTitles) {
    if (!Number.isFinite(ch.startSec)) continue;
    const atSec = round2(Math.max(0, ch.startSec - 0.25));
    primaryCandidates.push({
      atSec,
      file: 'chapter_whoosh.wav',
      volumeDb: clampVolumeDb(baseDb),
      label: `Bölüm Geçişi: ${ch.title}`,
      priority: 1,
    });
  }

  // 2. Motion graphic scene triggers by template
  for (const sc of scenes) {
    const mediaType = resolveSceneMediaType(sc);
    if (mediaType !== 'motion_graphic') continue;

    const tpl = String(sc.motionSpec?.template || 'highlighter_doc').trim();
    if (tpl === 'highlighter_doc') {
      primaryCandidates.push({
        atSec: round2(Math.max(0, sc.startSec + 0.9)),
        file: 'marker_highlight.wav',
        volumeDb: clampVolumeDb(baseDb + 2),
        label: `Fosforlu Vurgu (#${sc.orderNumber})`,
        priority: 2,
      });
    } else if (tpl === 'route_map') {
      primaryCandidates.push({
        atSec: round2(Math.max(0, sc.startSec + 0.4)),
        file: 'map_chime.wav',
        volumeDb: clampVolumeDb(baseDb),
        label: `Harita Rotası (#${sc.orderNumber})`,
        priority: 2,
      });
    } else if (tpl === 'data_chart' || tpl === 'timeline_bar') {
      primaryCandidates.push({
        atSec: round2(Math.max(0, sc.startSec + 0.3)),
        file: 'chart_tick.wav',
        volumeDb: clampVolumeDb(baseDb),
        label: `${tpl === 'data_chart' ? 'Veri Grafiği' : 'Zaman Çizelgesi'} (#${sc.orderNumber})`,
        priority: 2,
      });
    } else {
      primaryCandidates.push({
        atSec: round2(Math.max(0, sc.startSec + 0.3)),
        file: 'chart_tick.wav',
        volumeDb: clampVolumeDb(baseDb),
        label: `Özel Animasyon (#${sc.orderNumber})`,
        priority: 2,
      });
    }
  }

  // Sort primary candidates by time (ties broken by priority: chapters before motion)
  primaryCandidates.sort((a, b) => a.atSec - b.atSec || a.priority - b.priority);

  const placed: CandidateSfx[] = [];
  const hasCollision = (atSec: number): boolean =>
    placed.some((ev) => Math.abs(ev.atSec - atSec) < MIN_SFX_COLLISION_GAP_SEC);

  for (const cand of primaryCandidates) {
    if (hasCollision(cand.atSec)) continue;
    placed.push(cand);
  }

  // 3. Major visual transitions: static image -> video (stock_video / ai_video), at least 14s after previous SFX
  for (let i = 1; i < scenes.length; i++) {
    const prevType = resolveSceneMediaType(scenes[i - 1]);
    const currType = resolveSceneMediaType(scenes[i]);
    const isStaticToVideo =
      isStaticSceneMediaType(prevType) &&
      (currType === 'stock_video' || currType === 'ai_video');
    if (!isStaticToVideo) continue;

    const atSec = round2(Math.max(0, scenes[i].startSec));
    if (hasCollision(atSec)) continue;

    let lastBeforeSec = -Infinity;
    for (const ev of placed) {
      if (ev.atSec <= atSec && ev.atSec > lastBeforeSec) {
        lastBeforeSec = ev.atSec;
      }
    }

    if (lastBeforeSec !== -Infinity && atSec - lastBeforeSec < MIN_SWELL_GAP_SEC) {
      continue;
    }

    placed.push({
      atSec,
      file: 'scene_swell.wav',
      volumeDb: clampVolumeDb(baseDb - 3),
      label: `Sahne Geçişi (#${scenes[i].orderNumber})`,
      priority: 3,
    });
  }

  placed.sort((a, b) => a.atSec - b.atSec);

  return placed.map((ev, idx) => ({
    id: `sfx_${idx + 1}_${Math.round(ev.atSec * 100)}_${ev.file.replace(/\.[^.]+$/, '')}`,
    atSec: ev.atSec,
    file: ev.file,
    volumeDb: ev.volumeDb,
    label: ev.label,
  }));
}

import type { StockMediaCandidate, TimelineScene } from '../types/editor';
import type { StockDownloadResponse } from '../services/editorApi';

export type SceneSaveFeedbackState = {
  state: 'saving' | 'saved' | 'error';
  message?: string;
  at: number;
};

/**
 * v4.4-D: Builds a canonical, zero-ghost-image scene patch whenever a user selects
 * a replacement candidate (or uploads a local file) via "Adayları Gör / Değiştir".
 * Updates every canonical path field (`filename`, `imagePath`) and explicitly clears
 * stale ghost aliases (`aiImagePath`, `localPath`, `mediaPath`, `assetPath`, and
 * `videoClips` on image replacements) so neither UI preview nor `render_v2.py` can
 * ever fall back to the previous AI image.
 */
export function buildSceneMediaReplacementPatch(
  scene: TimelineScene,
  downloaded: Pick<StockDownloadResponse, 'relativePath' | 'sourceId' | 'sourceFile'>,
  candidate: Pick<
    StockMediaCandidate,
    'id' | 'source' | 'mediaKind' | 'title' | 'author' | 'license' | 'filename' | 'downloadUrl' | 'durationSec'
  >,
  mode: 'replace' | 'append_clip'
): Partial<TimelineScene> {
  const normalizedRelPath = String(downloaded.relativePath || '')
    .trim()
    .replace(/\\/g, '/');
  const resolvedSourceId = downloaded.sourceId || candidate.id;
  const resolvedSourceFile = downloaded.sourceFile || candidate.filename;

  const usedCandidateEntry = {
    id: resolvedSourceId,
    source: candidate.source,
    title: candidate.title,
    author: candidate.author,
    license: candidate.license,
    ...(resolvedSourceFile ? { filename: resolvedSourceFile } : {}),
    ...(candidate.downloadUrl ? { downloadUrl: candidate.downloadUrl } : {}),
  };

  const nextCandidatesUsed =
    mode === 'append_clip' && scene.candidatesUsed && scene.candidatesUsed.length > 0
      ? [...scene.candidatesUsed, usedCandidateEntry]
      : [usedCandidateEntry];

  if (candidate.mediaKind === 'video') {
    const newClip = {
      path: normalizedRelPath,
      durationSec: candidate.durationSec,
      source: candidate.source,
      sourceId: resolvedSourceId,
      ...(resolvedSourceFile ? { sourceFile: resolvedSourceFile } : {}),
      ...(candidate.downloadUrl ? { downloadUrl: candidate.downloadUrl } : {}),
    };
    const nextClips =
      mode === 'append_clip' && scene.videoClips && scene.videoClips.length > 0
        ? [...scene.videoClips, newClip]
        : [newClip];
    return {
      filename: nextClips[0].path,
      imagePath: undefined,
      aiImagePath: undefined,
      localPath: undefined,
      mediaPath: undefined,
      assetPath: undefined,
      videoClips: nextClips,
      candidatesUsed: nextCandidatesUsed,
      status: 'ready',
    };
  }

  return {
    filename: normalizedRelPath,
    imagePath: normalizedRelPath,
    aiImagePath: undefined,
    localPath: undefined,
    mediaPath: undefined,
    assetPath: undefined,
    videoClips: [],
    candidatesUsed: nextCandidatesUsed,
    status: 'ready',
  };
}

/**
 * Applies a replacement patch to a scenes array (matching by scene `id` first, falling
 * back to `sceneIdx`) and returns both the patch and the updated scenes array.
 */
export function applySceneMediaReplacement(
  scenes: TimelineScene[],
  sceneIdx: number,
  scene: TimelineScene,
  downloaded: Pick<StockDownloadResponse, 'relativePath' | 'sourceId' | 'sourceFile'>,
  candidate: Pick<
    StockMediaCandidate,
    'id' | 'source' | 'mediaKind' | 'title' | 'author' | 'license' | 'filename' | 'downloadUrl' | 'durationSec'
  >,
  mode: 'replace' | 'append_clip'
): { patch: Partial<TimelineScene>; nextScenes: TimelineScene[]; resolvedIndex: number } {
  const patch = buildSceneMediaReplacementPatch(scene, downloaded, candidate, mode);
  const byIdIdx = scene.id ? scenes.findIndex((s) => s.id === scene.id) : -1;
  const resolvedIndex = byIdIdx >= 0 ? byIdIdx : sceneIdx;
  const nextScenes = scenes.map((sc, idx) =>
    idx === resolvedIndex ? { ...sc, ...patch } : sc
  );
  return { patch, nextScenes, resolvedIndex };
}

/**
 * Race-condition-proof FIFO async serializer for atomic `timeline.json` saves.
 * Ensures rapid consecutive scene replacements persist strictly in order and
 * prevents any older request from overwriting newer state on disk.
 */
export function createSerializedTimelineSaver() {
  let chain: Promise<void> = Promise.resolve();
  let inFlightCount = 0;

  return {
    enqueue<T>(task: () => Promise<T>): Promise<T> {
      inFlightCount += 1;
      const run = chain.then(() => task());
      chain = run.then(
        () => {
          inFlightCount = Math.max(0, inFlightCount - 1);
        },
        () => {
          inFlightCount = Math.max(0, inFlightCount - 1);
        }
      );
      return run;
    },
    isPending(): boolean {
      return inFlightCount > 0;
    },
  };
}

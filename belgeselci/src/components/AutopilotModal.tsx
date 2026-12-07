import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Link2,
  Loader2,
  Palette,
  Play,
  Rocket,
  Server,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react';
import {
  ChapterTitleEntry,
  ChapterTitleStyleConfig,
  DialogueSubtitleEntry,
  EditorSettings,
  SfxEvent,
  StudioFlowSettings,
  SubtitleStyleConfig,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';
import {
  autoFillProjectStock,
  checkColabHealth,
  fetchAiStudioBotStatus,
  fillShortVideoMultiClips,
  loadProjectTimeline,
  renderProjectMotionGraphics,
  runProjectAiStudioBot,
  saveProjectTimeline,
  stopProjectAiStudioBot,
  SyncedTimelineSceneInfo,
} from '../services/editorApi';
import {
  AutopilotPlan,
  AutopilotTask,
  AutopilotTaskId,
  computeAutopilotPlan,
  computeWorkflowSteps,
} from '../utils/workflowGuide';
import {
  autoFixCriticalTiming,
  resolveSceneMediaType,
} from '../utils/timelineMath';
import {
  buildTimelineJson,
  generateChaptersAss,
} from '../utils/exportBundle';
import { segmentsToSrt } from '../utils/mediaUtils';
import { motionSceneNeedsAiBackdrop } from '../utils/sceneMediaMeta';
import { logAction, logError, logWarn } from '../utils/clientLogger';
import { notifyError, notifySuccess, notifyWarning } from '../utils/soundNotifier';

export interface AutopilotModalProps {
  open: boolean;
  projectSlug: string;
  scenes: TimelineScene[];
  transcriptSegments: TranscriptSegment[];
  chapterTitles: ChapterTitleEntry[];
  selectiveSubtitles: DialogueSubtitleEntry[];
  activeSubtitleSegments: TranscriptSegment[];
  audioFileName: string;
  totalAudioDuration: number;
  zoomSpeedPerSec: number;
  burnSubtitles: boolean;
  subtitleStyle: SubtitleStyleConfig;
  burnChapterTitles: boolean;
  chapterTitleStyle: ChapterTitleStyleConfig;
  sfxTrack: SfxEvent[];
  studioFlow: StudioFlowSettings;
  editorSettings: EditorSettings;
  uploadedImageFilenames: string[];
  onBatchUpdateScenes: (updater: (prev: TimelineScene[]) => TimelineScene[]) => void;
  onUpdateSettings: (next: EditorSettings) => void;
  onEnsureProjectSlug: (preferredName?: string) => Promise<string>;
  onMediaUpdated: () => void;
  onOpenRetouchModal: () => void;
  onProceedToFinalRender: () => void;
  onClose: () => void;
}

type AutopilotPhase = 'checking_colab' | 'needs_colab' | 'running' | 'stopped' | 'finished';
type StepRunStatus = 'pending' | 'running' | 'done' | 'skipped' | 'partial';

interface LiveAutopilotStep {
  task: AutopilotTask;
  status: StepRunStatus;
  detail: string;
}

function usesColabProvider(settings: EditorSettings): boolean {
  const provider = settings.llmProvider || 'gemini';
  return (
    provider === 'custom_openai' ||
    provider === 'custom_with_gemini_fallback' ||
    provider === 'gemini_with_custom_fallback'
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function mergeSyncedScenesFromDisk(
  currentScenes: TimelineScene[],
  syncedScenes: SyncedTimelineSceneInfo[]
): { nextScenes: TimelineScene[]; importedCount: number } {
  const byId = new Map(syncedScenes.filter((s) => s.id).map((s) => [String(s.id), s]));
  const byOrder = new Map(syncedScenes.map((s) => [s.orderNumber, s]));
  let importedCount = 0;

  const nextScenes = currentScenes.map((sc) => {
    const match = byId.get(sc.id) || byOrder.get(sc.orderNumber);
    if (!match) return sc;
    const mt = resolveSceneMediaType(sc);

    if (mt === 'motion_graphic') {
      let updated = sc;
      let changed = false;
      if (match.motionBackdropImagePath) {
        const prevSpec = updated.motionSpec || { template: 'parallax_stage', data: {} };
        const prevData = (prevSpec.data || {}) as Record<string, unknown>;
        if (
          prevData.imagePath !== match.motionBackdropImagePath ||
          prevData.needsAiBackdrop === true
        ) {
          updated = {
            ...updated,
            motionSpec: {
              ...prevSpec,
              data: {
                ...prevData,
                imagePath: match.motionBackdropImagePath,
                needsAiBackdrop: false,
              },
            },
          };
          changed = true;
        }
      }
      if (match.existsOnDisk && match.filename && match.filename.startsWith('media/')) {
        if (updated.status !== 'ready' || updated.motionSpec?.renderedPath !== match.filename) {
          const prevSpec = updated.motionSpec || { template: 'highlighter_doc' };
          updated = {
            ...updated,
            filename: match.filename,
            videoClips:
              Array.isArray(match.videoClips) && match.videoClips.length > 0
                ? match.videoClips
                : [{ path: match.filename }],
            motionSpec: {
              ...prevSpec,
              renderedPath: match.filename,
            },
            status: 'ready',
          };
          changed = true;
        }
      }
      if (changed) importedCount += 1;
      return updated;
    }

    if (!match.existsOnDisk) return sc;

    if (mt === 'ai_image' && match.filename && match.filename.startsWith('media/')) {
      if (sc.status !== 'ready' || sc.filename !== match.filename) {
        importedCount += 1;
        return {
          ...sc,
          filename: match.filename,
          status: 'ready' as const,
        };
      }
    } else if (mt === 'ai_video' && match.filename && match.filename.startsWith('media/')) {
      if (sc.status !== 'ready' || sc.filename !== match.filename) {
        importedCount += 1;
        return {
          ...sc,
          filename: match.filename,
          videoClips:
            Array.isArray(match.videoClips) && match.videoClips.length > 0
              ? match.videoClips
              : [{ path: match.filename }],
          status: 'ready' as const,
        };
      }
    }

    return sc;
  });

  return { nextScenes, importedCount };
}

export const AutopilotModal: React.FC<AutopilotModalProps> = ({
  open,
  projectSlug,
  scenes,
  transcriptSegments,
  chapterTitles,
  selectiveSubtitles,
  activeSubtitleSegments,
  audioFileName,
  totalAudioDuration,
  zoomSpeedPerSec,
  burnSubtitles,
  subtitleStyle,
  burnChapterTitles,
  chapterTitleStyle,
  sfxTrack,
  studioFlow,
  editorSettings,
  uploadedImageFilenames,
  onBatchUpdateScenes,
  onUpdateSettings,
  onEnsureProjectSlug,
  onMediaUpdated,
  onOpenRetouchModal,
  onProceedToFinalRender,
  onClose,
}) => {
  const [phase, setPhase] = useState<AutopilotPhase>('checking_colab');
  const [liveSteps, setLiveSteps] = useState<LiveAutopilotStep[]>([]);
  const [alreadyDoneSummaries, setAlreadyDoneSummaries] = useState<string[]>([]);
  const [colabUrlInput, setColabUrlInput] = useState<string>(editorSettings.customLlmBaseUrl || '');
  const [colabError, setColabError] = useState<string | null>(null);
  const [isTestingColabInput, setIsTestingColabInput] = useState<boolean>(false);
  const [isStopping, setIsStopping] = useState<boolean>(false);
  const [usedColabInRun, setUsedColabInRun] = useState<boolean>(false);
  const [geminiFallbackNotice, setGeminiFallbackNotice] = useState<boolean>(false);
  const [runSummary, setRunSummary] = useState<string>('');
  const [hadErrorsOrPartial, setHadErrorsOrPartial] = useState<boolean>(false);

  const latestScenesRef = useRef<TimelineScene[]>(scenes);
  latestScenesRef.current = scenes;
  const activeSlugRef = useRef<string>(projectSlug);
  activeSlugRef.current = projectSlug;
  const stopRequestedRef = useRef<boolean>(false);
  const isAiBotRunningRef = useRef<boolean>(false);
  const runIdRef = useRef<number>(0);
  const sessionStartedRef = useRef<boolean>(false);

  const buildSnapshot = useCallback(
    (scenesOverride?: TimelineScene[]) => ({
      projectSlug: activeSlugRef.current,
      audioFileName,
      totalAudioDuration,
      transcriptSegments,
      chapterTitles,
      selectiveSubtitles,
      scenes: scenesOverride ?? latestScenesRef.current,
      uploadedImageFilenames,
    }),
    [
      audioFileName,
      totalAudioDuration,
      transcriptSegments,
      chapterTitles,
      selectiveSubtitles,
      uploadedImageFilenames,
    ]
  );

  const currentEvaluation = useMemo(
    () => computeWorkflowSteps(buildSnapshot(scenes)),
    [buildSnapshot, scenes]
  );

  const buildCurrentTimelinePayload = useCallback(
    (scenesOverride: TimelineScene[]) =>
      buildTimelineJson(
        audioFileName || 'anlatim.mp3',
        totalAudioDuration,
        zoomSpeedPerSec,
        scenesOverride,
        burnSubtitles && activeSubtitleSegments.length > 0,
        subtitleStyle,
        burnChapterTitles && chapterTitles.length > 0,
        chapterTitles,
        chapterTitleStyle,
        sfxTrack,
        studioFlow
      ),
    [
      audioFileName,
      totalAudioDuration,
      zoomSpeedPerSec,
      burnSubtitles,
      activeSubtitleSegments.length,
      subtitleStyle,
      burnChapterTitles,
      chapterTitles,
      chapterTitleStyle,
      sfxTrack,
      studioFlow,
    ]
  );

  const persistTimelineSnapshot = useCallback(
    async (slug: string, nextScenes: TimelineScene[], reason: string) => {
      try {
        const timelinePayload = buildCurrentTimelinePayload(nextScenes);
        const subtitlesSrt =
          burnSubtitles && activeSubtitleSegments.length > 0
            ? segmentsToSrt(activeSubtitleSegments)
            : null;
        const chaptersAss =
          burnChapterTitles && chapterTitles.length > 0
            ? generateChaptersAss(chapterTitles, chapterTitleStyle)
            : null;
        await saveProjectTimeline(slug, {
          timeline: timelinePayload,
          subtitlesSrt,
          chaptersAss,
        });
        logAction('Otopilot', `timeline.json kaydedildi (${reason})`, {
          projectSlug: slug,
          sceneCount: nextScenes.length,
        });
      } catch (err) {
        logWarn('Otopilot', `Ara timeline.json kaydı atlandı (${reason})`, {
          projectSlug: slug,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [
      buildCurrentTimelinePayload,
      burnSubtitles,
      activeSubtitleSegments,
      burnChapterTitles,
      chapterTitles,
      chapterTitleStyle,
    ]
  );

  const commitScenes = useCallback(
    (nextScenes: TimelineScene[]) => {
      latestScenesRef.current = nextScenes;
      onBatchUpdateScenes(() => nextScenes);
      onMediaUpdated();
    },
    [onBatchUpdateScenes, onMediaUpdated]
  );

  const updateStepState = useCallback(
    (taskId: AutopilotTaskId, status: StepRunStatus, detail: string) => {
      setLiveSteps((prev) =>
        prev.map((item) =>
          item.task.id === taskId ? { ...item, status, detail } : item
        )
      );
    },
    []
  );

  const runAutopilotPipeline = useCallback(
    async (effectiveSettings: EditorSettings, initialPlan: AutopilotPlan) => {
      const myRunId = ++runIdRef.current;
      stopRequestedRef.current = false;
      setIsStopping(false);
      setHadErrorsOrPartial(false);
      setPhase('running');

      const queue: LiveAutopilotStep[] = initialPlan.tasks.map((task) => ({
        task,
        status: 'pending',
        detail: `${task.unitLabel} · ${task.engineLabel}`,
      }));
      setLiveSteps(queue);
      setAlreadyDoneSummaries(initialPlan.alreadyDoneSummaries);

      let slug = activeSlugRef.current;
      try {
        if (!slug) {
          slug = await onEnsureProjectSlug();
          activeSlugRef.current = slug;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Proje klasörü hazırlanamadı.';
        setRunSummary(msg);
        setHadErrorsOrPartial(true);
        setPhase('finished');
        return;
      }

      logAction(
        'Otopilot',
        `Otonom Otopilot başlatıldı (${initialPlan.tasks.length} görev: ${initialPlan.tasks
          .map((t) => t.id)
          .join(', ')})`,
        {
          projectSlug: slug,
          sceneCount: latestScenesRef.current.length,
          llmProvider: effectiveSettings.llmProvider || 'gemini',
        }
      );

      let anyPartialOrErr = false;
      let completedStepsCount = 0;
      let colabTouched = false;
      const executedIds = new Set<AutopilotTaskId>();

      // Maintain dynamic list of tasks so newly created living_photo animations can be picked up automatically
      const pendingTasks: AutopilotTask[] = [...initialPlan.tasks];

      const maybeAppendFollowUpTasks = (afterTaskId: AutopilotTaskId) => {
        if (afterTaskId !== 'fetch_missing_stock' && afterTaskId !== 'fill_short_video_clips') {
          return;
        }
        const refreshedPlan = computeAutopilotPlan(buildSnapshot(latestScenesRef.current));
        const followUpIds: AutopilotTaskId[] = [
          'generate_missing_ai_images',
          'render_missing_animations',
        ];
        for (const fid of followUpIds) {
          if (executedIds.has(fid)) continue;
          const existingIdx = pendingTasks.findIndex((t) => t.id === fid);
          const refreshedTask = refreshedPlan.tasks.find((t) => t.id === fid);
          if (refreshedTask && existingIdx === -1) {
            pendingTasks.push(refreshedTask);
            setLiveSteps((prev) => [
              ...prev,
              {
                task: refreshedTask,
                status: 'pending',
                detail: `Dönüşüm sonrası eklendi · ${refreshedTask.unitLabel}`,
              },
            ]);
          } else if (refreshedTask && existingIdx >= 0) {
            pendingTasks[existingIdx] = refreshedTask;
            setLiveSteps((prev) =>
              prev.map((st) =>
                st.task.id === fid && st.status === 'pending'
                  ? { ...st, task: refreshedTask, detail: `${refreshedTask.unitLabel} · ${refreshedTask.engineLabel}` }
                  : st
              )
            );
          }
        }
      };

      while (pendingTasks.length > 0) {
        if (runIdRef.current !== myRunId) return;
        if (stopRequestedRef.current) break;

        const task = pendingTasks.shift()!;
        executedIds.add(task.id);

        if (task.needsLlm && usesColabProvider(effectiveSettings)) {
          colabTouched = true;
          setUsedColabInRun(true);
        }

        updateStepState(task.id, 'running', `Çalışıyor... (${task.engineLabel})`);
        logAction('Otopilot', `Adım başladı: ${task.title}`, {
          projectSlug: slug,
          taskId: task.id,
          count: task.count,
        });

        try {
          // STEP 1: 0-AI Local Critical Timing Fix
          if (task.id === 'fix_timing') {
            const fixed = autoFixCriticalTiming(
              latestScenesRef.current,
              transcriptSegments,
              totalAudioDuration,
              zoomSpeedPerSec,
              studioFlow.transitionDurationSec
            );
            commitScenes(fixed.scenes);
            await persistTimelineSnapshot(slug, fixed.scenes, 'Oto-Senkron');
            updateStepState(task.id, 'done', fixed.summary);
            completedStepsCount += 1;
          }

          // STEP 2: Auto-fill missing stock_video / stock_image scenes
          else if (task.id === 'fetch_missing_stock') {
            const res = await autoFillProjectStock(
              slug,
              latestScenesRef.current,
              studioFlow,
              effectiveSettings
            );
            if (runIdRef.current !== myRunId) return;

            let nextScenes = latestScenesRef.current;
            if (res.results.length > 0) {
              const resultById = new Map(res.results.map((r) => [r.sceneId, r]));
              nextScenes = latestScenesRef.current.map((sc) => {
                const match = resultById.get(sc.id);
                if (!match) return sc;
                if (match.convertedToAi) {
                  if (match.convertedMediaType === 'motion_graphic') {
                    const nextSpec = match.convertedMotionSpec || {
                      template: 'parallax_stage' as const,
                      data: {
                        title: sc.cleanTitle,
                        subtitle: sc.era || '',
                        visualPrompt: match.convertedImagePrompt || sc.imagePrompt || '',
                        needsAiBackdrop: true,
                      },
                    };
                    return {
                      ...sc,
                      mediaType: 'motion_graphic' as const,
                      filename: '',
                      videoClips: [],
                      imagePrompt: match.convertedImagePrompt || sc.imagePrompt,
                      motionSpec: nextSpec,
                      status: 'pending' as const,
                    };
                  }
                  return {
                    ...sc,
                    mediaType: 'ai_image' as const,
                    filename: '',
                    videoClips: [],
                    imagePrompt: match.convertedImagePrompt || sc.imagePrompt,
                    status: 'pending' as const,
                  };
                }
                if (match.mediaType === 'motion_graphic') {
                  if (!match.motionBackdropImagePath && !match.motionNeedsAiBackdrop) return sc;
                  const prevSpec = sc.motionSpec || { template: 'parallax_stage' as const, data: {} };
                  const prevData = (prevSpec.data || {}) as Record<string, unknown>;
                  return {
                    ...sc,
                    motionSpec: {
                      ...prevSpec,
                      data: {
                        ...prevData,
                        ...(match.motionBackdropImagePath
                          ? { imagePath: match.motionBackdropImagePath, needsAiBackdrop: false }
                          : { needsAiBackdrop: true }),
                      },
                    },
                  };
                }
                if (!match.ok) return sc;
                if (match.mediaType === 'stock_video') {
                  return {
                    ...sc,
                    filename: match.filename || sc.filename,
                    videoClips: match.videoClips || sc.videoClips,
                    status: 'ready' as const,
                    clipBudgetChecked: undefined,
                  };
                }
                return {
                  ...sc,
                  filename: match.filename || sc.filename,
                  status: 'ready' as const,
                };
              });
              commitScenes(nextScenes);
            }
            await persistTimelineSnapshot(slug, nextScenes, 'Doğal Medya Doldurma');

            const summaryMsg =
              res.summaryText ||
              `${res.filledCount} doğal medya eşleştirildi${res.failedCount > 0 ? `, ${res.failedCount} eşleşmedi` : ''}.`;
            if (res.failedCount > 0) {
              anyPartialOrErr = true;
              updateStepState(task.id, 'partial', summaryMsg);
            } else {
              updateStepState(task.id, 'done', summaryMsg);
            }
            completedStepsCount += 1;
            maybeAppendFollowUpTasks('fetch_missing_stock');
          }

          // STEP 3: Fill short stock_video scenes with 2nd / 3rd clips (+ clipBudgetChecked infinite-loop protection)
          else if (task.id === 'fill_short_video_clips') {
            const targetIds = new Set(task.sceneIds);
            const res = await fillShortVideoMultiClips(
              slug,
              latestScenesRef.current,
              studioFlow,
              effectiveSettings,
              { skipBudgetChecked: true }
            );
            if (runIdRef.current !== myRunId) return;

            const resultById = new Map(res.results.map((r) => [r.sceneId, r]));
            const resultByOrder = new Map(res.results.map((r) => [r.orderNumber, r]));

            const nextScenes = latestScenesRef.current.map((sc) => {
              const match = resultById.get(sc.id) || resultByOrder.get(sc.orderNumber);
              if (match) {
                if (match.convertedToLivingPhoto && match.convertedMotionSpec) {
                  return {
                    ...sc,
                    mediaType: 'motion_graphic' as const,
                    filename: '',
                    videoClips: [],
                    imagePrompt: match.convertedImagePrompt || sc.imagePrompt,
                    motionSpec: match.convertedMotionSpec,
                    status: 'pending' as const,
                    clipBudgetChecked: undefined,
                  };
                }
                const nextClips =
                  match.videoClips && match.videoClips.length > 0 ? match.videoClips : sc.videoClips;
                const stillShort =
                  match.addedCount === 0 ||
                  match.newTotalDurationSec < (sc.durationSec || match.sceneDurationSec) * 0.78;
                return {
                  ...sc,
                  filename: sc.filename || (nextClips && nextClips[0]?.path) || sc.filename,
                  videoClips: nextClips,
                  status: 'ready' as const,
                  ...(stillShort ? { clipBudgetChecked: true } : { clipBudgetChecked: undefined }),
                };
              }
              // Infinite-loop protection: if autopilot targeted this short scene and backend returned no clips for it
              if (targetIds.has(sc.id)) {
                return {
                  ...sc,
                  clipBudgetChecked: true,
                };
              }
              return sc;
            });

            commitScenes(nextScenes);
            await persistTimelineSnapshot(slug, nextScenes, 'Kısa Video 2./3. Klip');

            const checkedUnmatched = Math.max(
              0,
              res.shortScenesCount - res.updatedCount
            );
            const detailMsg = res.summaryText
              ? `${res.summaryText}${checkedUnmatched > 0 ? ` · ${checkedUnmatched} sahne 0-loop slow-mo korumalı işaretlendi` : ''}.`
              : res.updatedCount > 0
                ? `${res.updatedCount}/${res.shortScenesCount} sahneye ${res.addedClipsCount} ek klip eklendi${checkedUnmatched > 0 ? `, ${checkedUnmatched} sahne kontrol edildi` : ''}.`
                : `${res.shortScenesCount || task.count} kısa sahne kontrol edildi (arşivde tekrarsız ek klip yok, 0-loop korumalı işaretlendi).`;

            updateStepState(task.id, 'done', detailMsg);
            completedStepsCount += 1;
            maybeAppendFollowUpTasks('fill_short_video_clips');
          }

          // STEP 4: Generate missing ai_image & motion needsAiBackdrop via AIStudioBot
          else if (task.id === 'generate_missing_ai_images') {
            // 4a. First sync already-generated disk files so we don't regenerate existing images
            updateStepState(task.id, 'running', 'Diskteki mevcut YZ görselleri kontrol ediliyor...');
            try {
              const diskRes = await loadProjectTimeline(slug);
              if (diskRes.exists && diskRes.syncedScenes.length > 0) {
                const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                  latestScenesRef.current,
                  diskRes.syncedScenes
                );
                if (importedCount > 0) {
                  commitScenes(nextScenes);
                }
              }
            } catch {
              // non-fatal
            }

            // Re-check if any ai_image or needsAiBackdrop still missing after disk sync
            const postSyncPlan = computeAutopilotPlan(buildSnapshot(latestScenesRef.current));
            const stillNeeded = postSyncPlan.tasks.find((t) => t.id === 'generate_missing_ai_images');

            if (!stillNeeded || stillNeeded.count === 0) {
              await persistTimelineSnapshot(slug, latestScenesRef.current, 'YZ Görsel Disk Senkronu');
              updateStepState(task.id, 'done', 'Eksik YZ görselleri diskten senkronize edildi.');
              completedStepsCount += 1;
            } else {
              const timelinePayload = buildCurrentTimelinePayload(latestScenesRef.current);
              const subtitlesSrt =
                burnSubtitles && activeSubtitleSegments.length > 0
                  ? segmentsToSrt(activeSubtitleSegments)
                  : null;
              const chaptersAss =
                burnChapterTitles && chapterTitles.length > 0
                  ? generateChaptersAss(chapterTitles, chapterTitleStyle)
                  : null;

              updateStepState(
                task.id,
                'running',
                `AIStudioBot başlatılıyor (${stillNeeded.count} görsel)...`
              );

              isAiBotRunningRef.current = true;
              try {
                await runProjectAiStudioBot(slug, {
                  task: 'images',
                  imagePlatform: 'aistudio',
                  videoModel: 'omni',
                  autoCloseChrome: true,
                  timeline: timelinePayload,
                  subtitlesSrt,
                  chaptersAss,
                });

                let lastSyncedProduced = 0;
                let finalStatus: 'done' | 'error' | 'stopped' = 'done';
                let finalErr: string | null = null;

                while (true) {
                  if (runIdRef.current !== myRunId) return;
                  if (stopRequestedRef.current) {
                    try {
                      await stopProjectAiStudioBot(slug);
                    } catch {
                      // ignore
                    }
                    finalStatus = 'stopped';
                    break;
                  }

                  await sleep(2500);
                  if (runIdRef.current !== myRunId) return;

                  try {
                    const statusRes = await fetchAiStudioBotStatus(slug);
                    const job = statusRes.job;
                    const produced =
                      (job.generatedImagesCount || 0) + (job.generatedVideosCount || 0);

                    const liveLine =
                      job.activeSceneLine ||
                      job.currentStage ||
                      `AIStudioBot çalışıyor (${produced} görsel üretildi)...`;
                    updateStepState(
                      task.id,
                      'running',
                      `${liveLine} (${produced}/${stillNeeded.count})`
                    );

                    if (produced > lastSyncedProduced) {
                      lastSyncedProduced = produced;
                      try {
                        const synced = await loadProjectTimeline(slug);
                        if (synced.exists && synced.syncedScenes.length > 0) {
                          const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                            latestScenesRef.current,
                            synced.syncedScenes
                          );
                          if (importedCount > 0) {
                            commitScenes(nextScenes);
                          }
                        }
                      } catch {
                        // non-fatal live sync error
                      }
                    }

                    if (job.status === 'done' || job.status === 'error' || job.status === 'stopped') {
                      finalStatus = job.status;
                      finalErr = job.error;
                      break;
                    }
                  } catch {
                    // transient polling hiccup
                  }
                }

                // Final disk sync & timeline save
                try {
                  const finalDisk = await loadProjectTimeline(slug);
                  if (finalDisk.exists && finalDisk.syncedScenes.length > 0) {
                    const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                      latestScenesRef.current,
                      finalDisk.syncedScenes
                    );
                    if (importedCount > 0) {
                      commitScenes(nextScenes);
                    }
                  }
                } catch {
                  // non-fatal
                }
                await persistTimelineSnapshot(slug, latestScenesRef.current, 'AIStudioBot Senkronu');

                if (finalStatus === 'stopped') {
                  updateStepState(
                    task.id,
                    'partial',
                    `Kullanıcı durdurdu — üretilen ${lastSyncedProduced} görsel korundu ve kaydedildi.`
                  );
                  break;
                } else if (finalStatus === 'error') {
                  anyPartialOrErr = true;
                  updateStepState(
                    task.id,
                    'partial',
                    finalErr || `AIStudioBot hata ile durdu (${lastSyncedProduced} görsel korundu).`
                  );
                } else {
                  updateStepState(
                    task.id,
                    'done',
                    `AIStudioBot tamamlandı ve görseller zaman çizelgesine bağlandı.`
                  );
                  completedStepsCount += 1;
                }
              } finally {
                isAiBotRunningRef.current = false;
              }
            }
          }

          // STEP 5: Render missing motion_graphic animations locally
          else if (task.id === 'render_missing_animations') {
            await persistTimelineSnapshot(slug, latestScenesRef.current, 'Animasyon Render Öncesi');

            // Quickly sync already-rendered MP4s on disk
            try {
              const diskRes = await loadProjectTimeline(slug);
              if (diskRes.exists && diskRes.syncedScenes.length > 0) {
                const { nextScenes, importedCount } = mergeSyncedScenesFromDisk(
                  latestScenesRef.current,
                  diskRes.syncedScenes
                );
                if (importedCount > 0) {
                  commitScenes(nextScenes);
                }
              }
            } catch {
              // non-fatal
            }

            const pendingMotions = latestScenesRef.current.filter((sc) => {
              if (resolveSceneMediaType(sc) !== 'motion_graphic') return false;
              const alreadyReady = Boolean(
                sc.status === 'ready' &&
                  sc.motionSpec?.renderedPath &&
                  sc.motionSpec.renderedPath.startsWith('media/')
              );
              return !alreadyReady;
            });

            if (pendingMotions.length === 0) {
              updateStepState(task.id, 'done', 'Tüm animasyonlar zaten render edilmiş.');
              completedStepsCount += 1;
            } else {
              let renderedCount = 0;
              const failedLabels: string[] = [];

              for (let i = 0; i < pendingMotions.length; i++) {
                if (runIdRef.current !== myRunId) return;
                if (stopRequestedRef.current) break;

                const scene = pendingMotions[i];
                const label = `#${scene.orderNumber} ${scene.cleanTitle || 'Animasyon'}`;
                const missingBackdrop = motionSceneNeedsAiBackdrop({
                  mediaType: 'motion_graphic',
                  motionSpec: scene.motionSpec,
                });
                updateStepState(
                  task.id,
                  'running',
                  `Render ediliyor (${i + 1}/${pendingMotions.length}): ${label}${missingBackdrop ? ' (arka plan yedekli)' : ''}...`
                );

                try {
                  const res = await renderProjectMotionGraphics(slug, {
                    sceneId: scene.id,
                    force: false,
                  });
                  if (runIdRef.current !== myRunId) return;

                  const match =
                    res.renderedScenes.find(
                      (r) => r.id === scene.id || r.orderNumber === scene.orderNumber
                    ) || res.renderedScenes[0];

                  if (!match) {
                    throw new Error('Render çıktı dosyası eşleştirilemedi.');
                  }

                  const nextScenes = latestScenesRef.current.map((sc) => {
                    if (sc.id !== scene.id && sc.orderNumber !== scene.orderNumber) return sc;
                    return {
                      ...sc,
                      filename: match.renderedPath,
                      videoClips: match.videoClips,
                      motionSpec: {
                        template: sc.motionSpec?.template || match.template,
                        ...(sc.motionSpec?.customHtmlPath
                          ? { customHtmlPath: sc.motionSpec.customHtmlPath }
                          : {}),
                        ...(sc.motionSpec?.data ? { data: sc.motionSpec.data } : {}),
                        renderedPath: match.renderedPath,
                      },
                      status: match.status,
                    };
                  });
                  commitScenes(nextScenes);
                  renderedCount += 1;
                } catch (sceneErr) {
                  failedLabels.push(label);
                  logError(
                    'Otopilot',
                    `Animasyon render hatası (${label})`,
                    sceneErr,
                    { projectSlug: slug, sceneNumber: scene.orderNumber }
                  );
                }
              }

              await persistTimelineSnapshot(slug, latestScenesRef.current, 'Animasyon Render');

              if (stopRequestedRef.current) {
                updateStepState(
                  task.id,
                  'partial',
                  `Durduruldu — ${renderedCount}/${pendingMotions.length} animasyon kaydedildi.`
                );
                break;
              } else if (failedLabels.length > 0) {
                anyPartialOrErr = true;
                updateStepState(
                  task.id,
                  'partial',
                  `${renderedCount}/${pendingMotions.length} animasyon hazır, ${failedLabels.length} hata (${failedLabels.slice(0, 2).join(', ')}).`
                );
              } else {
                updateStepState(
                  task.id,
                  'done',
                  `${renderedCount} animasyon 1080p MP4 olarak render edildi ve kaydedildi.`
                );
                completedStepsCount += 1;
              }
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Adım çalıştırılırken hata oluştu.';
          anyPartialOrErr = true;
          updateStepState(task.id, 'partial', msg);
          logError('Otopilot', `Adım hatası (${task.shortTitle}): ${msg}`, err, {
            projectSlug: slug,
            taskId: task.id,
          });
          // Save whatever progress exists so nothing is ever lost
          await persistTimelineSnapshot(slug, latestScenesRef.current, `Hata Sonrası Koruma (${task.id})`);
        }
      }

      if (runIdRef.current !== myRunId) return;

      setHadErrorsOrPartial(anyPartialOrErr);
      setUsedColabInRun(colabTouched);

      if (stopRequestedRef.current) {
        setIsStopping(false);
        setPhase('stopped');
        setRunSummary(
          `Otopilot güvenli şekilde durduruldu. Tamamlanan ${completedStepsCount} adımın tüm sonuçları timeline.json içine kaydedildi.`
        );
        logAction('Otopilot', 'Otopilot kullanıcı tarafından güvenli durduruldu', {
          projectSlug: slug,
          completedStepsCount,
        });
        notifyWarning(
          'Otopilot durduruldu',
          'Mevcut ilerleme timeline.json içine güvenle kaydedildi.'
        );
        return;
      }

      const finalEval = computeWorkflowSteps(buildSnapshot(latestScenesRef.current));
      setPhase('finished');
      if (finalEval.readyForFinalRender && !anyPartialOrErr) {
        setRunSummary(
          'Tüm eksikler, kısa video klipleri ve animasyonlar başarıyla tamamlandı. Proje 1080p Final Render için tamamen hazır!'
        );
        notifySuccess('🎉 Otopilot Tamamlandı — Proje Hazır!', '1080p Final Render’a geçebilirsiniz.');
      } else if (anyPartialOrErr) {
        setRunSummary(
          'Otopilot adımları tamamlandı ancak bazı adımlarda kısmi uyarı veya hata oluştu. Kazanımlarınız kaydedildi; detayları yukarıda görebilirsiniz.'
        );
        notifyWarning('Otopilot kısmen tamamlandı', 'Bazı adımlarda uyarı oluştu; ara ilerleme kaydedildi.');
      } else {
        setRunSummary(
          `Otomatik otopilot adımları bitti.${
            finalEval.audit.counts.critical > 0
              ? ` Manuel inceleme gerektiren ${finalEval.audit.counts.critical} uyarı kaldı.`
              : ''
          }`
        );
        notifySuccess('Otopilot tamamlandı', 'Tüm otomatik görevler işlendi.');
      }

      logAction('Otopilot', 'Otonom Otopilot tamamlandı', {
        projectSlug: slug,
        completedStepsCount,
        readyForFinalRender: finalEval.readyForFinalRender,
        hadErrorsOrPartial: anyPartialOrErr,
      });
    },
    [
      buildSnapshot,
      buildCurrentTimelinePayload,
      burnSubtitles,
      activeSubtitleSegments,
      burnChapterTitles,
      chapterTitles,
      chapterTitleStyle,
      commitScenes,
      onEnsureProjectSlug,
      persistTimelineSnapshot,
      studioFlow,
      totalAudioDuration,
      transcriptSegments,
      updateStepState,
      zoomSpeedPerSec,
    ]
  );

  // Entry flow whenever modal opens
  const startAutopilotFlow = useCallback(
    async (settingsOverride?: EditorSettings) => {
      const activeSettings = settingsOverride ?? editorSettings;
      const plan = computeAutopilotPlan(buildSnapshot(latestScenesRef.current));
      setAlreadyDoneSummaries(plan.alreadyDoneSummaries);
      setColabError(null);
      setGeminiFallbackNotice(false);

      if (plan.tasks.length === 0) {
        setLiveSteps([]);
        setUsedColabInRun(false);
        setHadErrorsOrPartial(false);
        setRunSummary('Projede otopilotun çözmesi gereken hiçbir eksik bulunmuyor!');
        setPhase('finished');
        return;
      }

      setLiveSteps(
        plan.tasks.map((task) => ({
          task,
          status: 'pending',
          detail: `${task.unitLabel} · ${task.engineLabel}`,
        }))
      );

      // Smart Colab / LLM health check ONLY when at least one task needs LLM AND active LLM mode uses Colab
      if (plan.needsLlm && usesColabProvider(activeSettings)) {
        setPhase('checking_colab');
        setColabUrlInput(activeSettings.customLlmBaseUrl || '');
        const rawUrl = (activeSettings.customLlmBaseUrl || '').trim();
        if (!rawUrl) {
          setColabError('Kayıtlı bir Colab sunucu URL adresi bulunamadı.');
          setPhase('needs_colab');
          return;
        }

        const check = await checkColabHealth({
          url: rawUrl,
          model: activeSettings.customLlmModel,
          apiKey: activeSettings.customLlmApiKey,
        });

        if (!check.ok) {
          setColabError(check.error || 'Colab bağlantısı kurulamadı.');
          setPhase('needs_colab');
          return;
        }

        // Colab is alive! Auto-fill model if discovered and missing, then start silently without asking!
        let resolvedSettings = activeSettings;
        if (check.model && !activeSettings.customLlmModel?.trim()) {
          resolvedSettings = {
            ...activeSettings,
            customLlmBaseUrl: check.url || rawUrl,
            customLlmModel: check.model,
          };
          onUpdateSettings(resolvedSettings);
        }
        void runAutopilotPipeline(resolvedSettings, plan);
        return;
      }

      // No LLM steps needed OR user is on Gemini API -> start immediately without touching Colab!
      void runAutopilotPipeline(activeSettings, plan);
    },
    [buildSnapshot, editorSettings, onUpdateSettings, runAutopilotPipeline]
  );

  useEffect(() => {
    if (!open) {
      sessionStartedRef.current = false;
      runIdRef.current += 1;
      stopRequestedRef.current = false;
      return;
    }
    if (sessionStartedRef.current) return;
    sessionStartedRef.current = true;
    void startAutopilotFlow();
  }, [open, startAutopilotFlow]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && phase !== 'running' && phase !== 'checking_colab') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, phase, onClose]);

  const handleConnectColabAndStart = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = colabUrlInput.trim();
    if (!trimmed || isTestingColabInput) return;

    setIsTestingColabInput(true);
    setColabError(null);
    try {
      const check = await checkColabHealth({
        url: trimmed,
        model: editorSettings.customLlmModel,
        apiKey: editorSettings.customLlmApiKey,
      });

      if (!check.ok) {
        setColabError(check.error || 'Colab tüneli yanıt vermedi. URL’yi kontrol edin.');
        return;
      }

      const nextSettings: EditorSettings = {
        ...editorSettings,
        customLlmBaseUrl: check.url || trimmed,
        ...(check.model && !editorSettings.customLlmModel?.trim()
          ? { customLlmModel: check.model }
          : {}),
      };
      onUpdateSettings(nextSettings);
      logAction('Otopilot', `Colab bağlandı ve Otopilot başlatıldı (${nextSettings.customLlmBaseUrl})`, {
        projectSlug: activeSlugRef.current || undefined,
        model: check.model || nextSettings.customLlmModel || undefined,
      });

      const plan = computeAutopilotPlan(buildSnapshot(latestScenesRef.current));
      void runAutopilotPipeline(nextSettings, plan);
    } finally {
      setIsTestingColabInput(false);
    }
  };

  const handleContinueWithGemini = () => {
    setGeminiFallbackNotice(true);
    setColabError(null);
    const tempGeminiSettings: EditorSettings = {
      ...editorSettings,
      llmProvider: 'gemini',
    };
    logAction('Otopilot', 'Colab olmadan Gemini API ile Otopilot başlatıldı', {
      projectSlug: activeSlugRef.current || undefined,
    });
    const plan = computeAutopilotPlan(buildSnapshot(latestScenesRef.current));
    void runAutopilotPipeline(tempGeminiSettings, plan);
  };

  const handleRequestStop = () => {
    if (phase !== 'running' || isStopping) return;
    stopRequestedRef.current = true;
    setIsStopping(true);
    if (isAiBotRunningRef.current && activeSlugRef.current) {
      void stopProjectAiStudioBot(activeSlugRef.current).catch(() => undefined);
    }
  };

  if (!open) return null;

  const llmStepExamples = liveSteps
    .filter((s) => s.task.needsLlm)
    .map((s) => s.task.title.toLowerCase())
    .slice(0, 2)
    .join(', ');

  const canDismiss = phase !== 'running' && phase !== 'checking_colab';
  const isFullyReadyNow =
    phase === 'finished' && currentEvaluation.readyForFinalRender && !hadErrorsOrPartial;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Otonom Otopilot Motoru"
      onClick={() => canDismiss && onClose()}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#0F1520] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#131924] px-5 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
                isFullyReadyNow
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-[#D99B26]/40 bg-[#D99B26]/15 text-[#D99B26]'
              }`}
            >
              {phase === 'running' || phase === 'checking_colab' ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : isFullyReadyNow ? (
                <CheckCircle2 className="h-5 w-5" />
              ) : (
                <Rocket className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold text-[#F1F5F9]">
                  🚀 Otonom Stüdyo Otopilotu
                </h2>
                {projectSlug && (
                  <span className="truncate rounded border border-white/[0.09] bg-[#0B0F17] px-2 py-0.5 font-mono text-[11px] text-[#CBD5E1]">
                    {projectSlug}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                {phase === 'checking_colab'
                  ? 'Sıradaki AI adımları için Colab bağlantısı kontrol ediliyor...'
                  : phase === 'needs_colab'
                    ? 'AI Küratör adımları için bağlantı seçimi gerekiyor.'
                    : phase === 'running'
                      ? 'Sadece gereken adımlar sırayla çalıştırılıyor ve her adımda timeline.json kaydediliyor.'
                      : phase === 'stopped'
                        ? 'İşlem güvenle durduruldu — tüm ara kazanımlar korundu.'
                        : isFullyReadyNow
                          ? 'Tüm otomatik görevler tamamlandı — Final Render’a hazırsınız!'
                          : 'Otopilot turu tamamlandı.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={!canDismiss}
            onClick={onClose}
            aria-label="Otopilot penceresini kapat"
            title={canDismiss ? 'Kapat' : 'Kapatmadan önce Durdur butonuna basın'}
            className="rounded-lg border border-white/[0.08] p-1.5 text-[#94A3B8] transition-colors hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Silent Colab Check Spinner */}
          {phase === 'checking_colab' && (
            <div className="flex items-center gap-3 rounded-xl border border-violet-400/30 bg-violet-500/[0.08] p-4">
              <Loader2 className="h-5 w-5 shrink-0 animate-spin text-violet-300" />
              <div className="text-xs text-violet-100">
                <p className="font-semibold">🟣 Colab tüneli kontrol ediliyor (maks. 4.5 sn)...</p>
                <p className="mt-0.5 text-[11px] text-violet-200/80">
                  Canlıysa soru sormadan otopilot anında başlayacak.
                </p>
              </div>
            </div>
          )}

          {/* Smart Colab Connection Box (only when needsLlm && Colab offline/empty) */}
          {phase === 'needs_colab' && (
            <form
              onSubmit={(e) => void handleConnectColabAndStart(e)}
              className="space-y-3.5 rounded-xl border border-violet-400/40 bg-violet-950/25 p-4"
            >
              <div className="flex items-start gap-2.5">
                <Server className="mt-0.5 h-4 w-4 shrink-0 text-violet-300" />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-violet-100">
                    🟣 Sıradaki otomatik adımlar (
                    {llmStepExamples || 'AI Küratör ile medya ve 2. klip seçimi'}) için Colab
                    bağlantısı gerekiyor.
                  </p>
                  <p className="text-[11px] leading-relaxed text-[#CBD5E1]/90">
                    Google Colab defterindeki yeni Cloudflared tünel adresini yapıştırın veya Colab
                    açmadan doğrudan Gemini API ile devam edin.
                  </p>
                </div>
              </div>

              {colabError && (
                <div className="rounded-lg border border-rose-500/35 bg-rose-950/35 px-3 py-2 text-[11px] text-rose-200">
                  ⚠️ {colabError}
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="autopilot-colab-url"
                  className="block text-[11px] font-medium text-[#CBD5E1]"
                >
                  Colab Cloudflared URL
                </label>
                <input
                  id="autopilot-colab-url"
                  type="text"
                  autoFocus
                  value={colabUrlInput}
                  onChange={(e) => setColabUrlInput(e.target.value)}
                  placeholder="https://xxxx-xxxx.trycloudflare.com"
                  autoComplete="off"
                  className="w-full rounded-lg border border-white/[0.14] bg-[#0B0F17] px-3 py-2 font-mono text-xs text-[#F1F5F9] placeholder-[#475569] focus:border-violet-400/70 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={!colabUrlInput.trim() || isTestingColabInput}
                  className="inline-flex items-center gap-2 rounded-lg bg-violet-500 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isTestingColabInput ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Bağlanıyor...</span>
                    </>
                  ) : (
                    <>
                      <Link2 className="h-3.5 w-3.5" />
                      <span>🔗 Bağlan ve Otopilotu Başlat</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isTestingColabInput}
                  onClick={handleContinueWithGemini}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/12 px-3.5 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <Zap className="h-3.5 w-3.5 text-amber-300" />
                  <span>⚡ Colab Olmadan Gemini API ile Devam Et</span>
                </button>
              </div>
            </form>
          )}

          {/* Temporary Gemini mode badge */}
          {geminiFallbackNotice && phase === 'running' && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
              <Zap className="h-3.5 w-3.5 shrink-0 text-amber-300" />
              <span>Bu otopilot koşusu Colab olmadan Gemini API ile yürütülüyor (Colab ayarlarınız korunur).</span>
            </div>
          )}

          {/* Completion Hero Banner */}
          {phase === 'finished' && (
            <div
              className={`rounded-xl border p-4 ${
                isFullyReadyNow
                  ? 'border-emerald-500/40 bg-emerald-950/25'
                  : 'border-amber-500/35 bg-amber-950/20'
              }`}
            >
              <div className="flex items-start gap-3">
                {isFullyReadyNow ? (
                  <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
                )}
                <div className="space-y-1">
                  <h3
                    className={`font-display text-base font-semibold ${
                      isFullyReadyNow ? 'text-emerald-200' : 'text-amber-100'
                    }`}
                  >
                    {isFullyReadyNow
                      ? '🎉 Proje Hazır!'
                      : hadErrorsOrPartial
                        ? '⚠️ Otopilot Kısmen Tamamlandı'
                        : '✅ Otomatik Görevler Tamamlandı'}
                  </h3>
                  <p className="text-xs leading-relaxed text-[#CBD5E1]">{runSummary}</p>
                </div>
              </div>
            </div>
          )}

          {/* Stopped Banner */}
          {phase === 'stopped' && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-4 text-xs text-amber-100">
              <p className="font-semibold">⏹️ Otopilot Güvenli Durduruldu</p>
              <p className="mt-1 text-[#CBD5E1]">{runSummary}</p>
            </div>
          )}

          {/* Live Step List (Only required tasks) */}
          {liveSteps.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                  Otomatik Görev Akışı ({liveSteps.length} adım)
                </p>
                {phase === 'running' && (
                  <span className="font-mono text-[10px] text-cyan-300">
                    Her adımda timeline.json otomatik kaydedilir
                  </span>
                )}
              </div>

              <div className="space-y-2">
                {liveSteps.map((step, idx) => {
                  const statusBadge =
                    step.status === 'running'
                      ? {
                          label: '⏳ Çalışıyor...',
                          cls: 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200',
                        }
                      : step.status === 'done'
                        ? {
                            label: '✅ Tamamlandı',
                            cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
                          }
                        : step.status === 'skipped'
                          ? {
                              label: '⏭️ Zaten Hazır',
                              cls: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
                            }
                          : step.status === 'partial'
                            ? {
                                label: '⚠️ Kısmi/Hata',
                                cls: 'border-amber-400/45 bg-amber-500/15 text-amber-200',
                              }
                            : {
                                label: '⏸️ Sırada',
                                cls: 'border-white/[0.1] bg-white/[0.04] text-[#94A3B8]',
                              };

                  return (
                    <div
                      key={step.task.id}
                      className={`rounded-lg border p-3 transition-colors ${
                        step.status === 'running'
                          ? 'border-cyan-400/45 bg-cyan-950/20'
                          : step.status === 'done'
                            ? 'border-emerald-500/30 bg-emerald-950/15'
                            : step.status === 'partial'
                              ? 'border-amber-500/35 bg-amber-950/15'
                              : 'border-white/[0.08] bg-[#131924]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] font-mono text-[10px] font-bold text-[#CBD5E1]">
                            {idx + 1}
                          </span>
                          <span className="text-xs font-semibold text-[#F1F5F9]">
                            {step.task.title}
                          </span>
                        </div>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadge.cls}`}
                        >
                          {step.status === 'running' && (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          <span>{statusBadge.label}</span>
                        </span>
                      </div>
                      <p className="mt-1.5 pl-7 text-[11px] leading-relaxed text-[#CBD5E1]/90">
                        {step.detail}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Already-ready compact green summary pills */}
          {alreadyDoneSummaries.length > 0 && (
            <div className="rounded-lg border border-emerald-500/20 bg-emerald-950/10 px-3.5 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-300/90">
                ⏭️ Zaten Hazır Olan Adımlar (Atlandı)
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {alreadyDoneSummaries.map((line, i) => (
                  <span
                    key={i}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] text-emerald-200"
                  >
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                    <span>{line}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Polite Colab Credit Protection Note */}
          {(phase === 'finished' || phase === 'stopped') && usedColabInRun && (
            <div className="rounded-lg border border-sky-400/25 bg-sky-950/20 px-3.5 py-2.5 text-[11px] leading-relaxed text-sky-100">
              💡 <strong>Kredi Koruması:</strong> Colab ile işiniz bittiyse{' '}
              <code className="rounded bg-black/35 px-1.5 py-0.5 font-mono text-[10px] text-sky-200">
                Runtime → Disconnect and delete runtime
              </code>{' '}
              yapmayı unutmayın.
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-white/[0.08] bg-[#131924] px-5 py-3.5">
          {phase === 'running' ? (
            <>
              <span className="text-[11px] text-[#94A3B8]">
                {isStopping
                  ? 'Aktif adım güvenle sonlandırılıyor, mevcut kazanımlar korunuyor...'
                  : 'Otopilot çalışıyor — güvenle bekleyebilir veya durdurabilirsiniz.'}
              </span>
              <button
                type="button"
                disabled={isStopping}
                onClick={handleRequestStop}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/45 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>{isStopping ? 'Durduruluyor...' : '⏹️ Durdur'}</span>
              </button>
            </>
          ) : phase === 'finished' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenRetouchModal();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-fuchsia-400/40 bg-fuchsia-500/12 px-3.5 py-2 text-xs font-semibold text-fuchsia-100 transition-colors hover:bg-fuchsia-500/22"
              >
                <Palette className="h-3.5 w-3.5 text-fuchsia-300" />
                <span>🎨 Görsel &amp; Metin Rötuşları</span>
              </button>

              <div className="flex flex-wrap items-center gap-2">
                {hadErrorsOrPartial && currentEvaluation.autopilotTasks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void startAutopilotFlow()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.14] bg-[#1A2230] px-3 py-2 text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#243044]"
                  >
                    <Play className="h-3.5 w-3.5 text-[#D99B26]" />
                    <span>Kalanları Tekrar Dene</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onProceedToFinalRender();
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#D99B26] px-4 py-2 text-xs font-bold text-[#0B0F17] shadow-sm transition-colors hover:bg-[#E8AF3C]"
                >
                  <span>🎬 1080p Final Render’a Git</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </>
          ) : phase === 'stopped' ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-white/[0.12] bg-[#1A2230] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:text-white"
              >
                Kapat
              </button>
              <button
                type="button"
                onClick={() => void startAutopilotFlow()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#D99B26] px-4 py-2 text-xs font-semibold text-[#0B0F17] hover:bg-[#E8AF3C]"
              >
                <Rocket className="h-3.5 w-3.5" />
                <span>🔄 Kaldığı Yerden Devam Et</span>
              </button>
            </>
          ) : (
            <div className="flex w-full justify-end">
              <button
                type="button"
                disabled={!canDismiss}
                onClick={onClose}
                className="rounded-lg border border-white/[0.12] bg-[#1A2230] px-3.5 py-1.5 text-xs font-medium text-[#CBD5E1] hover:text-white disabled:opacity-40"
              >
                Vazgeç
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

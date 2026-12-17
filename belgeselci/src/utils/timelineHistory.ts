import type {
  ChapterTitleEntry,
  DialogueSubtitleEntry,
  TimelineScene,
  YoutubeCtaPlacement,
} from '../types/editor';

export const MAX_HISTORY_STEPS = 50;

export interface TimelineHistorySnapshot {
  scenes: TimelineScene[];
  chapterTitles: ChapterTitleEntry[];
  selectiveSubtitles: DialogueSubtitleEntry[];
  youtubeCtaPlacements: YoutubeCtaPlacement[];
}

export interface TimelineHistoryState {
  past: TimelineHistorySnapshot[];
  present: TimelineHistorySnapshot | null;
  future: TimelineHistorySnapshot[];
}

export interface TimelineHistoryStepResult {
  state: TimelineHistoryState;
  snapshot: TimelineHistorySnapshot | null;
  changed: boolean;
}

function deepCloneValue<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Fallback to JSON round-trip below if a non-cloneable field ever slips in.
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function cloneTimelineHistorySnapshot(
  snap: TimelineHistorySnapshot,
): TimelineHistorySnapshot {
  return {
    scenes: deepCloneValue(Array.isArray(snap.scenes) ? snap.scenes : []),
    chapterTitles: deepCloneValue(Array.isArray(snap.chapterTitles) ? snap.chapterTitles : []),
    selectiveSubtitles: deepCloneValue(
      Array.isArray(snap.selectiveSubtitles) ? snap.selectiveSubtitles : [],
    ),
    youtubeCtaPlacements: deepCloneValue(
      Array.isArray(snap.youtubeCtaPlacements) ? snap.youtubeCtaPlacements : [],
    ),
  };
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(obj[key])}`).join(',')}}`;
}

export function areHistorySnapshotsEqual(
  a: TimelineHistorySnapshot | null | undefined,
  b: TimelineHistorySnapshot | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return stableSerialize(a) === stableSerialize(b);
}

export function createTimelineHistoryState(
  initialSnapshot?: TimelineHistorySnapshot | null,
): TimelineHistoryState {
  return {
    past: [],
    present: initialSnapshot ? cloneTimelineHistorySnapshot(initialSnapshot) : null,
    future: [],
  };
}

export function resetTimelineHistory(
  presentSnapshot?: TimelineHistorySnapshot | null,
): TimelineHistoryState {
  return createTimelineHistoryState(presentSnapshot);
}

export function pushHistorySnapshot(
  state: TimelineHistoryState,
  nextSnap: TimelineHistorySnapshot,
  maxSteps: number = MAX_HISTORY_STEPS,
): TimelineHistoryState {
  const safeMax = Number.isFinite(maxSteps) && maxSteps >= 1 ? Math.floor(maxSteps) : MAX_HISTORY_STEPS;
  const clonedNext = cloneTimelineHistorySnapshot(nextSnap);

  if (!state.present) {
    return {
      past: [],
      present: clonedNext,
      future: [],
    };
  }

  // Never record duplicate consecutive snapshots.
  if (areHistorySnapshotsEqual(state.present, clonedNext)) {
    return state;
  }

  const nextPast = [...state.past, cloneTimelineHistorySnapshot(state.present)];
  const trimmedPast =
    nextPast.length > safeMax ? nextPast.slice(nextPast.length - safeMax) : nextPast;

  return {
    past: trimmedPast,
    present: clonedNext,
    // Standard editor rule: a new edit invalidates the redo stack.
    future: [],
  };
}

export function canUndo(state: TimelineHistoryState): boolean {
  return state.past.length > 0 && state.present !== null;
}

export function canRedo(state: TimelineHistoryState): boolean {
  return state.future.length > 0 && state.present !== null;
}

export function undoHistory(state: TimelineHistoryState): TimelineHistoryStepResult {
  if (!canUndo(state) || !state.present) {
    return { state, snapshot: null, changed: false };
  }

  const previous = cloneTimelineHistorySnapshot(state.past[state.past.length - 1]);
  const nextPast = state.past.slice(0, -1);
  const nextFuture = [cloneTimelineHistorySnapshot(state.present), ...state.future].slice(
    0,
    MAX_HISTORY_STEPS,
  );

  return {
    state: {
      past: nextPast,
      present: previous,
      future: nextFuture,
    },
    snapshot: cloneTimelineHistorySnapshot(previous),
    changed: true,
  };
}

export function redoHistory(state: TimelineHistoryState): TimelineHistoryStepResult {
  if (!canRedo(state) || !state.present) {
    return { state, snapshot: null, changed: false };
  }

  const next = cloneTimelineHistorySnapshot(state.future[0]);
  const nextFuture = state.future.slice(1);
  const nextPast = [...state.past, cloneTimelineHistorySnapshot(state.present)].slice(
    -MAX_HISTORY_STEPS,
  );

  return {
    state: {
      past: nextPast,
      present: next,
      future: nextFuture,
    },
    snapshot: cloneTimelineHistorySnapshot(next),
    changed: true,
  };
}

export interface ShortcutTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

/**
 * Critical protection: never hijack Ctrl+Z / Ctrl+Y while typing inside text inputs,
 * textareas, select dropdowns, or contentEditable regions.
 */
export function shouldIgnoreUndoRedoShortcut(target: EventTarget | ShortcutTargetLike | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as ShortcutTargetLike;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const rawAttr = el.getAttribute('contenteditable');
    if (rawAttr !== null) {
      const ce = String(rawAttr).toLowerCase();
      if (ce === 'true' || ce === '' || ce === 'plaintext-only') {
        return true;
      }
    }
  }
  if (typeof el.closest === 'function') {
    try {
      if (el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) {
        return true;
      }
    } catch {
      // Ignore DOM selector edge cases in non-browser test stubs.
    }
  }
  return false;
}

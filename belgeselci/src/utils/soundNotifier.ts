/**
 * Zero-dependency Sound & Desktop Notification helper for BelgeselStudyosu_v2 (v5.2.4).
 * Uses embedded PCM->WAV Data-URI via real `<audio>` element (`studioNotify.ts`) so completion
 * alerts stay audible even when the user switches to another browser tab (`document.hidden === true`)
 * where Web Audio (`AudioContext`) is suspended, plus optional browser Desktop Notifications.
 */

import {
  getDesktopNotificationPermission as getRawDesktopPerm,
  installStudioAudioWarmUp,
  playBackgroundChime,
  requestDesktopNotificationPermission,
  showStudioDesktopNotification,
  warmUpStudioAudio,
  type StudioNotifyKind,
} from './studioNotify';

const SOUND_ENABLED_KEY = 'belgesel_sound_notifications_enabled';
const DESKTOP_ENABLED_KEY = 'belgesel_desktop_notifications_enabled';

let sharedAudioCtx: AudioContext | null = null;
const changeListeners = new Set<() => void>();

// Automatically arm silent <audio> warm-up on the user's very first interaction
installStudioAudioWarmUp();

function notifyListeners(): void {
  for (const fn of changeListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeNotificationPrefs(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

export function isSoundNotificationsEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(SOUND_ENABLED_KEY);
    if (raw === null) return true; // default: enabled
    return raw !== 'false' && raw !== '0';
  } catch {
    return true;
  }
}

export function setSoundNotificationsEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(SOUND_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
  if (enabled) {
    warmUpStudioAudio();
  }
  notifyListeners();
}

export function isDesktopNotificationsEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(DESKTOP_ENABLED_KEY);
    if (raw === 'false' || raw === '0') return false;
    if (raw === 'true' || raw === '1') return true;
    // If browser permission is already granted and user didn't explicitly disable it, treat as enabled
    return getRawDesktopPerm() === 'granted';
  } catch {
    return false;
  }
}

export function getDesktopNotificationPermission(): NotificationPermission | 'unsupported' {
  return getRawDesktopPerm();
}

export async function setDesktopNotificationsEnabled(
  enabled: boolean
): Promise<{ enabled: boolean; permission: NotificationPermission | 'unsupported' }> {
  const perm = getDesktopNotificationPermission();
  if (!enabled) {
    try {
      window.localStorage.setItem(DESKTOP_ENABLED_KEY, 'false');
    } catch {
      // ignore
    }
    notifyListeners();
    return { enabled: false, permission: perm };
  }

  if (perm === 'unsupported') {
    return { enabled: false, permission: 'unsupported' };
  }

  const finalPerm =
    perm === 'default' ? await requestDesktopNotificationPermission() : perm;

  const nextEnabled = finalPerm === 'granted';
  try {
    window.localStorage.setItem(DESKTOP_ENABLED_KEY, nextEnabled ? 'true' : 'false');
  } catch {
    // ignore
  }
  notifyListeners();
  return { enabled: nextEnabled, permission: finalPerm };
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctor();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => undefined);
  }
  return sharedAudioCtx;
}

function playToneSequenceFallback(
  notes: Array<{ freq: number; startOffset: number; duration: number; peakGain: number; type?: OscillatorType }>
): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime + 0.015;
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type || 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.startOffset);

      const tStart = now + note.startOffset;
      const tAttack = tStart + Math.min(0.02, note.duration * 0.25);
      const tEnd = tStart + note.duration;

      gain.gain.setValueAtTime(0.0001, tStart);
      gain.gain.linearRampToValueAtTime(note.peakGain, tAttack);
      gain.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(tStart);
      osc.stop(tEnd + 0.02);
    }
  } catch {
    // Ignore autoplay restrictions or audio errors silently
  }
}

function playStudioChime(
  kind: StudioNotifyKind,
  force: boolean,
  fallbackNotes: Array<{ freq: number; startOffset: number; duration: number; peakGain: number; type?: OscillatorType }>
): void {
  if (!force && !isSoundNotificationsEnabled()) return;
  const playedByHtmlAudio = playBackgroundChime(kind);
  if (!playedByHtmlAudio) {
    playToneSequenceFallback(fallbackNotes);
  }
}

function maybeShowDesktopNotification(title: string, body?: string): void {
  if (!isDesktopNotificationsEnabled()) return;
  showStudioDesktopNotification(title, body);
}

/**
 * Gentle ascending studio chime (plays via HTMLAudioElement PCM->WAV so it works in background tabs).
 */
export function playSuccessChime(force = false): void {
  playStudioChime('success', force, [
    { freq: 523.25, startOffset: 0.0, duration: 0.22, peakGain: 0.11, type: 'triangle' },
    { freq: 783.99, startOffset: 0.16, duration: 0.36, peakGain: 0.12, type: 'sine' },
  ]);
}

/**
 * Gentle 2-tone attention chime (E5 -> D5).
 */
export function playWarningChime(force = false): void {
  playStudioChime('warning', force, [
    { freq: 659.25, startOffset: 0.0, duration: 0.16, peakGain: 0.1, type: 'triangle' },
    { freq: 587.33, startOffset: 0.18, duration: 0.22, peakGain: 0.1, type: 'triangle' },
  ]);
}

/**
 * Soft descending 2-note error tone (A4 -> F4).
 */
export function playErrorChime(force = false): void {
  playStudioChime('error', force, [
    { freq: 440.0, startOffset: 0.0, duration: 0.22, peakGain: 0.11, type: 'sine' },
    { freq: 349.23, startOffset: 0.18, duration: 0.34, peakGain: 0.12, type: 'sine' },
  ]);
}

export function notifySuccess(title: string, body?: string): void {
  playSuccessChime(false);
  maybeShowDesktopNotification(`✅ ${title}`, body);
}

export function notifyWarning(title: string, body?: string): void {
  playWarningChime(false);
  maybeShowDesktopNotification(`⚠️ ${title}`, body);
}

export function notifyError(title: string, body?: string): void {
  playErrorChime(false);
  maybeShowDesktopNotification(`❌ ${title}`, body);
}


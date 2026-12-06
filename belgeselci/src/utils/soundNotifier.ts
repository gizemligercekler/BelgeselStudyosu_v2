/**
 * Zero-dependency Web Audio API Sound & Desktop Notification helper for BelgeselStudyosu_v2.
 * Synthesizes three gentle studio chimes without external audio files, and optionally shows
 * browser desktop notifications when the tab is hidden (`document.hidden === true`).
 */

const SOUND_ENABLED_KEY = 'belgesel_sound_notifications_enabled';
const DESKTOP_ENABLED_KEY = 'belgesel_desktop_notifications_enabled';

let sharedAudioCtx: AudioContext | null = null;
const changeListeners = new Set<() => void>();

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
  notifyListeners();
}

export function isDesktopNotificationsEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(DESKTOP_ENABLED_KEY);
    return raw === 'true' || raw === '1'; // default: false
  } catch {
    return false;
  }
}

export function getDesktopNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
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

  let finalPerm: NotificationPermission = perm;
  if (finalPerm === 'default') {
    try {
      finalPerm = await Notification.requestPermission();
    } catch {
      finalPerm = Notification.permission;
    }
  }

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

function playToneSequence(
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

function maybeShowDesktopNotification(title: string, body?: string): void {
  try {
    if (typeof document === 'undefined' || typeof Notification === 'undefined') return;
    if (!isDesktopNotificationsEnabled()) return;
    if (!document.hidden) return;
    if (Notification.permission !== 'granted') return;
    new Notification(title, {
      body: body || undefined,
      silent: true, // Sound is already handled softly by Web Audio API
    });
  } catch {
    // ignore
  }
}

/**
 * Gentle ascending 3-note harmonic studio chime (C5 -> E5 -> G5).
 */
export function playSuccessChime(force = false): void {
  if (!force && !isSoundNotificationsEnabled()) return;
  playToneSequence([
    { freq: 523.25, startOffset: 0.0, duration: 0.22, peakGain: 0.11, type: 'triangle' }, // C5
    { freq: 659.25, startOffset: 0.11, duration: 0.24, peakGain: 0.11, type: 'triangle' }, // E5
    { freq: 783.99, startOffset: 0.22, duration: 0.36, peakGain: 0.12, type: 'sine' }, // G5
  ]);
}

/**
 * Gentle 2-tone attention chime (E5 -> D5).
 */
export function playWarningChime(force = false): void {
  if (!force && !isSoundNotificationsEnabled()) return;
  playToneSequence([
    { freq: 659.25, startOffset: 0.0, duration: 0.16, peakGain: 0.1, type: 'triangle' }, // E5
    { freq: 587.33, startOffset: 0.18, duration: 0.22, peakGain: 0.1, type: 'triangle' }, // D5
  ]);
}

/**
 * Soft descending 2-note error tone (D4 -> A3).
 */
export function playErrorChime(force = false): void {
  if (!force && !isSoundNotificationsEnabled()) return;
  playToneSequence([
    { freq: 349.23, startOffset: 0.0, duration: 0.22, peakGain: 0.11, type: 'sine' }, // F4
    { freq: 261.63, startOffset: 0.18, duration: 0.34, peakGain: 0.12, type: 'sine' }, // C4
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

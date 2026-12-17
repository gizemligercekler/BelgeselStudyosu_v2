/**
 * Belgesel Stüdyosu v5.2.4 — Arka Sekmede Kesin Çalışan Ses Uyarısı + Masaüstü Bildirimi
 *
 * Chrome/Edge başka bir tarayıcı sekmesine geçildiğinde (`document.hidden === true`)
 * Web Audio (`AudioContext`) zamanlayıcısını uyutur. Bu modül saf 16-bit PCM -> WAV
 * Data-URI üreterek gerçek `<audio>` elementi üzerinden çalar (arka sekmede de kesintisiz
 * duyulur) ve tarayıcı `Notification` API üzerinden masaüstü bildirimi gönderir.
 */

export type StudioNotifyKind = 'success' | 'warning' | 'error';

const WAV_SAMPLE_RATE = 22050;
const CHIME_CACHE = new Map<StudioNotifyKind | 'silent', string>();
let sharedAudioEl: HTMLAudioElement | null = null;
let audioWarmedUp = false;
let warmUpInstalled = false;

interface ChimeNote {
  freqHz: number;
  startSec: number;
  durationSec: number;
  amplitude: number;
}

const CHIME_PATTERNS: Record<StudioNotifyKind, ChimeNote[]> = {
  // Pleasant 2-note ascending studio bell (C5 -> G5)
  success: [
    { freqHz: 523.25, startSec: 0.0, durationSec: 0.24, amplitude: 0.44 },
    { freqHz: 783.99, startSec: 0.16, durationSec: 0.36, amplitude: 0.48 },
  ],
  // Warm 2-note amber chime (E5 -> D5)
  warning: [
    { freqHz: 659.25, startSec: 0.0, durationSec: 0.22, amplitude: 0.40 },
    { freqHz: 587.33, startSec: 0.18, durationSec: 0.30, amplitude: 0.38 },
  ],
  // Soft 2-note descending alert (A4 -> F4)
  error: [
    { freqHz: 440.0, startSec: 0.0, durationSec: 0.22, amplitude: 0.42 },
    { freqHz: 349.23, startSec: 0.19, durationSec: 0.34, amplitude: 0.44 },
  ],
};

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Generates a valid 16-bit mono PCM WAV Data-URI (`data:audio/wav;base64,...`)
 * containing a pleasant 2-note chime (or 20ms silent buffer for warm-up).
 * 100% deterministic, zero external assets, works in both browser and Node.
 */
export function generateChimeWavDataUri(kind: StudioNotifyKind | 'silent'): string {
  const cached = CHIME_CACHE.get(kind);
  if (cached) return cached;

  const totalSec = kind === 'silent' ? 0.025 : 0.58;
  const numSamples = Math.max(1, Math.floor(WAV_SAMPLE_RATE * totalSec));
  const dataSize = numSamples * 2; // 16-bit mono
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  // RIFF/WAVE PCM header (44 bytes)
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, WAV_SAMPLE_RATE, true);
  view.setUint32(28, WAV_SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  if (kind !== 'silent') {
    const notes = CHIME_PATTERNS[kind];
    for (let s = 0; s < numSamples; s += 1) {
      const t = s / WAV_SAMPLE_RATE;
      let sample = 0;
      for (const note of notes) {
        const dt = t - note.startSec;
        if (dt < 0 || dt > note.durationSec) continue;
        // Soft 10ms attack + smooth exponential decay
        const attack = Math.min(1, dt / 0.012);
        const decay = Math.exp((-dt / note.durationSec) * 4.2);
        const tailFade = dt > note.durationSec - 0.025 ? (note.durationSec - dt) / 0.025 : 1;
        const env = Math.max(0, attack * decay * tailFade);
        // Fundamental sine + gentle 2nd harmonic warmth
        const wave =
          Math.sin(2 * Math.PI * note.freqHz * dt) * 0.82 +
          Math.sin(2 * Math.PI * note.freqHz * 2 * dt) * 0.18;
        sample += wave * note.amplitude * env;
      }
      const clamped = Math.max(-0.98, Math.min(0.98, sample));
      view.setInt16(44 + s * 2, Math.round(clamped * 32767), true);
    }
  }

  const uri = `data:audio/wav;base64,${encodeBytesToBase64(new Uint8Array(buffer))}`;
  CHIME_CACHE.set(kind, uri);
  return uri;
}

function getOrCreateSharedAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!sharedAudioEl) {
    sharedAudioEl = new Audio();
    sharedAudioEl.preload = 'auto';
  }
  return sharedAudioEl;
}

/**
 * Unlocks `<audio>` playback silently on the user's first click/keydown so later
 * background-tab completion alerts (`document.hidden === true`) play reliably.
 */
export function warmUpStudioAudio(): void {
  if (audioWarmedUp) return;
  const el = getOrCreateSharedAudio();
  if (!el) return;
  try {
    el.src = generateChimeWavDataUri('silent');
    el.volume = 0.001;
    const p = el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        audioWarmedUp = true;
        try {
          el.pause();
          el.currentTime = 0;
        } catch {
          // ignore
        }
      }).catch(() => {
        // Browser may still require a direct user gesture; will retry on next gesture
      });
    } else {
      audioWarmedUp = true;
    }
  } catch {
    // ignore
  }
}

export function installStudioAudioWarmUp(): void {
  if (warmUpInstalled || typeof window === 'undefined') return;
  warmUpInstalled = true;
  const onFirstGesture = () => {
    warmUpStudioAudio();
    if (audioWarmedUp) {
      window.removeEventListener('pointerdown', onFirstGesture, true);
      window.removeEventListener('keydown', onFirstGesture, true);
    }
  };
  window.addEventListener('pointerdown', onFirstGesture, { capture: true, passive: true });
  window.addEventListener('keydown', onFirstGesture, { capture: true, passive: true });
}

/**
 * Plays the embedded PCM->WAV chime through an `<audio>` element so it remains
 * audible even when the tab is hidden (`document.hidden === true`) and Web Audio is suspended.
 */
export function playBackgroundChime(kind: StudioNotifyKind, volume = 0.72): boolean {
  const el = getOrCreateSharedAudio();
  if (!el) return false;
  try {
    el.pause();
    el.src = generateChimeWavDataUri(kind);
    el.currentTime = 0;
    el.volume = Math.max(0.05, Math.min(1, volume));
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        // Autoplay restriction fallback handled silently
      });
    }
    return true;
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

export async function requestDesktopNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function showStudioDesktopNotification(
  title: string,
  body?: string,
  options?: { forceWhenVisible?: boolean; tag?: string }
): boolean {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return false;
  if (Notification.permission !== 'granted') return false;
  const isHidden = typeof document !== 'undefined' && document.hidden === true;
  if (!isHidden && options?.forceWhenVisible !== true) return false;
  try {
    const n = new Notification(title, {
      body: body || '',
      tag: options?.tag || 'belgesel-studyosu-notify',
      silent: false,
    });
    n.onclick = () => {
      try {
        window.focus();
        n.close();
      } catch {
        // ignore
      }
    };
    return true;
  } catch {
    return false;
  }
}

export function isStudioAudioWarmedUp(): boolean {
  return audioWarmedUp;
}

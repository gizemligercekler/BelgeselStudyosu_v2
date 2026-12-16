/**
 * v5.1.5: Unconditionally force-mute HTML5 <video> elements in all studio previews
 * so embedded stock_video, ai_video, and motion_graphic audio tracks never play
 * (matching final render 1:1 — only narration <audio>, BGM, and SFX produce sound).
 */
export interface MuteableVideoLike {
  muted: boolean;
  defaultMuted: boolean;
  volume: number;
}

export function forceMuteVideoElement(el: MuteableVideoLike | null | undefined): void {
  if (!el) return;
  el.muted = true;
  el.defaultMuted = true;
  el.volume = 0;
}

export function handleForceMuteVideoEvent(e: { currentTarget: HTMLVideoElement }): void {
  forceMuteVideoElement(e.currentTarget);
}

/**
 * Pure viewport-aware popover position calculator (v5.2.2).
 *
 * Keeps portaled `position: fixed` popovers completely visible inside the viewport:
 * - Prefers opening below the trigger (`placement: 'bottom'`) when there is enough room.
 * - Automatically flips above the trigger (`placement: 'top'`) near the bottom edge
 *   (e.g., player dock or bottom timeline cards).
 * - Clamps horizontal `left` strictly inside `[margin, viewportWidth - width - margin]`.
 */

export interface ViewportAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width?: number;
  height?: number;
}

export interface ComputeViewportPopoverPositionParams {
  anchorRect: ViewportAnchorRect;
  popoverWidth: number;
  popoverMaxHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  margin?: number;
  align?: 'left' | 'right';
}

export interface ViewportPopoverPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

const MIN_POPOVER_MAX_HEIGHT = 180;
const PREFERRED_BELOW_THRESHOLD = 340;

export function computeViewportPopoverPosition(
  params: ComputeViewportPopoverPositionParams
): ViewportPopoverPosition {
  const {
    anchorRect,
    popoverWidth,
    popoverMaxHeight,
    viewportWidth,
    viewportHeight,
    gap = 8,
    margin = 12,
    align = 'left',
  } = params;

  const safeGap = Number.isFinite(gap) ? Math.max(0, gap) : 8;
  const safeMargin = Number.isFinite(margin) ? Math.max(0, margin) : 12;
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1024;
  const safeVh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 768;
  const safePopoverMaxHeight =
    Number.isFinite(popoverMaxHeight) && popoverMaxHeight > 0 ? popoverMaxHeight : 480;
  const safePopoverWidth =
    Number.isFinite(popoverWidth) && popoverWidth > 0 ? popoverWidth : 360;

  // Never wider than the viewport minus horizontal margins
  const maxAllowedWidth = Math.max(1, safeVw - safeMargin * 2);
  const resolvedWidth = Math.round(Math.min(safePopoverWidth, maxAllowedWidth));

  // Horizontal clamp: strictly inside [margin, viewportWidth - resolvedWidth - margin]
  const rawLeft =
    align === 'right' ? anchorRect.right - resolvedWidth : anchorRect.left;
  const maxLeft = Math.max(safeMargin, safeVw - resolvedWidth - safeMargin);
  const left = Math.round(Math.max(safeMargin, Math.min(rawLeft, maxLeft)));

  // Vertical space above and below anchor
  const spaceBelow = Math.max(0, safeVh - anchorRect.bottom - safeGap);
  const spaceAbove = Math.max(0, anchorRect.top - safeGap);
  const minPreferredBelow = Math.min(PREFERRED_BELOW_THRESHOLD, safePopoverMaxHeight);

  const openBelow = spaceBelow >= minPreferredBelow || spaceBelow >= spaceAbove;

  if (openBelow) {
    const maxHeight = Math.round(
      Math.max(MIN_POPOVER_MAX_HEIGHT, Math.min(safePopoverMaxHeight, spaceBelow - safeMargin))
    );
    const top = Math.round(anchorRect.bottom + safeGap);
    return {
      top,
      left,
      width: resolvedWidth,
      maxHeight,
      placement: 'bottom',
    };
  }

  const maxHeight = Math.round(
    Math.max(MIN_POPOVER_MAX_HEIGHT, Math.min(safePopoverMaxHeight, spaceAbove - safeMargin))
  );
  const top = Math.round(Math.max(safeMargin, anchorRect.top - safeGap - maxHeight));
  return {
    top,
    left,
    width: resolvedWidth,
    maxHeight,
    placement: 'top',
  };
}

'use strict';

// Screenshot sizing and coordinate mapping.
//
// Vision models downscale large images, and the points they return are positions
// in the image they actually saw. So we resize the screenshot ourselves to a size
// every model accepts unchanged, then map the model's points back to screen
// points (macOS uses points, which on Retina screens are half the pixels).

const MAX_EDGE = 1568;
const MAX_TOKENS = 1568;

// Python-style round: halves go to the even neighbour.
function roundHalfEven(n) {
  const f = Math.floor(n);
  const diff = n - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

function fits(w, h, maxEdge, maxTokens) {
  return (
    Math.ceil(w / 28) * 28 <= maxEdge &&
    Math.ceil(h / 28) * 28 <= maxEdge &&
    Math.ceil(w / 28) * Math.ceil(h / 28) <= maxTokens
  );
}

/** The largest aspect-preserving size that a vision model takes without resizing. */
function resizedSize(width, height, maxEdge = MAX_EDGE, maxTokens = MAX_TOKENS) {
  if (fits(width, height, maxEdge, maxTokens)) return { width, height };
  if (height > width) {
    const r = resizedSize(height, width, maxEdge, maxTokens);
    return { width: r.height, height: r.width };
  }
  const aspect = width / height;
  let lo = 1;
  let hi = width;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, Math.max(roundHalfEven(mid / aspect), 1), maxEdge, maxTokens)) lo = mid;
    else hi = mid;
  }
  return { width: lo, height: Math.max(roundHalfEven(lo / aspect), 1) };
}

/**
 * Map a point in the screenshot to a screen point.
 * @param {{width:number,height:number}} image size of the image the model saw
 * @param {{width:number,height:number}} screen main display size in points
 */
function imageToScreen(x, y, image, screen) {
  const cx = Math.min(Math.max(Number(x) || 0, 0), image.width - 1);
  const cy = Math.min(Math.max(Number(y) || 0, 0), image.height - 1);
  return {
    x: Math.round((cx * screen.width) / image.width),
    y: Math.round((cy * screen.height) / image.height),
  };
}

module.exports = { resizedSize, imageToScreen, roundHalfEven };

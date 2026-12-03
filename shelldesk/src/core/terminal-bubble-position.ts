export type TerminalBubbleCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface TerminalBubbleBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TerminalBubblePoint {
  x: number;
  y: number;
}

const BUBBLE_DIAMETER = 44;
const EDGE_INSET = 20;
const BUBBLE_CENTER_INSET = EDGE_INSET + BUBBLE_DIAMETER / 2;

export function getTerminalBubblePosition(
  corner: TerminalBubbleCorner,
  bounds: TerminalBubbleBounds,
): TerminalBubblePoint {
  const insetX = Math.min(BUBBLE_CENTER_INSET, bounds.width / 2);
  const insetY = Math.min(BUBBLE_CENTER_INSET, bounds.height / 2);
  const isLeft = corner.endsWith("left");
  const isTop = corner.startsWith("top");

  return {
    x: bounds.left + (isLeft ? insetX : bounds.width - insetX),
    y: bounds.top + (isTop ? insetY : bounds.height - insetY),
  };
}

/** Moves a resting bubble below a native obstruction in the window's top-left corner. */
export function clearTopLeftObstruction(
  point: TerminalBubblePoint,
  size: { width: number; height: number },
): TerminalBubblePoint {
  const radius = BUBBLE_DIAMETER / 2;
  if (point.x - radius >= size.width || point.y - radius >= size.height) return point;
  return { x: point.x, y: size.height + radius };
}

export function nearestTerminalBubbleCorner(
  point: TerminalBubblePoint,
  bounds: TerminalBubbleBounds,
): TerminalBubbleCorner {
  const corners: TerminalBubbleCorner[] = ["top-left", "top-right", "bottom-left", "bottom-right"];
  return corners.reduce((nearest, corner) => {
    const nearestPosition = getTerminalBubblePosition(nearest, bounds);
    const candidatePosition = getTerminalBubblePosition(corner, bounds);
    const nearestDistance = distanceSquared(point, nearestPosition);
    const candidateDistance = distanceSquared(point, candidatePosition);
    return candidateDistance < nearestDistance ? corner : nearest;
  });
}

function distanceSquared(first: TerminalBubblePoint, second: TerminalBubblePoint): number {
  const dx = first.x - second.x;
  const dy = first.y - second.y;
  return dx * dx + dy * dy;
}

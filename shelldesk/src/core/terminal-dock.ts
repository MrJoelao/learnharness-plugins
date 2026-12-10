export type TerminalDock =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export interface TerminalDockBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TerminalDockSize {
  width: number;
  height: number;
}

export interface TerminalDockPoint {
  x: number;
  y: number;
}

export const TERMINAL_DOCKS: readonly TerminalDock[] = [
  "top-left",
  "top-center",
  "top-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
];

const EDGE_INSET = 24;
const PILL_WIDTH = 280;
const PILL_HEIGHT = 44;
const PANEL_WIDTH = 640;
const PANEL_HEIGHT = 400;

function fit(max: number, available: number): number {
  return Math.max(0, Math.min(max, available - EDGE_INSET * 2));
}

/** Collapsed pill size, shrunk when the workspace is narrow. */
export function terminalPillSize(bounds: TerminalDockBounds): TerminalDockSize {
  return { width: fit(PILL_WIDTH, bounds.width), height: PILL_HEIGHT };
}

/** Expanded floating window size inside the workspace. */
export function terminalPanelSize(bounds: TerminalDockBounds): TerminalDockSize {
  return { width: fit(PANEL_WIDTH, bounds.width), height: fit(PANEL_HEIGHT, bounds.height) };
}

/**
 * Top-left corner of an element of `size` resting in `dock`. The element hugs
 * the dock's edges, so a pill and a panel docked together share them and the
 * panel grows toward the middle of the workspace.
 */
export function getTerminalDockOrigin(
  dock: TerminalDock,
  bounds: TerminalDockBounds,
  size: TerminalDockSize,
): TerminalDockPoint {
  const left = bounds.left + EDGE_INSET;
  const centerX = bounds.left + (bounds.width - size.width) / 2;
  const right = bounds.left + bounds.width - size.width - EDGE_INSET;
  const top = bounds.top + EDGE_INSET;
  const bottom = bounds.top + bounds.height - size.height - EDGE_INSET;
  switch (dock) {
    case "top-left":
      return { x: left, y: top };
    case "top-center":
      return { x: centerX, y: top };
    case "top-right":
      return { x: right, y: top };
    case "bottom-left":
      return { x: left, y: bottom };
    case "bottom-center":
      return { x: centerX, y: bottom };
    case "bottom-right":
      return { x: right, y: bottom };
  }
}

/** Dock whose resting centre is closest to the dragged element's centre. */
export function nearestTerminalDock(
  center: TerminalDockPoint,
  bounds: TerminalDockBounds,
  size: TerminalDockSize,
): TerminalDock {
  let best: TerminalDock = "bottom-center";
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const dock of TERMINAL_DOCKS) {
    const origin = getTerminalDockOrigin(dock, bounds, size);
    const dx = center.x - (origin.x + size.width / 2);
    const dy = center.y - (origin.y + size.height / 2);
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      best = dock;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Terminal launcher: the collapsed pill shown while no terminal session is
 * open (after an error or a cancelled container choice). It sits where the
 * terminal pill rests, so opening the terminal does not move anything.
 */

const ICON_TERMINAL = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`;

export interface TerminalLauncherHandle {
  dispose(): void;
}

export function mountTerminalLauncher(
  workspaceRoot: HTMLElement,
  onOpen: () => void,
  signal: AbortSignal,
): TerminalLauncherHandle {
  const portal = document.createElement("div");
  portal.className = "lh-root slp-terminal-portal";

  const pill = document.createElement("button");
  pill.type = "button";
  pill.className = "slp-terminal-panel slp-terminal-launcher lh-no-drag";
  pill.setAttribute("data-state", "pill");
  pill.innerHTML = `<span class="slp-tp-toolbar"><span class="slp-tp-title">${ICON_TERMINAL}<span class="slp-tp-target">Apri terminale</span></span></span>`;
  portal.appendChild(pill);
  document.body.appendChild(portal);

  const syncBounds = (): void => {
    const bounds = workspaceRoot.getBoundingClientRect();
    portal.style.setProperty("--slp-workspace-width", `${bounds.width}px`);
    portal.style.setProperty("--slp-workspace-center-x", `${bounds.left + bounds.width / 2}px`);
  };
  syncBounds();
  const observer = new ResizeObserver(syncBounds);
  observer.observe(workspaceRoot);
  const listeners = new AbortController();
  window.addEventListener("resize", syncBounds, { signal: listeners.signal });
  pill.addEventListener("click", () => onOpen(), { signal: listeners.signal });

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    listeners.abort();
    signal.removeEventListener("abort", dispose);
    portal.remove();
  };
  signal.addEventListener("abort", dispose, { once: true });
  return { dispose };
}

/**
 * Terminal Panel – floating Copilot-style panel with 4 states.
 *
 * states: pill, expanded, fullscreen, minimized bubble
 *
 * Design decisions:
 * - xterm.js instance is NEVER destroyed when transitioning states.
 *   The DOM node is kept alive; only CSS transform/size changes.
 * - Transitions mirror the os-simulator Copilot pill: spring-like
 *   cubic-bezier, shared root element, overlay layering.
 * - node-pty backend streams via plugin-message (ctx.onNotification).
 * - FitAddon resizes xterm after every layout transition ends.
 * - prefers-reduced-motion: transitions collapse to instant cuts.
 */

import type { PluginFrontendContext, PluginNotification } from "learnharness-plugin-api";
import type { ActiveConnection } from "../../types/connection.ts";
import { createTerminalEpisodeStore, type TerminalEpisode } from "../../core/terminal-episodes.ts";
import type {
  SessionId,
  PanelState,
  TermDataPayload,
  TermStatusPayload,
  AttachSessionResult,
} from "../../types/terminal.ts";
import { TOPIC_TERM_DATA, TOPIC_TERM_STATUS } from "../../types/terminal.ts";
import { createSessionFeed } from "../../core/terminal-reattach.ts";
import { canHandleEscape, nextEscapePanelState } from "../../core/terminal-panel-state.ts";
import { validateInsertableCommand } from "../../core/assistant-actions.ts";
import { terminalTargetKey, type TerminalTarget } from "../../core/terminal-target.ts";
import {
  getTerminalDockOrigin,
  nearestTerminalDock,
  terminalPanelSize,
  terminalPillSize,
  type TerminalDock,
} from "../../core/terminal-dock.ts";
import {
  clearTopLeftObstruction,
  getTerminalBubblePosition,
  nearestTerminalBubbleCorner,
  type TerminalBubbleCorner,
  type TerminalBubblePoint,
} from "../../core/terminal-bubble-position.ts";
import type { TerminalPanelSettings } from "../../core/terminal-panel-settings.ts";

/* ------------------------------------------------------------------ */
/* Lazy xterm imports (browser-only, bundled by esbuild)               */
/* ------------------------------------------------------------------ */

type XTerminal = import("xterm").Terminal;
type FitAddon = import("@xterm/addon-fit").FitAddon;

/* ------------------------------------------------------------------ */
/* Icons                                                                */
/* ------------------------------------------------------------------ */

const ICON_MINIMIZE = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
const ICON_EXPAND = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>`;
const ICON_RESTORE = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1"/><path d="M4 12V4h8"/></svg>`;
const ICON_CLOSE = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
const ICON_TERMINAL = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`;

/* ------------------------------------------------------------------ */
/* Floating panel component                                             */
/* ------------------------------------------------------------------ */

export interface TerminalPanelHandle {
  /** Show and expand the panel (noop if already visible). */
  open(): void;
  /** Return bounded recent output without exposing the unsubmitted input buffer. */
  getRecentOutput(): string;
  /** Structured command episodes of the active session. */
  getRecentEpisodes(): readonly TerminalEpisode[];
  /** Fires (coalesced) when a command starts or finishes or the session changes. */
  onEpisodesChange(listener: () => void): () => void;
  /** Last working directory reported by the shell, if any. */
  getCwd(): string | null;
  /** Apply persisted terminal preferences without remounting the panel. */
  updateSettings(settings: TerminalPanelSettings): void;
  /** What the live session runs on, or null while it is not connected. */
  getTarget(): TerminalTarget | null;
  /** Type one line into the live session without submitting it, then reveal and focus the terminal.
   * With `expectedTarget`, refuses when the open terminal runs somewhere else. */
  insertText(text: string, expectedTarget: string | null): { ok: boolean; error?: string };
  /** Tear down the panel UI, optionally closing the backend PTY session. */
  dispose(closeSession?: boolean): void;
}

export function mountTerminalPanel(
  workspaceRoot: HTMLElement,
  ctx: PluginFrontendContext,
  connection: ActiveConnection,
  signal: AbortSignal,
  /** Optional container ID for Docker sessions. */
  containerId?: string,
  /** Called when auto-hide removes the terminal launcher. */
  onAutoHide?: () => void,
  initialSettings: TerminalPanelSettings = { autoHideSeconds: 0, escapeBehavior: "terminal" },
  existingSessionId?: SessionId,
  workspaceId?: string,
): TerminalPanelHandle {
  const reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------------------------------------------------------- */
  /* Session state                                                      */
  /* ---------------------------------------------------------------- */
  let sessionId: SessionId | null = null;
  let sessionStatus: SessionStatus = "starting";
  let panelState: PanelState = "pill";
  let disposed = false;
  let closeRequested = false;
  let terminalHasFocus = false;
  let lastEscapeAt = Number.NEGATIVE_INFINITY;
  let xtermInstance: XTerminal | null = null;
  let fitAddonInstance: FitAddon | null = null;
  let panelTransitionTimer: ReturnType<typeof setTimeout> | null = null;
  let panelTransitionEnd: ((event: TransitionEvent) => void) | null = null;
  let fullscreenAnimationEnd: ((event: AnimationEvent) => void) | null = null;
  let panelTransitioning = false;
  let autoHideTimer: ReturnType<typeof setTimeout> | null = null;
  let panelSettings = initialSettings;

  /* ---------------------------------------------------------------- */
  /* Root panel element                                                 */
  /* ---------------------------------------------------------------- */
  const panel = document.createElement("div");
  panel.className = "slp-terminal-panel";
  panel.setAttribute("data-state", "pill");
  panel.setAttribute("aria-label", "Terminal panel");
  const portal = document.createElement("div");
  portal.className = "lh-root slp-terminal-portal";
  document.body.appendChild(portal);

  const syncWorkspaceBounds = (): void => {
    const bounds = workspaceRoot.getBoundingClientRect();
    portal.style.setProperty("--slp-workspace-top", `${bounds.top}px`);
    portal.style.setProperty("--slp-workspace-left", `${bounds.left}px`);
    portal.style.setProperty("--slp-workspace-width", `${bounds.width}px`);
    portal.style.setProperty("--slp-workspace-height", `${bounds.height}px`);
    portal.style.setProperty("--slp-workspace-center-x", `${bounds.left + bounds.width / 2}px`);
  };
  const syncWorkspaceLayout = (): void => {
    syncWorkspaceBounds();
    if (!isDraggingBubble) updateBubblePosition();
    if ((panelState === "pill" && !isDraggingPill) || (panelState === "expanded" && !isDragging && !expandedMoved)) {
      pinToDock(false);
    }
  };
  syncWorkspaceBounds();
  const workspaceObserver = new ResizeObserver(syncWorkspaceLayout);
  workspaceObserver.observe(workspaceRoot);
  window.addEventListener("resize", syncWorkspaceLayout, { signal });

  // Drag handle (panel is draggable when expanded)
  let isDragging = false;
  let expandedMoved = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let dock: TerminalDock = "bottom-center";
  let pillPointerId: number | null = null;
  let pillPointerStart: TerminalBubblePoint = { x: 0, y: 0 };
  let isDraggingPill = false;
  let pillClickSuppressed = false;
  let bubbleCorner: TerminalBubbleCorner = "bottom-left";
  let isDraggingBubble = false;
  let bubblePointerId: number | null = null;
  let bubblePointerStart: TerminalBubblePoint = { x: 0, y: 0 };
  let bubblePressReady = false;
  let bubblePressCancelled = false;
  let bubbleClickSuppressed = false;
  let bubbleHoldTimer: ReturnType<typeof setTimeout> | null = null;

  /* ---------------------------------------------------------------- */
  /* Toolbar                                                            */
  /* ---------------------------------------------------------------- */
  const toolbar = document.createElement("div");
  toolbar.className = "slp-tp-toolbar lh-no-drag";

  const titleGroup = document.createElement("div");
  titleGroup.className = "slp-tp-title";
  titleGroup.innerHTML = `${ICON_TERMINAL}<span class="slp-tp-target">···</span>`;

  const statusDot = document.createElement("span");
  statusDot.className = "slp-tp-dot slp-tp-dot--starting";

  const btnGroup = document.createElement("div");
  btnGroup.className = "slp-tp-actions lh-no-drag";

  const btnMinimize = makeIconBtn(ICON_MINIMIZE, "Riduci a pillola");
  const btnExpand = makeIconBtn(ICON_EXPAND, "Expand to fullscreen");
  const btnClose = makeIconBtn(ICON_CLOSE, "Minimizza terminale");

  btnGroup.append(btnMinimize, btnExpand, btnClose);
  toolbar.append(titleGroup, statusDot, btnGroup);

  /* ---------------------------------------------------------------- */
  /* xterm.js container                                                 */
  /* ---------------------------------------------------------------- */
  const xtermContainer = document.createElement("div");
  xtermContainer.className = "slp-tp-xterm";

  const minimizedWrapper = document.createElement("div");
  minimizedWrapper.className = "slp-terminal-minimized";
  const bubbleButton = document.createElement("button");
  bubbleButton.type = "button";
  bubbleButton.className = "slp-terminal-bubble lh-no-drag";
  bubbleButton.title = "Clicca per ripristinare, tieni premuto e trascina per spostare";
  bubbleButton.setAttribute("aria-label", "Ripristina terminale. Tieni premuto e trascina per spostare");
  bubbleButton.innerHTML = ICON_TERMINAL;
  bubbleButton.addEventListener("click", (event) => {
    if (bubbleClickSuppressed) {
      bubbleClickSuppressed = false;
      if (event.detail > 0) return;
    }
    setState("expanded");
  }, { signal });
  minimizedWrapper.appendChild(bubbleButton);
  updateBubblePosition();

  /** The corner's resting point, kept clear of the macOS traffic lights. */
  function restingBubblePosition(): { x: number; y: number } {
    const point = getTerminalBubblePosition(bubbleCorner, workspaceRoot.getBoundingClientRect());
    // Same host hooks as the traffic-light rules in styles.css.
    const html = document.documentElement;
    if (html?.dataset.lhPlatform !== "darwin" || !html.classList.contains("lh-electron")) return point;
    if (!document.querySelector('aside.sidebar-motion[aria-hidden="true"]')) return point;
    const css = getComputedStyle(html);
    const zoom = Number.parseFloat(css.getPropertyValue("--lh-zoom")) || 1;
    return clearTopLeftObstruction(point, {
      width: (Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-width")) || 92) / zoom,
      height: (Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-height")) || 60) / zoom,
    });
  }

  function updateBubblePosition(point = restingBubblePosition()): void {
    minimizedWrapper.style.left = `${point.x}px`;
    minimizedWrapper.style.top = `${point.y}px`;
    minimizedWrapper.style.right = "auto";
    minimizedWrapper.style.bottom = "auto";
    portal.style.setProperty("--slp-bubble-x", `${point.x}px`);
    portal.style.setProperty("--slp-bubble-y", `${point.y}px`);
  }

  function clearBubbleHoldTimer(): void {
    if (bubbleHoldTimer === null) return;
    clearTimeout(bubbleHoldTimer);
    bubbleHoldTimer = null;
  }

  bubbleButton.addEventListener("pointerdown", (event) => {
    if (panelState !== "minimized" || event.button !== 0) return;
    bubbleClickSuppressed = false;
    bubblePointerId = event.pointerId;
    bubblePointerStart = { x: event.clientX, y: event.clientY };
    bubblePressReady = false;
    bubblePressCancelled = false;
    bubbleButton.setPointerCapture(event.pointerId);
    bubbleHoldTimer = setTimeout(() => {
      bubblePressReady = true;
      bubbleButton.classList.add("is-press-ready");
      bubbleHoldTimer = null;
    }, 180);
  }, { signal });

  bubbleButton.addEventListener("pointermove", (event) => {
    if (event.pointerId !== bubblePointerId) return;
    const moved = Math.hypot(
      event.clientX - bubblePointerStart.x,
      event.clientY - bubblePointerStart.y,
    );
    if (!bubblePressReady) {
      if (moved > 8) {
        clearBubbleHoldTimer();
        bubblePressCancelled = true;
      }
      return;
    }
    if (moved <= 8) return;
    isDraggingBubble = true;
    minimizedWrapper.classList.add("is-dragging");
    updateBubblePosition({ x: event.clientX, y: event.clientY });
    event.preventDefault();
  }, { signal });

  bubbleButton.addEventListener("pointerup", (event) => {
    if (event.pointerId !== bubblePointerId) return;
    clearBubbleHoldTimer();
    bubbleButton.classList.remove("is-press-ready");
    if (isDraggingBubble) {
      bubbleCorner = nearestTerminalBubbleCorner(
        { x: event.clientX, y: event.clientY },
        workspaceRoot.getBoundingClientRect(),
      );
      updateBubblePosition();
      minimizedWrapper.classList.remove("is-dragging");
      isDraggingBubble = false;
      bubbleClickSuppressed = true;
    } else if (bubblePressCancelled) {
      bubbleClickSuppressed = true;
    }
    bubblePointerId = null;
    bubblePressReady = false;
    bubblePressCancelled = false;
  }, { signal });

  bubbleButton.addEventListener("pointercancel", () => {
    clearBubbleHoldTimer();
    bubbleButton.classList.remove("is-press-ready");
    if (isDraggingBubble) {
      bubbleCorner = nearestTerminalBubbleCorner(
        { x: Number.parseFloat(minimizedWrapper.style.left), y: Number.parseFloat(minimizedWrapper.style.top) },
        workspaceRoot.getBoundingClientRect(),
      );
      minimizedWrapper.classList.remove("is-dragging");
      isDraggingBubble = false;
      updateBubblePosition();
    }
    bubblePointerId = null;
    bubblePressReady = false;
    bubblePressCancelled = false;
  }, { signal });

  /* ---------------------------------------------------------------- */
  /* Compose panel                                                      */
  /* ---------------------------------------------------------------- */
  panel.append(toolbar, xtermContainer);
  portal.appendChild(panel);

  /* ---------------------------------------------------------------- */
  /* xterm.js initialization                                            */
  /* ---------------------------------------------------------------- */
  async function initXterm(): Promise<void> {
    // Dynamic import — bundled by esbuild, not available on Node.
    const { Terminal } = await import("xterm");
    const { FitAddon } = await import("@xterm/addon-fit");

    if (disposed || signal.aborted) return;

    const panelStyles = getComputedStyle(panel);
    const terminalForeground = panelStyles.getPropertyValue("--primary").trim() || panelStyles.color;
    const selectionBackground = panelStyles.getPropertyValue("--accent").trim();

    const term = new Terminal({
      theme: {
        background: "rgba(0, 0, 0, 0)",
        foreground: terminalForeground,
        cursor: terminalForeground,
        selectionBackground,
      },
      fontFamily: "var(--font-mono, 'JetBrains Mono', monospace)",
      fontSize: 13,
      lineHeight: 1.4,
      cursorBlink: true,
      allowTransparency: true,
      scrollback: 5000,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(xtermContainer);
    fit.fit();

    xtermInstance = term;
    fitAddonInstance = fit;

    term.element?.addEventListener("focusin", () => {
      terminalHasFocus = true;
    }, { signal });
    term.element?.addEventListener("focusout", () => {
      terminalHasFocus = false;
    }, { signal });

    term.onData((data: string) => {
      if (!terminalHasFocus || !sessionId || disposed) return;
      sendInput(sessionId, data);
      if (data !== "\u001b") return;
      if (panelSettings.escapeBehavior === "terminal") return;
      const now = performance.now();
      if (!canHandleEscape(now, lastEscapeAt)) return;
      lastEscapeAt = now;
      terminalHasFocus = false;
      term.blur();
      setState("pill");
    });

    // Start session
    await startSession();
  }

  function decodeBase64Utf8(base64: string): string {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  /* ---------------------------------------------------------------- */
  /* Session management                                                 */
  /* ---------------------------------------------------------------- */
  async function startSession(): Promise<void> {
    updateStatus("starting");
    try {
      if (existingSessionId) {
        const attached = await ctx.call<AttachSessionResult>("term-attach-session", { sessionId: existingSessionId })
          .catch((): AttachSessionResult => ({ ok: false }));
        if (disposed || signal.aborted) {
          if (closeRequested) closeBackendSession(existingSessionId);
          return;
        }
        if (attached.ok && attached.session) {
          sessionId = existingSessionId;
          checkEpisodes();
          updateStatus(attached.session.status);
          updateTargetLabel();
          // Replay at the size the output was written for; the panel's own size follows.
          xtermInstance?.resize(attached.session.cols, attached.session.rows);
          if (attached.scrollbackBase64) {
            xtermInstance?.write(decodeBase64Utf8(attached.scrollbackBase64));
          }
          feed.bind(sessionId, attached.seq ?? 0);
          xtermInstance?.write("", fitIfVisible);
          return;
        }
      }

      const result = await ctx.call<{ ok: boolean; sessionId?: SessionId; error?: string }>(
        "term-create-session",
        {
          connectionType: connection.type,
          profileId: connection.profile.id,
          workspaceId,
          containerId: containerId,
          cols: xtermInstance?.cols ?? 80,
          rows: xtermInstance?.rows ?? 24,
        }
      );
      // A panel torn down meanwhile leaves the session for the next mount, unless it was closed.
      if (disposed || signal.aborted) {
        if (closeRequested && result.sessionId) closeBackendSession(result.sessionId);
        return;
      }
      if (!result.ok || !result.sessionId) {
        updateStatus("error");
        xtermInstance?.writeln(`\r\n\x1b[31mError: ${result.error ?? "Unknown error"}\x1b[0m`);
        feed.bind("", 0);
        return;
      }
      sessionId = result.sessionId;
      checkEpisodes();
      updateTargetLabel();
      feed.bind(sessionId, 0);
      fitIfVisible();
    } catch (err) {
      updateStatus("error");
      xtermInstance?.writeln(
        `\r\n\x1b[31mFailed to start session: ${err instanceof Error ? err.message : String(err)}\x1b[0m`
      );
      feed.bind("", 0);
    }
  }

  function sendInput(id: SessionId, data: string): void {
    episodes.get(id).ingestInput(data);
    checkEpisodes();
    void ctx.call("term-input", { sessionId: id, data });
  }

  function fitIfVisible(): void {
    if (panelState === "expanded" || panelState === "fullscreen") fitAndSync();
  }

  function closeBackendSession(id: SessionId): void {
    void ctx.call("term-close-session", { sessionId: id });
  }

  /* ---------------------------------------------------------------- */
  /* Streaming: backend → xterm via plugin-message                     */
  /* ---------------------------------------------------------------- */
  const episodes = createTerminalEpisodeStore();
  const episodeListeners = new Set<() => void>();
  let episodesStamp = "";
  let episodesNotifyQueued = false;
  function checkEpisodes(): void {
    const stamp = sessionId ? `${sessionId}:${episodes.get(sessionId).version()}` : "";
    if (stamp === episodesStamp) return;
    episodesStamp = stamp;
    if (episodesNotifyQueued) return;
    episodesNotifyQueued = true;
    queueMicrotask(() => {
      episodesNotifyQueued = false;
      for (const listener of [...episodeListeners]) listener();
    });
  }
  const feed = createSessionFeed<PluginNotification>((event) => {
    if (event.topic === TOPIC_TERM_DATA) {
      const payload = event.data as TermDataPayload;
      let text: string;
      try {
        text = decodeBase64Utf8(payload.data);
      } catch {
        text = payload.data;
      }
      if (payload.sessionId === sessionId) {
        episodes.get(payload.sessionId).ingestOutput(text);
        checkEpisodes();
      }
      xtermInstance?.write(text);
    } else {
      const payload = event.data as TermStatusPayload;
      updateStatus(payload.status);
      if (payload.status === "closed" || payload.status === "error") {
        const msg =
          payload.status === "error"
            ? `\r\n\x1b[31mSession error: ${payload.errorMessage ?? "unknown"}\x1b[0m`
            : `\r\n\x1b[90m[Session closed]\x1b[0m`;
        xtermInstance?.writeln(msg);
        episodes.delete(payload.sessionId);
        sessionId = null;
        checkEpisodes();
      }
    }
  });
  const unsubscribeNotification = ctx.onNotification((event) => {
    if (event.topic !== TOPIC_TERM_DATA && event.topic !== TOPIC_TERM_STATUS) return;
    const payload = event.data as TermDataPayload | TermStatusPayload;
    feed.receive(payload.sessionId, event, "seq" in payload ? payload.seq : undefined);
  });

  /* ---------------------------------------------------------------- */
  /* Resize observer                                                    */
  /* ---------------------------------------------------------------- */
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  const resizeObserver = new ResizeObserver(() => {
    if (panelState === "pill" || panelState === "minimized") return;
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      fitAndSync();
    }, 60);
  });
  resizeObserver.observe(xtermContainer);

  function fitAndSync(): void {
    if (!fitAddonInstance || !xtermInstance) return;
    try {
      fitAddonInstance.fit();
      xtermInstance.refresh(0, Math.max(0, xtermInstance.rows - 1));
      if (sessionId) {
        void ctx.call("term-resize", {
          sessionId,
          cols: xtermInstance.cols,
          rows: xtermInstance.rows,
        });
      }
    } catch {
      // ignore fit errors during transition
    }
  }

  /* ---------------------------------------------------------------- */
  /* Panel state machine                                                */
  /* ---------------------------------------------------------------- */
  function setState(next: PanelState): void {
    if (panelState === next || panelTransitioning) return;
    if (next === "minimized") {
      minimizePanel();
      return;
    }
    if (panelState === "minimized") {
      restoreFromBubble(next);
      return;
    }
    applyPanelState(next);
  }

  function applyPanelState(next: PanelState): void {
    const enteringFullscreen = next === "fullscreen" && panelState === "expanded";
    if (enteringFullscreen) {
      const from = panel.getBoundingClientRect();
      panel.style.setProperty("--slp-fs-left", `${from.left}px`);
      panel.style.setProperty("--slp-fs-top", `${from.top}px`);
      panel.style.setProperty("--slp-fs-width", `${from.width}px`);
      panel.style.setProperty("--slp-fs-height", `${from.height}px`);
    }
    panelState = next;
    if (!enteringFullscreen || reducedMotion) cancelFullscreenAnimation();
    if (enteringFullscreen && !reducedMotion) {
      fullscreenAnimationEnd = (event) => {
        if (event.target !== panel || event.animationName !== "slp-fullscreen-open") return;
        cancelFullscreenAnimation();
      };
      panel.classList.add("slp-entering-fullscreen");
      panel.addEventListener("animationend", fullscreenAnimationEnd);
    }
    // A dragged position only applies to the floating window; other states use
    // their own CSS anchors, which inline styles would override.
    const docked = next === "pill" || next === "expanded" ? dockOrigin(next) : null;
    if (next !== "expanded") clearDraggedPosition();
    panel.setAttribute("data-state", next);
    if (docked) pinToDock(true, docked);
    updateToolbarButtons();
    xtermContainer.style.display = next === "pill" ? "none" : "flex";
    scheduleFit(next);
  }

  function dockSize(state: PanelState): { width: number; height: number } {
    const bounds = workspaceRoot.getBoundingClientRect();
    return state === "expanded" ? terminalPanelSize(bounds) : terminalPillSize(bounds);
  }

  /**
   * Top-left of the pill or expanded window at the current dock. Read it
   * before changing `data-state`: measuring afterwards would flush styles
   * mid-change and start the transition from the wrong box.
   */
  function dockOrigin(state: PanelState): { x: number; y: number } {
    return getTerminalDockOrigin(dock, workspaceRoot.getBoundingClientRect(), dockSize(state));
  }

  /**
   * Places the pill or the expanded window with fixed coordinates, so both
   * share the dock's edges and morph into each other.
   */
  function pinToDock(animate: boolean, origin = dockOrigin(panelState)): void {
    if (!animate) panel.style.transition = "none";
    panel.style.transform = "none";
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    panel.style.left = `${origin.x}px`;
    panel.style.top = `${origin.y}px`;
    if (!animate) {
      void panel.offsetWidth;
      panel.style.removeProperty("transition");
    }
  }

  function clearDraggedPosition(): void {
    isDragging = false;
    expandedMoved = false;
    for (const prop of ["left", "top", "right", "bottom", "transform", "transition"]) panel.style.removeProperty(prop);
  }

  function minimizePanel(): void {
    cancelFullscreenAnimation();
    panelState = "minimized";
    terminalHasFocus = false;
    xtermInstance?.blur();
    bubbleButton.disabled = true;
    xtermContainer.style.display = "none";
    const panelBounds = panel.getBoundingClientRect();
    // Re-express the current box as a centre point without animating, so the
    // shrink toward the bubble starts exactly where the window is.
    panel.style.transition = "none";
    panel.style.left = `${panelBounds.left + panelBounds.width / 2}px`;
    panel.style.top = `${panelBounds.top + panelBounds.height / 2}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    panel.style.transform = "translate(-50%, -50%)";
    void panel.offsetWidth;
    panel.style.removeProperty("transition");
    panel.setAttribute("data-state", "minimizing");
    void panel.offsetWidth;
    panel.style.removeProperty("left");
    panel.style.removeProperty("top");
    panel.style.removeProperty("right");
    panel.style.removeProperty("bottom");
    panel.style.removeProperty("transform");
    watchPanelTransition(() => {
      panel.setAttribute("data-state", "minimized");
      panel.style.removeProperty("left");
      panel.style.removeProperty("top");
      panel.style.removeProperty("right");
      panel.style.removeProperty("bottom");
      panel.style.removeProperty("transform");
      updateToolbarButtons();
      bubbleButton.disabled = false;
      portal.appendChild(minimizedWrapper);
      scheduleAutoHide();
    });
  }

  function restoreFromBubble(next: PanelState): void {
    clearAutoHideTimer();
    cancelFullscreenAnimation();
    minimizedWrapper.remove();
    panelState = next;
    panel.setAttribute("data-state", "restoring");
    updateToolbarButtons();
    xtermContainer.style.display = next === "pill" ? "none" : "flex";
    void panel.offsetWidth;
    watchPanelTransition(() => {
      updateToolbarButtons();
      if (next !== "pill" && next !== "minimized") fitAndSync();
    });
    const docked = next === "pill" || next === "expanded" ? dockOrigin(next) : null;
    panel.setAttribute("data-state", next);
    if (docked) pinToDock(true, docked);
  }

  function scheduleFit(state: PanelState): void {
    if (state === "pill" || state === "minimized") return;
    setTimeout(fitAndSync, reducedMotion ? 0 : 320);
  }

  function watchPanelTransition(onComplete: () => void): void {
    panelTransitioning = true;
    let completed = false;
    const finish = (): void => {
      if (completed) return;
      completed = true;
      clearPanelTransition();
      onComplete();
    };
    panelTransitionEnd = (event) => {
      if (event.target === panel && event.propertyName === "width") finish();
    };
    panel.addEventListener("transitionend", panelTransitionEnd);
    panelTransitionTimer = setTimeout(finish, reducedMotion ? 0 : 280);
  }

  function cancelFullscreenAnimation(): void {
    if (fullscreenAnimationEnd) panel.removeEventListener("animationend", fullscreenAnimationEnd);
    fullscreenAnimationEnd = null;
    panel.classList.remove("slp-entering-fullscreen");
  }

  function scheduleAutoHide(): void {
    clearAutoHideTimer();
    if (panelSettings.autoHideSeconds <= 0 || !minimizedWrapper.isConnected) return;
    autoHideTimer = setTimeout(() => {
      autoHideTimer = null;
      minimizedWrapper.remove();
      onAutoHide?.();
    }, panelSettings.autoHideSeconds * 1_000);
  }

  function clearAutoHideTimer(): void {
    if (autoHideTimer === null) return;
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }

  function clearPanelTransition(): void {
    if (panelTransitionTimer !== null) clearTimeout(panelTransitionTimer);
    panelTransitionTimer = null;
    if (panelTransitionEnd) panel.removeEventListener("transitionend", panelTransitionEnd);
    panelTransitionEnd = null;
    panelTransitioning = false;
  }

  const handleEscapeKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const target = event.target;
    if (terminalHasFocus || (target instanceof Node && xtermContainer.contains(target))) return;
    if (panelTransitioning) {
      event.preventDefault();
      return;
    }
    const next = nextEscapePanelState(panelState);
    if (!next) return;

    event.preventDefault();
    if (event.repeat) return;
    const now = performance.now();
    if (!canHandleEscape(now, lastEscapeAt)) return;
    lastEscapeAt = now;
    setState(next);
  };
  window.addEventListener("keydown", handleEscapeKeyDown, { signal });

  function updateToolbarButtons(): void {
    switch (panelState) {
      case "pill":
        btnMinimize.style.display = "none";
        btnExpand.style.display = "none";
        btnClose.style.display = "none";
        break;
      case "expanded":
        btnMinimize.style.display = "";
        btnExpand.style.display = "";
        btnClose.style.display = "";
        btnExpand.title = "Expand to fullscreen";
        btnExpand.setAttribute("aria-label", "Expand to fullscreen");
        btnExpand.innerHTML = ICON_EXPAND;
        break;
      case "minimized":
        btnMinimize.style.display = "none";
        btnExpand.style.display = "none";
        btnClose.style.display = "none";
        break;
      case "fullscreen":
        btnMinimize.style.display = "";
        btnExpand.style.display = "";
        btnClose.style.display = "";
        btnExpand.title = "Exit fullscreen";
        btnExpand.setAttribute("aria-label", "Exit fullscreen");
        btnExpand.innerHTML = ICON_RESTORE;
        break;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Button handlers                                                    */
  /* ---------------------------------------------------------------- */
  toolbar.addEventListener("click", (e) => {
    if (pillClickSuppressed) {
      pillClickSuppressed = false;
      return;
    }
    // Clicking the toolbar pill expands it
    if (panelState === "pill" || panelState === "minimized") {
      setState("expanded");
      return;
    }
  });

  btnMinimize.addEventListener("click", (e) => {
    e.stopPropagation();
    setState("pill");
  });

  btnExpand.addEventListener("click", (e) => {
    e.stopPropagation();
    setState(panelState === "fullscreen" ? "expanded" : "fullscreen");
  });

  btnClose.addEventListener("click", (e) => {
    e.stopPropagation();
    setState("minimized");
  });

  /* ---------------------------------------------------------------- */
  /* Drag the pill between its five docks                               */
  /* ---------------------------------------------------------------- */
  let pillHoldTimer: ReturnType<typeof setTimeout> | null = null;
  let pillPressReady = false;

  function resetPillPress(): void {
    if (pillHoldTimer !== null) clearTimeout(pillHoldTimer);
    pillHoldTimer = null;
    pillPressReady = false;
    pillPointerId = null;
    panel.classList.remove("is-press-ready");
  }

  toolbar.addEventListener("pointerdown", (event) => {
    if (panelState !== "pill" || panelTransitioning || event.button !== 0) return;
    pillPointerId = event.pointerId;
    pillPointerStart = { x: event.clientX, y: event.clientY };
    isDraggingPill = false;
    pillPressReady = false;
    pillClickSuppressed = false;
    toolbar.setPointerCapture(event.pointerId);
    pillHoldTimer = setTimeout(() => {
      pillPressReady = true;
      pillHoldTimer = null;
      panel.classList.add("is-press-ready");
    }, 180);
  });

  toolbar.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pillPointerId) return;
    const moved = Math.hypot(event.clientX - pillPointerStart.x, event.clientY - pillPointerStart.y);
    if (!pillPressReady) {
      if (moved > 8) {
        if (pillHoldTimer !== null) clearTimeout(pillHoldTimer);
        pillHoldTimer = null;
        pillClickSuppressed = true;
      }
      return;
    }
    if (!isDraggingPill) {
      if (moved <= 8) return;
      isDraggingPill = true;
      const rect = panel.getBoundingClientRect();
      dragOffsetX = pillPointerStart.x - rect.left;
      dragOffsetY = pillPointerStart.y - rect.top;
      panel.style.transition = "none";
      panel.classList.add("is-dragging");
    }
    const x = Math.min(Math.max(0, event.clientX - dragOffsetX), Math.max(0, window.innerWidth - panel.offsetWidth));
    const y = Math.min(Math.max(0, event.clientY - dragOffsetY), Math.max(0, window.innerHeight - panel.offsetHeight));
    panel.style.transform = "none";
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
    event.preventDefault();
  });

  const endPillDrag = (event: PointerEvent): void => {
    if (event.pointerId !== pillPointerId) return;
    const wasDragging = isDraggingPill;
    isDraggingPill = false;
    resetPillPress();
    if (!wasDragging) return;
    pillClickSuppressed = true;
    panel.classList.remove("is-dragging");
    const rect = panel.getBoundingClientRect();
    dock = nearestTerminalDock(
      { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
      workspaceRoot.getBoundingClientRect(),
      dockSize("pill"),
    );
    panel.style.removeProperty("transition");
    pinToDock(true);
  };
  toolbar.addEventListener("pointerup", endPillDrag);
  toolbar.addEventListener("pointercancel", endPillDrag);

  /* ---------------------------------------------------------------- */
  /* Drag to reposition (expanded state only)                           */
  /* ---------------------------------------------------------------- */
  toolbar.addEventListener("mousedown", (e) => {
    if (panelState !== "expanded") return;
    if ((e.target as HTMLElement).closest(".slp-tp-actions")) return;
    isDragging = true;
    const rect = panel.getBoundingClientRect();
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    panel.style.transition = "none";
    // The expanded state centres the panel with translateX(-50%). Drag works in
    // top-left coordinates, so pin the current visual position and drop the
    // transform; otherwise the panel jumps left by half its width under the cursor.
    panel.style.transform = "none";
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    e.preventDefault();
  });

  document.addEventListener(
    "mousemove",
    (e) => {
      if (!isDragging) return;
      const maxX = Math.max(0, window.innerWidth - panel.offsetWidth);
      const maxY = Math.max(0, window.innerHeight - panel.offsetHeight);
      const x = Math.min(Math.max(0, e.clientX - dragOffsetX), maxX);
      const y = Math.min(Math.max(0, e.clientY - dragOffsetY), maxY);
      panel.style.left = `${x}px`;
      panel.style.top = `${y}px`;
    },
    { signal }
  );

  document.addEventListener(
    "mouseup",
    () => {
      if (!isDragging) return;
      isDragging = false;
      expandedMoved = true;
      panel.style.transition = "";
    },
    { signal }
  );

  /* ---------------------------------------------------------------- */
  /* Status helpers                                                     */
  /* ---------------------------------------------------------------- */
  type SessionStatus = "starting" | "ready" | "closed" | "error";

  function updateStatus(status: SessionStatus): void {
    sessionStatus = status;
    statusDot.className = `slp-tp-dot slp-tp-dot--${status}`;
    statusDot.title =
      status === "ready"
        ? "Connected"
        : status === "starting"
          ? "Connecting…"
          : status === "closed"
            ? "Session closed"
            : "Session error";
  }

  function targetLabel(): string {
    const profile = connection.profile;
    return connection.type === "docker"
      ? `Docker · ${(profile as { displayName: string }).displayName}${containerId ? ` › ${containerId.slice(0, 12)}` : ""}`
      : connection.type === "local"
        ? `Locale · ${profile.displayName}`
        : `SSH · ${(profile as { username: string; host: string }).username}@${(profile as { host: string }).host}`;
  }

  const shellTarget: TerminalTarget = {
    key: terminalTargetKey({ type: connection.type, profileId: connection.profile.id, containerId }),
    label: targetLabel(),
  };

  function updateTargetLabel(): void {
    const element = titleGroup.querySelector(".slp-tp-target") as HTMLElement;
    if (element) element.textContent = shellTarget.label;
  }

  /* ---------------------------------------------------------------- */
  /* Cleanup                                                            */
  /* ---------------------------------------------------------------- */
  function dispose(closeSession = true): void {
    if (disposed) return;
    disposed = true;
    closeRequested = closeSession;
    clearPanelTransition();
    clearAutoHideTimer();
    clearBubbleHoldTimer();
    cancelFullscreenAnimation();

    unsubscribeNotification();
    resizeObserver.disconnect();
    workspaceObserver.disconnect();
    if (resizeTimer) clearTimeout(resizeTimer);

    if (sessionId) {
      if (closeSession) closeBackendSession(sessionId);
      episodes.delete(sessionId);
      sessionId = null;
      checkEpisodes();
    }
    episodeListeners.clear();

    xtermInstance?.dispose();
    xtermInstance = null;
    fitAddonInstance = null;
    portal.remove();
  }

  signal.addEventListener("abort", () => dispose(false), { once: true });

  /* ---------------------------------------------------------------- */
  /* Initialize                                                         */
  /* ---------------------------------------------------------------- */
  updateTargetLabel();
  updateToolbarButtons();

  // Start collapsed as a pill; xterm initializes asynchronously.
  pinToDock(false);
  setState("pill");
  void initXterm();

  return {
    open() {
      if (panelState === "pill" || panelState === "minimized") setState("expanded");
    },
    getRecentOutput() {
      const buffer = xtermInstance?.buffer.active;
      if (!buffer) return "";
      const lines: string[] = [];
      for (let i = Math.max(0, buffer.length - 100); i < buffer.length; i++) {
        const line = buffer.getLine(i);
        if (line) lines.push(line.translateToString(true));
      }
      return lines.join("\n").trim().slice(-4_000);
    },
    getRecentEpisodes() {
      return sessionId ? episodes.get(sessionId).episodes() : [];
    },
    onEpisodesChange(listener) {
      episodeListeners.add(listener);
      return () => episodeListeners.delete(listener);
    },
    getCwd() {
      return sessionId ? episodes.get(sessionId).currentCwd() : null;
    },
    updateSettings(settings) {
      panelSettings = settings;
      scheduleAutoHide();
    },
    getTarget() {
      return !disposed && sessionStatus === "ready" && sessionId ? shellTarget : null;
    },
    insertText(text, expectedTarget) {
      if (disposed || sessionStatus !== "ready" || !sessionId || !xtermInstance) return { ok: false, error: "Il terminale non è connesso." };
      if (expectedTarget && expectedTarget !== shellTarget.key) {
        return { ok: false, error: `Il comando è stato suggerito per un altro terminale, non per ${shellTarget.label}. Copialo se vuoi usarlo qui.` };
      }
      const invalid = validateInsertableCommand(text);
      if (!invalid.ok) return { ok: false, error: invalid.reason };
      // Straight to the session: xterm input is dropped while the chat, not the terminal, has focus.
      sendInput(sessionId, text);
      if (panelState === "pill" || panelState === "minimized") setState("expanded");
      xtermInstance.focus();
      return { ok: true };
    },
    dispose,
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

function makeIconBtn(iconHtml: string, title: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "slp-tp-btn lh-no-drag";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.innerHTML = iconHtml;
  return btn;
}

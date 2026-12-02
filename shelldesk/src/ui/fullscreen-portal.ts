export interface FullscreenPortalHandle {
  setFullscreen(enabled: boolean): void;
  isFullscreen(): boolean;
  dispose(): void;
}

const OPEN_ANIMATION = "slp-surface-fullscreen-open";
const CLOSE_ANIMATION = "slp-surface-fullscreen-close";
const ANIMATION_FALLBACK_MS = 400;

export function mountFullscreenPortal(
  target: HTMLElement,
  fullscreenClass: string,
  signal: AbortSignal,
  onChange?: (enabled: boolean) => void,
): FullscreenPortalHandle {
  let fullscreen = false;
  let closing = false;
  let portal: HTMLElement | null = null;
  let placeholder: Comment | null = null;
  let homeParent: HTMLElement | null = null;
  let boundsObserver: ResizeObserver | null = null;
  let animationEnd: ((event: AnimationEvent) => void) | null = null;
  let animationTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const boundsElement = target.closest<HTMLElement>(".shelldesk-root") ?? target.parentElement ?? target;

  const stopAnimationWatch = (): void => {
    if (animationEnd) target.removeEventListener("animationend", animationEnd);
    animationEnd = null;
    if (animationTimer !== null) clearTimeout(animationTimer);
    animationTimer = null;
  };

  const stopBoundsTracking = (): void => {
    boundsObserver?.disconnect();
    boundsObserver = null;
    window.removeEventListener("resize", syncPortalBounds);
    window.removeEventListener("scroll", syncPortalBounds, true);
  };

  function syncPortalBounds(): void {
    if (!portal) return;
    const rect = boundsElement.getBoundingClientRect();
    portal.style.top = `${rect.top}px`;
    portal.style.left = `${rect.left}px`;
    portal.style.width = `${rect.width}px`;
    portal.style.height = `${rect.height}px`;
  }

  const startBoundsTracking = (): void => {
    syncPortalBounds();
    boundsObserver = new ResizeObserver(syncPortalBounds);
    boundsObserver.observe(boundsElement);
    window.addEventListener("resize", syncPortalBounds);
    window.addEventListener("scroll", syncPortalBounds, true);
  };

  const setRectVariable = (name: string, value: number): void => {
    target.style.setProperty(name, `${value}px`);
  };

  const clearRectVariables = (): void => {
    for (const property of [
      "--slp-fullscreen-start-top",
      "--slp-fullscreen-start-left",
      "--slp-fullscreen-start-width",
      "--slp-fullscreen-start-height",
      "--slp-fullscreen-end-top",
      "--slp-fullscreen-end-left",
      "--slp-fullscreen-end-width",
      "--slp-fullscreen-end-height",
    ]) {
      target.style.removeProperty(property);
    }
  };

  const restoreTarget = (): void => {
    stopAnimationWatch();
    stopBoundsTracking();
    target.classList.remove(fullscreenClass, "slp-entering-fullscreen", "slp-exiting-fullscreen");
    if (placeholder?.parentNode) {
      placeholder.parentNode.insertBefore(target, placeholder);
    } else if (portal?.contains(target)) {
      target.remove();
    }
    placeholder?.remove();
    portal?.remove();
    placeholder = null;
    portal = null;
    homeParent = null;
    clearRectVariables();
  };

  const watchAnimation = (name: string, finish: () => void): void => {
    stopAnimationWatch();
    animationEnd = (event) => {
      if (event.target === target && event.animationName === name) finish();
    };
    target.addEventListener("animationend", animationEnd);
    animationTimer = setTimeout(finish, ANIMATION_FALLBACK_MS);
  };

  const finishOpenAnimation = (): void => {
    stopAnimationWatch();
    target.classList.remove("slp-entering-fullscreen");
  };

  const finishCloseAnimation = (): void => {
    if (!closing) return;
    closing = false;
    fullscreen = false;
    restoreTarget();
    onChange?.(false);
  };

  const setFullscreen = (enabled: boolean): void => {
    if (disposed || fullscreen === enabled || closing) return;

    if (enabled) {
      const targetRect = target.getBoundingClientRect();
      const boundsRect = boundsElement.getBoundingClientRect();
      homeParent = target.parentElement;
      placeholder = document.createComment("shelldesk-fullscreen-placeholder");
      target.parentNode?.insertBefore(placeholder, target);
      portal = document.createElement("div");
      portal.className = "lh-root slp-fullscreen-portal";
      document.body.appendChild(portal);
      portal.appendChild(target);
      startBoundsTracking();

      setRectVariable("--slp-fullscreen-start-top", targetRect.top - boundsRect.top);
      setRectVariable("--slp-fullscreen-start-left", targetRect.left - boundsRect.left);
      setRectVariable("--slp-fullscreen-start-width", targetRect.width);
      setRectVariable("--slp-fullscreen-start-height", targetRect.height);
      target.classList.add(fullscreenClass);
      fullscreen = true;

      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        target.classList.add("slp-entering-fullscreen");
        watchAnimation(OPEN_ANIMATION, finishOpenAnimation);
      }
      onChange?.(true);
      return;
    }

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !homeParent?.isConnected) {
      fullscreen = false;
      restoreTarget();
      onChange?.(false);
      return;
    }

    finishOpenAnimation();
    syncPortalBounds();
    const boundsRect = boundsElement.getBoundingClientRect();
    const endRect = homeParent.getBoundingClientRect();
    setRectVariable("--slp-fullscreen-end-top", endRect.top - boundsRect.top);
    setRectVariable("--slp-fullscreen-end-left", endRect.left - boundsRect.left);
    setRectVariable("--slp-fullscreen-end-width", endRect.width);
    setRectVariable("--slp-fullscreen-end-height", endRect.height);
    closing = true;
    target.classList.add("slp-exiting-fullscreen");
    watchAnimation(CLOSE_ANIMATION, finishCloseAnimation);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !fullscreen || closing) return;
    event.preventDefault();
    setFullscreen(false);
  };
  document.addEventListener("keydown", onKeyDown);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    document.removeEventListener("keydown", onKeyDown);
    const wasFullscreen = fullscreen;
    fullscreen = false;
    closing = false;
    if (portal) restoreTarget();
    else stopAnimationWatch();
    if (wasFullscreen) onChange?.(false);
  };

  signal.addEventListener("abort", dispose, { once: true });
  return { setFullscreen, isFullscreen: () => fullscreen, dispose };
}

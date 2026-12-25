const METER_CELLS = 48;
const METER_TICK_MS = 60;
const DICTATION_BAR_EXIT_MS = 160;

export interface DictationBarElements {
  bar: HTMLElement;
  meter: HTMLElement;
  composerHost: HTMLElement;
}

function silentLevels(): number[] {
  return new Array(METER_CELLS).fill(0);
}

function rmsToMeter(rms: number): number {
  if (!(rms > 0)) return 0;
  return Math.max(0, Math.min(1, (20 * Math.log10(rms) + 50) / 40));
}

/** The recording bar above the composer: a live level meter that fades out when dictation ends. */
export function createDictationBar(elements: DictationBarElements, getLevel: () => number) {
  const { bar, meter, composerHost } = elements;
  let levels = silentLevels();
  let cells: HTMLSpanElement[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let resize: ResizeObserver | undefined;
  let shown = false;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;

  const paint = () => {
    const visible = levels.slice(-cells.length);
    cells.forEach((cell, i) => { cell.style.height = `${2 + Math.round((visible[i] ?? 0) * 14)}px`; });
  };
  const fit = () => {
    const count = Math.max(8, Math.min(METER_CELLS, Math.floor(meter.clientWidth / 4)));
    if (count === cells.length) return;
    cells = Array.from({ length: count }, (_, i) => {
      const cell = document.createElement("span");
      cell.style.setProperty("--i", String(i));
      return cell;
    });
    meter.replaceChildren(...cells);
    paint();
  };
  const startMeter = () => {
    if (timer) return;
    levels = silentLevels();
    resize = new ResizeObserver(fit);
    resize.observe(meter);
    fit();
    timer = setInterval(() => {
      levels = [...levels.slice(1), rmsToMeter(getLevel())];
      paint();
    }, METER_TICK_MS);
  };
  const stopMeter = () => {
    clearInterval(timer);
    timer = undefined;
    resize?.disconnect();
    resize = undefined;
  };
  const showBar = () => {
    bar.classList.remove("is-leaving");
    bar.hidden = false;
    composerHost.classList.add("is-dictating");
    startMeter();
  };
  const hideBar = () => {
    stopMeter();
    bar.classList.add("is-leaving");
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    exitTimer = setTimeout(() => {
      bar.hidden = true;
      bar.classList.remove("is-leaving");
      composerHost.classList.remove("is-dictating");
      cells = [];
      meter.replaceChildren();
    }, reduceMotion ? 0 : DICTATION_BAR_EXIT_MS);
  };

  return {
    setShown(show: boolean): void {
      if (show === shown) return;
      shown = show;
      clearTimeout(exitTimer);
      if (show) showBar();
      else hideBar();
    },
    dispose(): void {
      stopMeter();
      clearTimeout(exitTimer);
    },
  };
}

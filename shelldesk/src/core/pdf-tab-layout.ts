export interface PdfTabLayout {
  width: number;
  gap: number;
  overlap: number;
}

const MIN_TAB_WIDTH = 96;
const MAX_TAB_WIDTH = 220;
const MAX_TAB_GAP = 4;
const MAX_TAB_OVERLAP = 16;

export function calculateTabLayout(availableWidth: number, tabCount: number, activeIndex: number): PdfTabLayout {
  if (tabCount <= 0) return { width: MAX_TAB_WIDTH, gap: 0, overlap: 0 };

  const width = Math.max(0, availableWidth);
  const gap = tabCount === 1
    ? 0
    : Math.min(MAX_TAB_GAP, Math.max(0, (width - tabCount * MAX_TAB_WIDTH) / (tabCount - 1)));
  const fittedWidth = Math.min(MAX_TAB_WIDTH, (width - gap * (tabCount - 1)) / tabCount);
  if (fittedWidth >= MIN_TAB_WIDTH) return { width: fittedWidth, gap, overlap: 0 };

  const overlapSlots = Math.max(0, tabCount - 1 - Number(activeIndex > 0));
  const overlap = overlapSlots === 0
    ? 0
    : Math.min(MAX_TAB_OVERLAP, Math.max(0, (tabCount * MIN_TAB_WIDTH - width) / overlapSlots));
  return { width: MIN_TAB_WIDTH, gap: 0, overlap };
}

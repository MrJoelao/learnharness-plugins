import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { Reply } from "../../core/learning-view.ts";

export type LearningSummary = { text: string; sourceLabel: string; items: string[] };

export interface LearningSummaryOptions {
  ctx: PluginFrontendContext;
  workspaceId: string | undefined;
  isEnabled: () => boolean;
  isDisposed: () => boolean;
  /** Called after every fetch settles, so the context preview can show the new summary. */
  onSettled: () => void;
}

/** Keeps the learner-profile summary fresh; a profile reset drops it and refetches. */
export function createLearningSummary(options: LearningSummaryOptions) {
  const { ctx, workspaceId, isEnabled, isDisposed, onSettled } = options;
  let summary: LearningSummary | undefined;
  let fetchedAt = 0;
  let fetching = false;
  /** Bumped on a profile reset so a fetch that started before it cannot write its stale summary back. */
  let epoch = 0;

  function refresh(minAgeMs: number): void {
    const stale = Date.now() - fetchedAt >= minAgeMs;
    if (workspaceId === undefined || !isEnabled() || fetching || !stale) return;
    fetching = true;
    const startedAt = epoch;
    void ctx.call<Reply<LearningSummary>>("learning-get-summary", { workspaceId })
      .then((result) => {
        if (startedAt === epoch) summary = result.ok ? { text: result.text, sourceLabel: result.sourceLabel, items: result.items } : undefined;
      })
      .catch(() => { if (startedAt === epoch) summary = undefined; })
      .finally(() => {
        fetching = false;
        fetchedAt = Date.now();
        if (isDisposed()) return;
        if (startedAt !== epoch) refresh(0);
        onSettled();
      });
  }

  return {
    refresh,
    current: (): LearningSummary | undefined => summary,
    reset(): void {
      epoch += 1;
      summary = undefined;
      refresh(0);
    },
  };
}

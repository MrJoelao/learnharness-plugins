import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { LearnerProfile } from "../../core/learner-profile.ts";
import type { Reply } from "../../core/learning-view.ts";
import { errorText, liveStatus, pillButton, section, textElement } from "./dom.ts";

const CONFIRM_WINDOW_MS = 4_000;

export function mountProfileSection(ctx: PluginFrontendContext, signal: AbortSignal, workspaceId: string): HTMLElement {
  const { details, body } = section("Profilo di studio", "slp-learn-profile");
  const content = document.createElement("div");
  content.className = "slp-learn-profile-content";
  const status = liveStatus("slp-learn-status");
  let confirmTimer: number | undefined;

  const reset = pillButton("Azzera", () => {
    if (reset.dataset.confirming !== "true") {
      reset.dataset.confirming = "true";
      reset.textContent = "Conferma azzeramento";
      status.textContent = "Premi di nuovo per cancellare il profilo di studio.";
      confirmTimer = window.setTimeout(disarm, CONFIRM_WINDOW_MS);
      return;
    }
    disarm();
    void ctx.call<Reply<object>>("profile-reset", { workspaceId }).then((result) => {
      status.textContent = result.ok ? "Profilo azzerato." : result.error;
      if (result.ok) void load();
    }, (error: unknown) => { status.textContent = errorText(error); });
  }, signal, "slp-learn-pill--danger");

  function disarm(): void {
    window.clearTimeout(confirmTimer);
    delete reset.dataset.confirming;
    reset.textContent = "Azzera";
    if (status.textContent?.startsWith("Premi di nuovo")) status.textContent = "";
  }

  function list(title: string, items: readonly string[]): HTMLElement | null {
    if (items.length === 0) return null;
    const wrap = document.createElement("div");
    wrap.className = "slp-learn-list";
    const ul = document.createElement("ul");
    for (const item of items) ul.append(textElement("li", "", item));
    wrap.append(textElement("h5", "slp-learn-list-title", title), ul);
    return wrap;
  }

  function render(profile: LearnerProfile): void {
    const mastered = profile.concepts.filter((c) => c.level === "mastered").map((c) => c.label);
    const practiced = profile.concepts.filter((c) => c.level === "practiced").map((c) => `${c.label} (${c.passes})`);
    const misconceptions = profile.misconceptions.map((m) => `${m.text}${m.resolved ? " · risolto" : ` · ×${m.count}`}`);
    const labs = profile.labChecks.map((l) => `${l.passed ? "Superata" : "Non superata"} · ${l.title} · ${l.attempts} ${l.attempts === 1 ? "tentativo" : "tentativi"}`);
    const sections = [
      list("Padroneggiati", mastered),
      list("In pratica", practiced),
      list("Fraintendimenti", misconceptions),
      list("Verifiche pratiche", labs),
    ].filter((node): node is HTMLElement => node !== null);
    content.replaceChildren(...(sections.length ? sections : [textElement("p", "slp-learn-empty", "Ancora nessun dato: il profilo si costruisce mentre studi.")]));
  }

  async function load(): Promise<void> {
    try {
      const result = await ctx.call<Reply<{ profile: LearnerProfile }>>("profile-get", { workspaceId });
      if (signal.aborted) return;
      if (result.ok) render(result.profile);
      else status.textContent = result.error;
    } catch (error) {
      if (!signal.aborted) status.textContent = errorText(error);
    }
  }

  details.addEventListener("toggle", () => { if (details.open) void load(); }, { signal });
  signal.addEventListener("abort", () => window.clearTimeout(confirmTimer), { once: true });
  body.append(content, reset, status);
  return details;
}

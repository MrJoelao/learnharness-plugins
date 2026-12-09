import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { Flashcard, FlashcardTrigger } from "../../core/flashcards.ts";
import { buildFlashcardSavePayload, type Reply } from "../../core/learning-view.ts";
import { errorText, liveStatus, pillButton, section, textElement } from "./dom.ts";

export interface FlashcardsPanel {
  element: HTMLElement;
  propose(trigger: FlashcardTrigger): Promise<void>;
}

export function mountFlashcardsPanel(ctx: PluginFrontendContext, signal: AbortSignal, workspaceId: string): FlashcardsPanel {
  const { details, body } = section("Flashcard", "slp-learn-flashcards");
  const topic = document.createElement("input");
  topic.type = "text";
  topic.className = "slp-learn-input";
  topic.placeholder = "Argomento (es. permessi dei file)";
  topic.setAttribute("aria-label", "Argomento delle flashcard");
  topic.maxLength = 120;
  const status = liveStatus("slp-learn-status");
  const draftsHost = document.createElement("div");
  draftsHost.className = "slp-learn-drafts";
  const doneHost = document.createElement("div");
  doneHost.className = "slp-learn-actions";
  let proposing = false;

  const create = pillButton("Crea flashcard", () => {
    const value = topic.value.trim();
    if (!value) {
      status.textContent = "Scrivi un argomento per creare le flashcard.";
      topic.focus();
      return;
    }
    void propose({ kind: "request", topic: value });
  }, signal);
  const row = document.createElement("div");
  row.className = "slp-learn-actions";
  row.append(create);

  async function propose(trigger: FlashcardTrigger): Promise<void> {
    if (proposing) return;
    proposing = true;
    details.open = true;
    create.disabled = true;
    doneHost.replaceChildren();
    draftsHost.replaceChildren();
    status.textContent = "Preparo le flashcard…";
    try {
      const result = await ctx.call<Reply<{ drafts: Flashcard[] }>>("flashcards-propose", { workspaceId, trigger });
      if (signal.aborted) return;
      if (!result.ok) status.textContent = result.error;
      else renderDrafts(result.drafts);
    } catch (error) {
      if (!signal.aborted) status.textContent = errorText(error);
    } finally {
      proposing = false;
      create.disabled = false;
    }
  }

  function renderDrafts(drafts: readonly Flashcard[]): void {
    const rows = drafts.map((draft, index) => {
      const card = document.createElement("div");
      card.className = "slp-learn-draft";
      const include = document.createElement("input");
      include.type = "checkbox";
      include.checked = true;
      include.id = `slp-fc-${workspaceId}-${draft.id}`;
      const includeLabel = textElement("label", "slp-learn-include", "Includi");
      includeLabel.htmlFor = include.id;
      const front = textarea(draft.front, `Fronte della flashcard ${index + 1}`);
      const back = textarea(draft.back, `Retro della flashcard ${index + 1}`);
      const head = document.createElement("div");
      head.className = "slp-learn-draft-head";
      head.append(include, includeLabel);
      card.append(head, front, back);
      draftsHost.append(card);
      return { include, front, back };
    });
    status.textContent = `${drafts.length} ${drafts.length === 1 ? "bozza pronta" : "bozze pronte"}: modifica e salva.`;
    doneHost.replaceChildren(pillButton("Salva", () => {
      const cards = buildFlashcardSavePayload(drafts, rows.map((r) => ({ front: r.front.value, back: r.back.value, include: r.include.checked })));
      if (cards.length === 0) {
        status.textContent = "Nessuna flashcard selezionata da salvare.";
        return;
      }
      void save(cards);
    }, signal, "slp-learn-pill--primary"));
  }

  async function save(cards: Flashcard[]): Promise<void> {
    doneHost.replaceChildren();
    status.textContent = "Salvataggio…";
    try {
      const result = await ctx.call<Reply<{ count: number; markdown: string }>>("flashcards-save", { workspaceId, cards });
      if (signal.aborted) return;
      if (!result.ok) {
        status.textContent = result.error;
        return;
      }
      draftsHost.replaceChildren();
      status.textContent = `Salvate. Il mazzo ora ha ${result.count} flashcard.`;
      doneHost.replaceChildren(pillButton("Copia Markdown", () => void copy(result.markdown), signal));
    } catch (error) {
      if (!signal.aborted) status.textContent = errorText(error);
    }
  }

  async function copy(markdown: string): Promise<void> {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard non disponibile.");
      await navigator.clipboard.writeText(markdown);
      status.textContent = "Markdown copiato.";
    } catch {
      const fallback = document.createElement("textarea");
      fallback.className = "slp-learn-textarea slp-learn-fallback";
      fallback.readOnly = true;
      fallback.value = markdown;
      fallback.setAttribute("aria-label", "Markdown delle flashcard");
      draftsHost.replaceChildren(fallback);
      fallback.focus();
      fallback.select();
      status.textContent = "Copia automatica non riuscita: il testo è selezionato, copialo con Ctrl+C.";
    }
  }

  body.append(topic, row, status, draftsHost, doneHost);
  return { element: details, propose };
}

function textarea(value: string, label: string): HTMLTextAreaElement {
  const area = document.createElement("textarea");
  area.className = "slp-learn-textarea";
  area.rows = 2;
  area.value = value;
  area.setAttribute("aria-label", label);
  return area;
}

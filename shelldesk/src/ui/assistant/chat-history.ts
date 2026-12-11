import type { PluginFrontendContext } from "learnharness-plugin-api";
import { filterChatHistory, formatChatTime, parseChatHistory, type ChatHistoryEntry } from "../../core/chat-history.ts";

const ICON_ATTRS = 'width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const BACK_ICON = `<svg ${ICON_ATTRS}><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`;
const SEARCH_ICON = `<svg ${ICON_ATTRS}><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`;
const TRASH_ICON = `<svg ${ICON_ATTRS}><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
const CONFIRM_MS = 4000;

export interface ChatHistoryDeps {
  ctx: PluginFrontendContext;
  signal: AbortSignal;
  /** Element the view lives in; the panel hides the chat while it is open. */
  host: HTMLElement;
  getCurrentId(): string | undefined;
  /** Why chats cannot be switched or deleted right now, or null. */
  lockReason(): string | null;
  /** Switch the panel to a saved chat; resolves to an error message, or null. */
  openChat(id: string): Promise<string | null>;
  /** Delete the chat the panel is showing and start a fresh one. */
  deleteCurrent(): Promise<string | null>;
  onVisibilityChange(open: boolean): void;
}

export interface ChatHistoryView {
  open(): void;
  close(): void;
  isOpen(): boolean;
}

export function mountChatHistory(deps: ChatHistoryDeps): ChatHistoryView {
  const { ctx, signal, host } = deps;
  const view = document.createElement("div");
  view.className = "slp-chat-history lh-no-drag";
  view.hidden = true;
  view.setAttribute("role", "region");
  view.setAttribute("aria-label", "Cronologia chat");

  const header = document.createElement("div");
  header.className = "slp-chat-history-header";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "slp-assistant-close lh-no-drag";
  back.setAttribute("aria-label", "Torna alla chat");
  back.title = "Torna alla chat";
  back.innerHTML = BACK_ICON;
  const search = document.createElement("label");
  search.className = "slp-chat-history-search";
  search.insertAdjacentHTML("beforeend", SEARCH_ICON);
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = "Cerca nelle chat";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "Cerca nelle chat");
  search.appendChild(input);
  header.append(back, search);

  const list = document.createElement("ul");
  list.className = "slp-chat-history-list";
  list.setAttribute("aria-label", "Chat salvate");
  const status = document.createElement("p");
  status.className = "slp-chat-history-status";
  status.setAttribute("role", "status");
  view.append(header, status, list);
  host.appendChild(view);

  let entries: ChatHistoryEntry[] = [];
  let loading = false;
  /** Last failure or lock message; it stays until the next action. */
  let notice = "";
  let loadId = 0;
  let armed: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;
  const pending = new Set<string>();

  function disarm(): void {
    if (!armed) return;
    clearTimeout(armed.timer);
    armed = null;
  }

  function setStatus(text: string): void {
    status.textContent = text;
    status.hidden = !text;
  }

  function render(): void {
    const query = input.value;
    const shown = filterChatHistory(entries, query);
    const currentId = deps.getCurrentId();
    const lock = deps.lockReason();
    list.replaceChildren(...shown.map((entry) => renderRow(entry, entry.id === currentId, lock)));
    if (notice) setStatus(notice);
    else if (loading && entries.length === 0) setStatus("Caricamento…");
    else if (entries.length === 0) setStatus("Nessuna chat salvata. Le chat compaiono qui dopo il primo messaggio.");
    else if (shown.length === 0) setStatus(`Nessuna chat contiene «${query.trim()}».`);
    else setStatus("");
  }

  function renderRow(entry: ChatHistoryEntry, current: boolean, lock: string | null): HTMLLIElement {
    const row = document.createElement("li");
    row.className = "slp-chat-history-row";
    row.dataset.id = entry.id;
    if (current) row.classList.add("is-current");

    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "slp-chat-history-open lh-no-drag";
    const title = document.createElement("span");
    title.className = "slp-chat-history-title";
    title.textContent = entry.title;
    const meta = document.createElement("span");
    meta.className = "slp-chat-history-meta";
    const parts = [formatChatTime(entry.updatedAt), entry.messageCount === 1 ? "1 messaggio" : `${entry.messageCount} messaggi`];
    meta.textContent = current ? `Chat attuale · ${parts.join(" · ")}` : parts.join(" · ");
    openButton.append(title, meta);
    openButton.title = entry.title;
    if (current) openButton.setAttribute("aria-current", "true");
    if (lock && !current) openButton.setAttribute("aria-disabled", "true");
    openButton.addEventListener("click", () => void openEntry(entry.id), { signal });

    const isArmed = armed?.id === entry.id;
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = isArmed
      ? "lh-pill slp-chat-history-confirm lh-no-drag"
      : "slp-assistant-close slp-chat-history-delete lh-no-drag";
    if (isArmed) {
      deleteButton.textContent = "Elimina";
      deleteButton.setAttribute("aria-label", `Conferma eliminazione di «${entry.title}»`);
    } else {
      deleteButton.innerHTML = TRASH_ICON;
      deleteButton.setAttribute("aria-label", `Elimina «${entry.title}»`);
      deleteButton.title = "Elimina chat";
    }
    const deleteLocked = current && lock !== null;
    if (deleteLocked || pending.has(entry.id)) deleteButton.setAttribute("aria-disabled", "true");
    if (deleteLocked) deleteButton.title = lock;
    deleteButton.addEventListener("click", () => {
      if (deleteButton.getAttribute("aria-disabled") === "true") return;
      if (armed?.id === entry.id) void deleteEntry(entry.id);
      else arm(entry.id);
    }, { signal });

    row.append(openButton, deleteButton);
    return row;
  }

  function focusRowControl(id: string, selector: string): void {
    const row = [...list.children].find((child) => child instanceof HTMLElement && child.dataset.id === id);
    const target = row?.querySelector<HTMLElement>(selector);
    target?.focus();
  }

  function arm(id: string): void {
    disarm();
    armed = { id, timer: setTimeout(() => {
      const hadFocus = view.contains(document.activeElement);
      armed = null;
      render();
      if (hadFocus) focusRowControl(id, ".slp-chat-history-delete");
    }, CONFIRM_MS) };
    render();
    focusRowControl(id, ".slp-chat-history-confirm");
  }

  async function deleteEntry(id: string): Promise<void> {
    disarm();
    notice = "";
    pending.add(id);
    render();
    const index = entries.findIndex((entry) => entry.id === id);
    const error = id === deps.getCurrentId()
      ? await deps.deleteCurrent()
      : await ctx.call<{ ok: boolean; error?: string }>("ai-agent-delete", { sessionId: id })
        .then((result) => result.ok ? null : result.error || "Impossibile eliminare la chat.")
        .catch((reason: unknown) => reason instanceof Error ? reason.message : String(reason));
    pending.delete(id);
    if (signal.aborted) return;
    if (error) {
      notice = error;
      render();
      return;
    }
    entries = entries.filter((entry) => entry.id !== id);
    render();
    const rows = [...list.querySelectorAll<HTMLElement>(".slp-chat-history-open")];
    (rows[Math.min(index, rows.length - 1)] ?? input).focus();
  }

  async function openEntry(id: string): Promise<void> {
    if (id === deps.getCurrentId()) {
      close();
      return;
    }
    const lock = deps.lockReason();
    if (lock) {
      notice = lock;
      render();
      return;
    }
    const error = await deps.openChat(id);
    if (signal.aborted) return;
    if (error) {
      notice = error;
      void load();
      return;
    }
    close();
  }

  async function load(): Promise<void> {
    const id = ++loadId;
    loading = true;
    render();
    try {
      const result = await ctx.call<{ ok: boolean; error?: string; entries?: unknown }>("ai-agent-history");
      if (signal.aborted || id !== loadId) return;
      const parsed = result.ok ? parseChatHistory(result.entries) : null;
      loading = false;
      if (parsed) entries = parsed;
      else notice = result.error || "Impossibile caricare la cronologia.";
      render();
    } catch (error) {
      if (signal.aborted || id !== loadId) return;
      loading = false;
      notice = error instanceof Error ? error.message : String(error);
      render();
    }
  }

  function open(): void {
    if (!view.hidden) {
      input.focus();
      return;
    }
    view.hidden = false;
    input.value = "";
    notice = "";
    list.scrollTop = 0;
    deps.onVisibilityChange(true);
    void load();
    input.focus();
  }

  function close(): void {
    if (view.hidden) return;
    disarm();
    loadId++;
    view.hidden = true;
    deps.onVisibilityChange(false);
  }

  back.addEventListener("click", close, { signal });
  input.addEventListener("input", () => {
    disarm();
    notice = "";
    render();
  }, { signal });
  view.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      if (armed) {
        const id = armed.id;
        disarm();
        render();
        focusRowControl(id, ".slp-chat-history-delete");
      } else if (input.value) {
        input.value = "";
        render();
        input.focus();
      } else {
        close();
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const rows = [...list.querySelectorAll<HTMLElement>(".slp-chat-history-open")];
      if (rows.length === 0) return;
      const index = rows.findIndex((row) => row === document.activeElement);
      const next = event.key === "ArrowDown"
        ? (index < 0 ? 0 : Math.min(rows.length - 1, index + 1))
        : (index <= 0 ? -1 : index - 1);
      event.preventDefault();
      (next < 0 ? input : rows[next]!).focus();
    }
  }, { signal });
  signal.addEventListener("abort", () => {
    disarm();
    view.remove();
  }, { once: true });

  return { open, close, isOpen: () => !view.hidden };
}

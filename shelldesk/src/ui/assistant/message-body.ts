import type { PluginFrontendContext } from "learnharness-plugin-api";
import { splitMessageSegments, validateInsertableCommand, type MessageSegment } from "../../core/assistant-actions.ts";
import type { TerminalTarget } from "../../core/terminal-target.ts";
import { copyText } from "./clipboard.ts";

export interface TerminalCommandTarget {
  getTarget(): TerminalTarget | null;
  insertText(text: string, expectedTarget: string | null): { ok: boolean; error?: string };
}

export interface MessageBodyOptions {
  ctx: PluginFrontendContext;
  signal: AbortSignal;
  /** Resolved on click; insertion never submits the command. */
  getTerminal: () => TerminalCommandTarget | null;
}

interface CommandContext extends MessageBodyOptions {
  /** Key of the terminal the question was asked for; null when none was open. */
  getExpectedTarget: () => string | null;
}

export interface MessageBody {
  /** `expectedTarget`: the terminal the reply was written for, checked on insertion. */
  update(text: string, complete: boolean, expectedTarget: string | null): void;
  dispose(): void;
}

interface RenderedSegment {
  key: string;
  element: HTMLElement;
  /** Only prose segments update in place; a changed command block is rebuilt. */
  updateText?: (text: string) => void;
  dispose(): void;
}

const ICON = 'width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const ICON_COPY = `<svg ${ICON}><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;
const ICON_TERMINAL = `<svg ${ICON}><path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2"/></svg>`;
const ICON_CHECK = `<svg ${ICON}><path d="M20 6 9 17l-5-5"/></svg>`;
const CONFIRM_MS = 1500;

/**
 * Renders an assistant reply as alternating prose and shell-command blocks, with
 * copy and insert actions in the corner of each command block. Prose keeps the
 * host Markdown renderer; command blocks reuse it for the fence itself.
 */
export function mountMessageBody(host: HTMLElement, options: MessageBodyOptions): MessageBody {
  const rendered: RenderedSegment[] = [];
  let last: { text: string; complete: boolean } | null = null;
  let expected: string | null = null;
  const commandContext: CommandContext = { ...options, getExpectedTarget: () => expected };

  function update(text: string, complete: boolean, expectedTarget: string | null): void {
    expected = expectedTarget;
    if (last?.text === text && last.complete === complete) return;
    last = { text, complete };
    const next = splitMessageSegments(text, { complete });
    next.forEach((segment, index) => {
      const current = rendered[index];
      const key = segmentKey(segment);
      if (current?.key === key) return;
      if (current?.updateText && segment.kind === "markdown") {
        current.key = key;
        current.updateText(segment.text);
        return;
      }
      const element = document.createElement("div");
      if (current) current.element.replaceWith(element);
      else host.append(element);
      current?.dispose();
      rendered[index] = segment.kind === "markdown"
        ? mountProse(element, segment.text, options)
        : mountCommand(element, segment, commandContext);
    });
    for (const stale of rendered.splice(next.length)) stale.dispose();
  }

  return {
    update,
    dispose() {
      for (const segment of rendered.splice(0)) segment.dispose();
      last = null;
    },
  };
}

function segmentKey(segment: MessageSegment): string {
  return segment.kind === "markdown" ? `p:${segment.text}` : `c:${segment.fence}`;
}

function mountProse(element: HTMLElement, text: string, options: MessageBodyOptions): RenderedSegment {
  const scope = childScope(options.signal);
  const markdown = options.ctx.ui.mountMarkdown(element, { text }, { signal: scope.signal });
  return {
    key: `p:${text}`,
    element,
    updateText: (next) => markdown.update({ text: next }),
    dispose() {
      markdown.dispose();
      scope.abort();
      element.remove();
    },
  };
}

function mountCommand(
  element: HTMLElement,
  segment: Extract<MessageSegment, { kind: "command" }>,
  options: CommandContext,
): RenderedSegment {
  const { ctx, getTerminal, getExpectedTarget } = options;
  const scope = childScope(options.signal);
  const signal = scope.signal;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  signal.addEventListener("abort", () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }, { once: true });

  element.className = "slp-assistant-shell-block";
  const code = document.createElement("div");
  const actions = document.createElement("div");
  actions.className = "slp-assistant-shell-actions lh-no-drag";
  const feedback = document.createElement("p");
  feedback.className = "slp-assistant-shell-feedback";
  feedback.setAttribute("role", "status");
  feedback.hidden = true;
  element.append(code, actions, feedback);

  const markdown = ctx.ui.mountMarkdown(code, { text: segment.fence }, { signal });
  const handles: Array<{ dispose(): void }> = [markdown];

  const showFeedback = (message: string | null) => {
    feedback.textContent = message ?? "";
    feedback.hidden = message === null;
  };
  const confirm = (handle: ReturnType<typeof ctx.ui.mountButton>, done: string, idle: { label: string; title: string; icon: string }) => {
    handle.update({ icon: ICON_CHECK, label: done, title: done });
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!signal.aborted) handle.update(idle);
    }, CONFIRM_MS);
    timers.add(timer);
  };

  const copyIdle = { label: "Copia comando", title: "Copia comando", icon: ICON_COPY };
  const copy = ctx.ui.mountButton(actions, {
    ...copyIdle,
    iconOnly: true,
    variant: "ghost",
    size: "icon-xs",
    onClick: async () => {
      const ok = await copyText(segment.command);
      if (signal.aborted) return;
      showFeedback(ok ? null : "Copia non riuscita.");
      if (ok) confirm(copy, "Comando copiato", copyIdle);
    },
  }, { signal });
  handles.push(copy);

  // Multi-line commands could submit on insertion, so they only offer copy.
  if (validateInsertableCommand(segment.command).ok) {
    const insertIdle = {
      label: "Inserisci nel terminale",
      title: "Inserisci nel terminale (senza eseguirlo)",
      icon: ICON_TERMINAL,
    };
    const insert = ctx.ui.mountButton(actions, {
      ...insertIdle,
      iconOnly: true,
      variant: "ghost",
      size: "icon-xs",
      onClick: () => {
        const terminal = getTerminal();
        if (!terminal) {
          showFeedback("Apri un terminale per inserire il comando.");
          return;
        }
        const result = terminal.insertText(segment.command, getExpectedTarget());
        showFeedback(result.ok ? null : result.error ?? "Inserimento non riuscito.");
        if (result.ok) confirm(insert, "Inserito senza invio", insertIdle);
      },
    }, { signal });
    handles.push(insert);
  }

  return {
    key: `c:${segment.fence}`,
    element,
    dispose() {
      for (const handle of handles) handle.dispose();
      scope.abort();
      element.remove();
    },
  };
}

function childScope(parent: AbortSignal): AbortController {
  const scope = new AbortController();
  if (parent.aborted) scope.abort();
  else parent.addEventListener("abort", () => scope.abort(), { once: true, signal: scope.signal });
  return scope;
}

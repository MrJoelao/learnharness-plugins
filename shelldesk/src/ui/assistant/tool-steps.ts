import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { ProjectedToolCall } from "../../core/agent-messages.ts";
import { describeToolStep, type ToolStepIcon, type ToolStepState, type ToolStepView } from "../../core/tool-steps.ts";

export interface ToolStepListOptions {
  ctx: PluginFrontendContext;
  signal: AbortSignal;
  /** Scrolls to the lab check card that a propose_lab_check call produced. */
  revealLabCheck(toolCallId: string): void;
  /** Opens the PDF tab a read_pdf call read at a page; false when the tab is unknown (null) or no longer open, or the page is out of range. */
  openPdfPage(tabId: string | null, page: number): boolean;
  /** Polite screen-reader message, sent once per state change of a step. No final period: messages are joined. */
  announce(text: string): void;
}

export interface ToolStepList {
  /** Reconciles the rows with the calls of one assistant message; keeps open rows open. */
  sync(calls: readonly ProjectedToolCall[], awaiting: ReadonlySet<string>): void;
  dispose(): void;
}

const SVG = 'width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

const TOOL_ICONS: Record<ToolStepIcon, string> = {
  lookup: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
  checklist: '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
};

const STATE_ICONS: Record<ToolStepState, string> = {
  running: '<span class="slp-tool-step-spinner"></span>',
  waiting: `<svg ${SVG}><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  ok: `<svg ${SVG}><path d="M20 6 9 17l-5-5"/></svg>`,
  error: `<svg ${SVG}><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`,
  declined: `<svg ${SVG}><circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/></svg>`,
};

const CHEVRON = `<svg ${SVG}><path d="m9 18 6-6-6-6"/></svg>`;
const EXTERNAL = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';

type ButtonHandle = ReturnType<PluginFrontendContext["ui"]["mountButton"]>;

interface Step {
  root: HTMLElement;
  head: HTMLButtonElement;
  icon: HTMLElement;
  label: HTMLElement;
  target: HTMLElement;
  badge: HTMLElement;
  state: HTMLElement;
  stateText: HTMLElement;
  panel: HTMLElement;
  body: HTMLElement;
  handles: ButtonHandle[];
  iconKey: ToolStepIcon | null;
  stateKey: ToolStepState | null;
  bodyKey: string;
  open: boolean;
  userToggled: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let stepSeq = 0;

export function mountToolStepList(host: HTMLElement, options: ToolStepListOptions): ToolStepList {
  const { ctx, signal } = options;
  const steps = new Map<string, Step>();
  host.setAttribute("role", "list");
  host.setAttribute("aria-label", "Strumenti usati dall’assistente");

  function setOpen(step: Step, open: boolean): void {
    step.open = open;
    step.root.classList.toggle("is-open", open);
    step.head.setAttribute("aria-expanded", String(open));
    step.panel.inert = !open;
  }

  function create(): Step {
    const panelId = `slp-tool-step-${++stepSeq}`;
    const root = el("div", "slp-tool-step");
    root.setAttribute("role", "listitem");
    const head = el("button", "slp-tool-step-head lh-no-drag");
    head.type = "button";
    head.setAttribute("aria-controls", panelId);
    const icon = el("span", "slp-tool-step-icon");
    const label = el("span", "slp-tool-step-label");
    const target = el("span", "slp-tool-step-target");
    const badge = el("span", "slp-tool-step-badge");
    const state = el("span", "slp-tool-step-state");
    state.setAttribute("aria-hidden", "true");
    const stateText = el("span", "slp-visually-hidden");
    const chevron = el("span", "slp-tool-step-chevron");
    chevron.setAttribute("aria-hidden", "true");
    chevron.innerHTML = CHEVRON;
    head.append(icon, label, target, badge, state, stateText, chevron);

    const panel = el("div", "slp-tool-step-panel");
    panel.id = panelId;
    const inner = el("div", "slp-tool-step-panel-inner");
    const body = el("div", "slp-tool-step-body");
    inner.append(body);
    panel.append(inner);
    root.append(head, panel);

    const step: Step = {
      root, head, icon, label, target, badge, state, stateText, panel, body,
      handles: [], iconKey: null, stateKey: null, bodyKey: "", open: false, userToggled: false,
    };
    head.addEventListener("click", () => {
      if (root.dataset.expandable !== "true") return;
      step.userToggled = true;
      setOpen(step, !step.open);
    }, { signal });
    setOpen(step, false);
    return step;
  }

  function section(title: string, ...content: HTMLElement[]): HTMLElement {
    const wrap = el("div", "slp-tool-step-section");
    wrap.append(el("div", "slp-tool-step-section-title", title), ...content);
    return wrap;
  }

  function pre(text: string): HTMLElement {
    return el("pre", "slp-tool-step-pre", text);
  }

  function inputSection(view: ToolStepView): HTMLElement | null {
    return view.input ? section(view.glyph === "terminal" ? "Comando" : "Richiesta", pre(view.input)) : null;
  }

  function linkItem(link: ToolStepView["links"][number]): HTMLElement {
    const item = el("li", "slp-tool-step-link-item");
    const anchor = el("a", "slp-tool-step-link lh-no-drag");
    anchor.href = link.url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.title = link.url;
    const external = el("span", "slp-tool-step-link-icon");
    external.setAttribute("aria-hidden", "true");
    external.innerHTML = EXTERNAL;
    anchor.append(el("span", "slp-tool-step-link-title", link.title), el("span", "slp-tool-step-link-host", link.host), external);
    item.append(anchor);
    return item;
  }

  function linksSection(view: ToolStepView): HTMLElement | null {
    if (view.links.length === 0) return null;
    const list = el("ul", "slp-tool-step-links");
    list.append(...view.links.map(linkItem));
    return section("Fonti", list);
  }

  function pagesSection(step: Step, view: ToolStepView): HTMLElement | null {
    if (!view.pages) return null;
    const chips = el("div", "slp-tool-step-actions lh-no-drag");
    if (view.pageNumbers.length === 0) chips.append(el("span", "slp-tool-step-text", view.pages));
    for (const page of view.pageNumbers) {
      step.handles.push(ctx.ui.mountButton(chips, {
        label: `pag. ${page}`,
        title: `Apri il PDF a pagina ${page}`,
        variant: "outline",
        size: "xs",
        onClick: () => {
          if (!options.openPdfPage(view.pdfTabId, page)) options.announce("Pagina non disponibile: il PDF non è più aperto o è più corto");
        },
      }, { signal }));
    }
    if (view.morePages > 0) chips.append(el("span", "slp-tool-step-text", `+${view.morePages}`));
    return section("Pagine lette", chips);
  }

  function outputSection(view: ToolStepView): HTMLElement | null {
    if (!view.output) return null;
    const parts: HTMLElement[] = [pre(view.output.text)];
    if (view.output.truncated) parts.push(el("div", "slp-tool-step-note", "Output troncato: viene mostrato solo l’inizio."));
    return section(view.output.title, ...parts);
  }

  function labCheckSection(step: Step, view: ToolStepView): HTMLElement | null {
    if (!view.hasLabCheckCard) return null;
    const actions = el("div", "slp-tool-step-actions lh-no-drag");
    step.handles.push(ctx.ui.mountButton(actions, {
      label: "Mostra la verifica",
      variant: "outline",
      size: "xs",
      onClick: () => options.revealLabCheck(view.id),
    }, { signal }));
    return actions;
  }

  function renderBody(step: Step, view: ToolStepView): boolean {
    for (const handle of step.handles.splice(0)) handle.dispose();
    const sections = [
      inputSection(view),
      linksSection(view),
      pagesSection(step, view),
      outputSection(view),
      labCheckSection(step, view),
    ].filter((node): node is HTMLElement => node !== null);
    step.body.replaceChildren(...sections);
    return sections.length > 0;
  }

  function render(step: Step, view: ToolStepView): void {
    const previous = step.stateKey;
    step.root.dataset.state = view.state;
    step.root.dataset.tool = view.glyph;
    if (step.iconKey !== view.glyph) {
      step.iconKey = view.glyph;
      step.icon.innerHTML = `<svg ${SVG}>${TOOL_ICONS[view.glyph]}</svg>`;
    }
    if (previous !== view.state) {
      step.stateKey = view.state;
      step.state.innerHTML = STATE_ICONS[view.state];
      step.stateText.textContent = ` · ${view.stateLabel}`;
      const settled = view.state === "ok" || view.state === "error" || view.state === "declined";
      if (view.state === "waiting" || (previous !== null && settled)) {
        options.announce(`${view.label}: ${view.stateLabel}`);
      }
    }
    step.label.textContent = view.label;
    step.target.textContent = view.target;
    step.target.title = view.target;
    step.target.hidden = view.target === "";
    step.badge.hidden = view.badge === null;
    step.badge.textContent = view.badge?.text ?? "";
    step.badge.title = view.badge?.text ?? "";
    step.badge.dataset.tone = view.badge?.tone ?? "neutral";

    const bodyKey = JSON.stringify(view);
    if (bodyKey !== step.bodyKey) {
      step.bodyKey = bodyKey;
      const expandable = renderBody(step, view);
      step.root.dataset.expandable = String(expandable);
      if (expandable) {
        step.head.setAttribute("aria-expanded", String(step.open));
      } else {
        setOpen(step, false);
        step.head.removeAttribute("aria-expanded");
      }
    }
    if (view.state === "error" && previous !== "error" && !step.userToggled && step.root.dataset.expandable === "true") {
      setOpen(step, true);
    }
  }

  function sync(calls: readonly ProjectedToolCall[], awaiting: ReadonlySet<string>): void {
    host.hidden = calls.length === 0;
    const live = new Set<string>();
    calls.forEach((call, index) => {
      live.add(call.id);
      let step = steps.get(call.id);
      if (!step) {
        step = create();
        steps.set(call.id, step);
      }
      render(step, describeToolStep(call, awaiting));
      if (host.children[index] !== step.root) host.insertBefore(step.root, host.children[index] ?? null);
    });
    for (const [id, step] of steps) {
      if (live.has(id)) continue;
      for (const handle of step.handles) handle.dispose();
      step.root.remove();
      steps.delete(id);
    }
  }

  function dispose(): void {
    for (const step of steps.values()) {
      for (const handle of step.handles) handle.dispose();
      step.root.remove();
    }
    steps.clear();
  }

  return { sync, dispose };
}

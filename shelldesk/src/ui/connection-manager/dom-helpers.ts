/**
 * Connection Manager UI helpers – pure DOM utilities.
 * No host imports, no ctx calls – those happen in index.ts.
 */

/** Create an SVG icon element from inline markup. */
export function svgIcon(markup: string, label?: string): SVGSVGElement {
  const div = document.createElement("div");
  div.innerHTML = markup.trim();
  const svg = div.firstElementChild as SVGSVGElement;
  if (label) svg.setAttribute("aria-label", label);
  svg.setAttribute("aria-hidden", label ? "false" : "true");
  svg.setAttribute("focusable", "false");
  svg.style.flexShrink = "0";
  return svg;
}

export const ICON_DOCKER = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="13" width="4" height="4" rx="1"/><rect x="8" y="13" width="4" height="4" rx="1"/><rect x="14" y="13" width="4" height="4" rx="1"/><rect x="8" y="7" width="4" height="4" rx="1"/><rect x="14" y="7" width="4" height="4" rx="1"/><path d="M20 13h2a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M2 11a2 2 0 0 1 2-2h16"/></svg>`;

export const ICON_SSH = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="5" rx="2"/><path d="M2 10h20"/><path d="m6 15 2-2-2-2"/><path d="M10 15h4"/></svg>`;

export const ICON_LOCAL_SHELL = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`;

export const ICON_PLUS = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;

export const ICON_PLUG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22v-5"/><path d="M9 7V2"/><path d="M15 7V2"/><path d="M6 13V7h12v6a6 6 0 0 1-12 0z"/></svg>`;

export const ICON_PLUG_X = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6 13V7h12v6a6 6 0 0 1-12 0z"/><path d="M9 7V2"/><path d="M15 7V2"/><path d="M12 22v-5"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;

export const ICON_TRASH = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;

export const ICON_CHECK = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--lh-success,#22c55e)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

export const ICON_WARNING = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--lh-warning,#f59e0b)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;

/** Make a labeled form field row. */
export function fieldRow(label: string, input: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;flex-direction:column;gap:4px;";

  const lbl = document.createElement("label");
  lbl.style.cssText = `font-size:var(--lh-text-xs,11px);color:var(--muted-foreground);font-family:var(--font-sans,inherit);`;
  lbl.textContent = label;
  row.append(lbl, input);
  return row;
}

/** Create a standard scoped text input. */
export function makeInput(opts: {
  value?: string;
  placeholder?: string;
  type?: string;
}): HTMLInputElement {
  const el = document.createElement("input");
  el.type = opts.type ?? "text";
  el.value = opts.value ?? "";
  el.placeholder = opts.placeholder ?? "";
  // Use scoped class (safe: plugin-base.css scopes under .lh-root)
  el.className = "cm-field-input";
  return el;
}

/** Create a standard scoped select. */
export function makeSelect(options: Array<{ value: string; label: string }>, value: string): HTMLSelectElement {
  const el = document.createElement("select");
  el.className = "cm-field-select";
  for (const opt of options) {
    const o = document.createElement("option");
    o.value = opt.value;
    o.textContent = opt.label;
    if (opt.value === value) o.selected = true;
    el.appendChild(o);
  }
  return el;
}

/** Show inline error/success message below a form. */
export function setInlineMessage(
  container: HTMLElement,
  type: "error" | "success" | "warning" | "info" | null,
  text: string
): void {
  if (!type || !text) {
    container.textContent = "";
    container.style.display = "none";
    return;
  }
  const colors: Record<string, string> = {
    error: "var(--lh-error,#ef4444)",
    success: "var(--lh-success,#22c55e)",
    warning: "var(--lh-warning,#f59e0b)",
    info: "var(--muted-foreground)",
  };
  container.style.display = "block";
  container.style.color = colors[type] ?? colors["info"]!;
  container.style.fontSize = "var(--lh-text-xs,11px)";
  container.style.padding = "8px 0 0 0";
  container.style.lineHeight = "1.4";
  container.textContent = text;
}

/** Show/hide a busy indicator on a button without changing its width. */
export function setButtonBusy(btn: HTMLButtonElement, busy: boolean, originalLabel: string): void {
  btn.disabled = busy;
  btn.setAttribute("aria-busy", String(busy));
  btn.style.display = "inline-grid";
  btn.style.placeItems = "center";
  btn.replaceChildren();

  const reserve = document.createElement("span");
  reserve.style.gridArea = "1 / 1";
  reserve.style.visibility = "hidden";
  reserve.setAttribute("aria-hidden", "true");
  reserve.textContent = originalLabel;

  const active = document.createElement("span");
  active.style.gridArea = "1 / 1";
  active.textContent = busy ? "…" : originalLabel;

  btn.append(reserve, active);
}

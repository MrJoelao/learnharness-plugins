export function pillButton(label: string, onClick: () => void, signal: AbortSignal, className = ""): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `lh-pill slp-learn-pill lh-no-drag ${className}`.trim();
  button.textContent = label;
  button.addEventListener("click", onClick, { signal });
  return button;
}

export function textElement<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

export function liveStatus(className: string): HTMLElement {
  const element = document.createElement("div");
  element.className = className;
  element.setAttribute("role", "status");
  element.setAttribute("aria-live", "polite");
  return element;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function section(title: string, className: string): { details: HTMLDetailsElement; body: HTMLElement } {
  const details = document.createElement("details");
  details.className = `slp-learn-section lh-no-drag ${className}`;
  const summary = document.createElement("summary");
  summary.textContent = title;
  const body = document.createElement("div");
  body.className = "slp-learn-body";
  details.append(summary, body);
  return { details, body };
}

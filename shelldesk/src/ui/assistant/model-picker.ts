import type { ModelCatalogResponse, PluginModelValue } from "learnharness-plugin-api";
import { filterModels } from "../../core/model-search.ts";

type CatalogModel = ModelCatalogResponse["models"][number];

export interface ModelPickerOptions {
  host: HTMLElement;
  popover: HTMLElement;
  search: HTMLInputElement;
  list: HTMLElement;
  signal: AbortSignal;
  getCatalog: () => ModelCatalogResponse | null;
  getSelected: () => PluginModelValue | undefined;
  isBusy: () => boolean;
  onChoose: (model: CatalogModel) => void;
}

/** The searchable model popover anchored to the model chip. */
export function mountModelPicker(options: ModelPickerOptions): { open(): void; close(): void } {
  const { host, popover, search, list, signal } = options;
  let active = 0;
  let visible: CatalogModel[] = [];

  const isSelected = (model: CatalogModel): boolean => {
    const selected = options.getSelected();
    return model.provider === selected?.provider && model.id === selected?.id;
  };

  function place(): void {
    const anchor = host.getBoundingClientRect();
    const margin = 8;
    const width = Math.min(360, window.innerWidth - margin * 2);
    const left = Math.min(Math.max(anchor.left, margin), window.innerWidth - width - margin);
    popover.style.width = `${width}px`;
    popover.style.left = `${left}px`;
    popover.style.bottom = `${Math.max(window.innerHeight - anchor.top + 8, margin)}px`;
    popover.style.maxHeight = `${Math.min(320, Math.max(anchor.top - 16, 160))}px`;
  }

  function close(restoreFocus = false): void {
    if (popover.hidden) return;
    popover.hidden = true;
    host.setAttribute("aria-expanded", "false");
    if (restoreFocus) host.focus();
  }

  function setActive(index: number, scroll: boolean): void {
    if (index === active || visible.length === 0) return;
    active = index;
    list.querySelectorAll<HTMLElement>(".slp-model-option").forEach((el, i) => {
      el.dataset.active = String(i === index);
      if (scroll && i === index) el.scrollIntoView({ block: "nearest" });
    });
  }

  function choose(index: number): void {
    const model = visible[index];
    if (!model) return;
    close(true);
    options.onChoose(model);
  }

  function renderOption(model: CatalogModel, index: number): HTMLButtonElement {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "slp-model-option";
    option.setAttribute("role", "option");
    option.dataset.index = String(index);
    option.setAttribute("aria-selected", String(isSelected(model)));
    option.dataset.active = String(index === active);
    const name = document.createElement("span");
    name.className = "slp-model-option-name";
    name.textContent = model.name || model.id;
    const provider = document.createElement("span");
    provider.className = "slp-model-option-provider";
    provider.textContent = model.provider;
    option.append(name, provider);
    option.addEventListener("pointermove", () => setActive(index, false), { signal });
    option.addEventListener("click", () => choose(index), { signal });
    return option;
  }

  function renderList(): void {
    visible = filterModels(options.getCatalog()?.models ?? [], search.value);
    const selectedIndex = visible.findIndex(isSelected);
    active = search.value.trim() || selectedIndex < 0 ? 0 : selectedIndex;
    list.replaceChildren();
    if (visible.length === 0) {
      const none = document.createElement("div");
      none.className = "slp-model-empty";
      none.textContent = "Nessun modello trovato";
      list.appendChild(none);
    } else {
      visible.forEach((model, index) => list.appendChild(renderOption(model, index)));
      list.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
    }
  }

  function open(): void {
    search.value = "";
    if (popover.parentElement !== document.body) document.body.appendChild(popover);
    place();
    popover.hidden = false;
    host.setAttribute("aria-expanded", "true");
    renderList();
    search.focus();
  }

  host.addEventListener("click", () => {
    if (!options.getCatalog() || options.isBusy() || host.getAttribute("aria-disabled") === "true") return;
    if (popover.hidden) open(); else close(true);
  }, { signal });
  search.addEventListener("input", renderList, { signal });
  search.addEventListener("keydown", (event) => {
    const count = visible.length;
    if (event.key === "ArrowDown" && count) {
      event.preventDefault();
      setActive((active + 1) % count, true);
    } else if (event.key === "ArrowUp" && count) {
      event.preventDefault();
      setActive((active - 1 + count) % count, true);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  }, { signal });
  window.addEventListener("resize", () => { if (!popover.hidden) place(); }, { signal });
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as Node | null;
    const inside = target !== null && (popover.contains(target) || host.contains(target));
    if (!popover.hidden && !inside) close();
  }, { capture: true, signal });

  return {
    close: () => close(false),
    open() {
      if (host.getAttribute("aria-disabled") !== "true") host.click();
    },
  };
}

/**
 * Connection Manager – Status bar shown when a connection is active.
 * Reused by the terminal toolbar in Task 2.
 */

import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { ActiveConnection } from "../../types/connection.ts";
import { dockerTargetLabel } from "../../core/connection-logic.ts";
import { ICON_PLUG_X } from "./dom-helpers.ts";

export interface StatusBarHandle {
  update(conn: ActiveConnection | null): void;
  dispose(): void;
}

export function mountConnectionStatusBar(
  container: HTMLElement,
  ctx: PluginFrontendContext,
  signal: AbortSignal,
  onDisconnect: () => void
): StatusBarHandle {
  const backButtonContainer = document.createElement("span");
  backButtonContainer.className = "slp-status-sidebar-toggle";
  const backHandle = ctx.ui.mountButton(
    backButtonContainer,
    {
      label: "Open sidebar",
      icon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="m14 9 3 3-3 3"/></svg>`,
      iconOnly: true,
      variant: "ghost",
      size: "xs",
      onClick: () => { window.dispatchEvent(new CustomEvent("lh:kbd-toggle-sidebar")); },
    },
    { signal },
  );

  const updateSidebarToggle = (open: boolean): void => {
    backButtonContainer.classList.toggle("is-visible", !open);
    backButtonContainer.setAttribute("aria-hidden", String(open));
    backHandle.update({ disabled: open });
  };
  const sidebarElement = document.querySelector<HTMLElement>("aside.sidebar-motion[aria-hidden]");
  const readSidebarOpen = (): boolean => {
    if (!sidebarElement) return window.localStorage.getItem("lh:sidebar-open") !== "0";
    return sidebarElement.getAttribute("aria-hidden") !== "true";
  };
  updateSidebarToggle(readSidebarOpen());
  const sidebarObserver = sidebarElement ? new MutationObserver(() => updateSidebarToggle(readSidebarOpen())) : null;
  sidebarObserver?.observe(sidebarElement!, { attributes: true, attributeFilter: ["aria-hidden"] });
  signal.addEventListener("abort", () => sidebarObserver?.disconnect(), { once: true });

  const bar = document.createElement("div");
  bar.className = "cm-status-bar";
  // An empty bar must not show before a connection is known.
  bar.hidden = true;

  const dot = document.createElement("span");
  dot.className = "lh-dot";
  dot.style.width = "8px";
  dot.style.height = "8px";

  const label = document.createElement("span");
  label.style.cssText = "font-size:var(--lh-text-xs,11px);color:var(--muted-foreground);flex:1;font-family:var(--font-mono,monospace);";

  const disconnectContainer = document.createElement("span");
  bar.append(backButtonContainer, dot, label, disconnectContainer);
  container.prepend(bar);

  const disconnectHandle = ctx.ui.mountButton(
    disconnectContainer,
    {
      label: "Disconnect",
      icon: ICON_PLUG_X,
      variant: "ghost",
      size: "xs",
      onClick: onDisconnect,
    },
    { signal }
  );

  function update(conn: ActiveConnection | null): void {
    bar.hidden = !conn;
    // The sidebar toggle must stay reachable without the bar. Appended last, so that its
    // no-drag area wins over the picker's window drag band.
    backButtonContainer.classList.toggle("is-floating", !conn);
    if (!conn) {
      container.appendChild(backButtonContainer);
      return;
    }
    bar.prepend(backButtonContainer);
    dot.className = "lh-dot lh-dot-success";
    const dest =
      conn.type === "docker"
        ? dockerTargetLabel(conn.profile as import("../../types/connection.ts").DockerProfile)
        : conn.type === "local"
          ? (conn.profile as import("../../types/connection.ts").LocalShellProfile).workingDirectory || "Shell di sistema"
          : `${(conn.profile as import("../../types/connection.ts").SshProfile).username}@${(conn.profile as import("../../types/connection.ts").SshProfile).host}:${(conn.profile as import("../../types/connection.ts").SshProfile).port}`;
    label.textContent = `${conn.type.toUpperCase()}  •  ${conn.profile.displayName}  (${dest})`;
  }

  function dispose(): void {
    backHandle.dispose();
    disconnectHandle.dispose();
    backButtonContainer.remove();
    bar.remove();
  }

  signal.addEventListener("abort", dispose, { once: true });

  return { update, dispose };
}

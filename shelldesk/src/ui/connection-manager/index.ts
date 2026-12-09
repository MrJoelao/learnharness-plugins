/**
 * Connection manager screen for choosing a saved or new connection.
 */

import type { PluginFrontendContext } from "learnharness-plugin-api";
import type {
  ActiveConnection,
  ConnectionProfile,
  DockerProfile,
  LocalShellProfile,
  SshProfile,
} from "../../types/connection.ts";
import { ICON_DOCKER, ICON_LOCAL_SHELL, ICON_PLUS, ICON_SSH, ICON_TRASH, svgIcon } from "./dom-helpers.ts";
import { dockerTargetLabel, HOST_KEY_CHANGED } from "../../core/connection-logic.ts";
import { openDockerDialog } from "./docker-dialog.ts";
import { openSshDialog } from "./ssh-dialog.ts";

export interface ConnectionManagerScreenHandle {
  refresh(): Promise<void>;
  dispose(): void;
}

export function mountConnectionManagerScreen(
  container: HTMLElement,
  ctx: PluginFrontendContext,
  signal: AbortSignal,
  onConnected: (conn: ActiveConnection) => void,
  workspaceId: string,
): ConnectionManagerScreenHandle {
  const root = document.createElement("div");
  root.className = "slp-connection-manager";

  const header = document.createElement("header");
  header.className = "slp-connection-header";
  const title = document.createElement("h1");
  title.className = "slp-connection-title";
  title.textContent = "Scegli una connessione";
  const description = document.createElement("p");
  description.className = "slp-connection-description";
  description.textContent = "Collega Docker, apri una shell SSH oppure usa direttamente la shell locale del sistema.";
  header.append(title, description);
  root.appendChild(header);

  const typeSection = document.createElement("section");
  typeSection.className = "slp-connection-cards";
  typeSection.setAttribute("aria-label", "Nuova connessione");
  root.appendChild(typeSection);

  const profilesSection = document.createElement("section");
  profilesSection.className = "slp-saved-connections";
  const profilesHeader = document.createElement("div");
  profilesHeader.className = "slp-saved-connections-header";
  const profilesTitle = document.createElement("h2");
  profilesTitle.className = "slp-saved-connections-title";
  profilesTitle.textContent = "Connessioni salvate";
  profilesHeader.appendChild(profilesTitle);
  profilesSection.appendChild(profilesHeader);

  const feedback = document.createElement("div");
  feedback.className = "slp-connection-feedback";
  feedback.setAttribute("role", "status");
  feedback.hidden = true;
  profilesSection.appendChild(feedback);

  const profilesList = document.createElement("div");
  profilesList.className = "slp-connection-profile-list";
  profilesSection.appendChild(profilesList);
  root.appendChild(profilesSection);
  container.appendChild(root);

  const screenWidgetHandles: Array<{ dispose(): void }> = [];
  const profileWidgetHandles: Array<{ dispose(): void }> = [];

  function showError(error: unknown): void {
    feedback.hidden = false;
    feedback.textContent = error instanceof Error ? error.message : "Connessione non riuscita.";
  }

  async function connectTemporary(profile: ConnectionProfile): Promise<void> {
    const result = await ctx.call<{ connection?: ActiveConnection }>("cm-connect-temporary", { profile, workspaceId });
    if (!result.connection) throw new Error("Il server non ha restituito una connessione attiva.");
    onConnected(result.connection);
  }

  async function saveAndConnect(profile: DockerProfile): Promise<void> {
    await ctx.call("cm-save-profile", { profile });
    await ctx.call("cm-set-active", { profileId: profile.id, workspaceId });
    const connection = await ctx.call<ActiveConnection | null>("cm-get-active", { workspaceId });
    if (!connection) throw new Error("Connessione non disponibile dopo il salvataggio.");
    onConnected(connection);
  }

  async function saveAndConnectSsh(profile: SshProfile, sessionPassword?: string): Promise<void> {
    await ctx.call("cm-save-profile", { profile });
    await ctx.call("cm-set-active", { profileId: profile.id, password: sessionPassword, workspaceId });
    const connection = await ctx.call<ActiveConnection | null>("cm-get-active", { workspaceId });
    if (!connection) throw new Error("Connessione non disponibile dopo il salvataggio.");
    onConnected(connection);
  }

  function addTypeCard(
    icon: string,
    titleText: string,
    detail: string,
    onClick: () => void,
    buttonLabel = `Configura ${titleText}`,
    buttonIcon = ICON_PLUS,
  ): void {
    const card = document.createElement("article");
    card.className = "slp-connection-card";
    const cardHeading = document.createElement("div");
    cardHeading.className = "slp-connection-card-heading";
    const iconElement = svgIcon(icon);
    iconElement.classList.add("slp-connection-card-icon");
    const cardTitle = document.createElement("h2");
    cardTitle.className = "slp-connection-card-title";
    cardTitle.textContent = titleText;
    cardHeading.append(iconElement, cardTitle);

    const cardDescription = document.createElement("p");
    cardDescription.className = "slp-connection-card-description";
    cardDescription.textContent = detail;
    const action = document.createElement("span");
    action.className = "slp-connection-card-action";
    card.append(cardHeading, cardDescription, action);
    typeSection.appendChild(card);
    screenWidgetHandles.push(ctx.ui.mountButton(action, {
      label: buttonLabel,
      icon: buttonIcon,
      variant: "secondary",
      size: "sm",
      onClick,
    }, { signal }));
  }

  async function connectLocalShell(): Promise<void> {
    const now = new Date().toISOString();
    const profile: LocalShellProfile = {
      type: "local",
      id: `local-${crypto.randomUUID()}`,
      displayName: "Shell locale",
      createdAt: now,
      updatedAt: now,
    };
    try {
      await connectTemporary(profile);
    } catch (error: unknown) {
      if (!signal.aborted) showError(error);
    }
  }

  addTypeCard(
    ICON_DOCKER,
    "Docker",
    "Usa un daemon locale o remoto e scegli il container in cui aprire la shell.",
    () => openDockerDialog(ctx, signal, null, saveAndConnect, connectTemporary),
  );
  addTypeCard(
    ICON_SSH,
    "SSH",
    "Apri una shell su un host remoto usando una chiave o l’autenticazione SSH.",
    () => openSshDialog(ctx, signal, null, saveAndConnectSsh, connectTemporary),
  );
  addTypeCard(
    ICON_LOCAL_SHELL,
    "Shell locale",
    "Usa subito la shell predefinita del tuo computer (Windows, macOS o Linux).",
    () => { void connectLocalShell(); },
    "Apri Shell locale",
    ICON_LOCAL_SHELL,
  );

  async function connectExisting(profile: ConnectionProfile): Promise<void> {
    try {
      if (profile.type === "ssh" && profile.authMethod === "password") {
        openSshDialog(ctx, signal, profile, saveAndConnectSsh, connectTemporary);
        return;
      }
      await ctx.call("cm-set-active", { profileId: profile.id, workspaceId });
      const connection = await ctx.call<ActiveConnection | null>("cm-get-active", { workspaceId });
      if (!connection) throw new Error("Connessione non disponibile.");
      onConnected(connection);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Connessione non riuscita.";
      if (profile.type === "ssh" && message.includes(HOST_KEY_CHANGED)) {
        openSshDialog(ctx, signal, profile, saveAndConnectSsh, connectTemporary);
        return;
      }
      showError(error);
    }
  }

  async function deleteProfile(id: string): Promise<void> {
    try {
      await ctx.call("cm-delete-profile", { id });
      await ctx.call("term-close-connection", { profileId: id });
      await refresh();
    } catch (error: unknown) {
      showError(error);
    }
  }

  function disposeProfileButtons(): void {
    for (const handle of profileWidgetHandles.splice(0)) handle.dispose();
  }

  function renderProfiles(profiles: ConnectionProfile[]): void {
    disposeProfileButtons();
    profilesList.replaceChildren();
    if (profiles.length === 0) {
      const empty = document.createElement("p");
      empty.className = "slp-connection-empty";
      empty.textContent = "Non hai ancora connessioni salvate. Puoi crearne una o collegarti senza salvarla.";
      profilesList.appendChild(empty);
      return;
    }

    for (const profile of profiles) {
      const row = document.createElement("article");
      row.className = "slp-connection-profile";
      const icon = svgIcon(
        profile.type === "docker"
          ? ICON_DOCKER
          : profile.type === "local"
            ? ICON_LOCAL_SHELL
            : ICON_SSH
      );
      icon.classList.add("slp-connection-profile-icon");

      const details = document.createElement("div");
      details.className = "slp-connection-profile-details";
      const name = document.createElement("span");
      name.className = "slp-connection-profile-name";
      name.textContent = profile.displayName;
      const endpoint = document.createElement("span");
      endpoint.className = "slp-connection-profile-endpoint";
      endpoint.textContent = profile.type === "docker"
        ? dockerTargetLabel(profile)
        : profile.type === "local"
          ? profile.workingDirectory || profile.shellPath || "Shell di sistema"
          : `${profile.username}@${profile.host}:${profile.port}`;
      details.append(name, endpoint);

      const actions = document.createElement("div");
      actions.className = "slp-connection-profile-actions";
      const connectHost = document.createElement("span");
      const deleteHost = document.createElement("span");
      deleteHost.title = "Elimina connessione";
      actions.append(connectHost, deleteHost);
      row.append(icon, details, actions);
      profilesList.appendChild(row);

      profileWidgetHandles.push(ctx.ui.mountButton(connectHost, {
        label: "Connetti",
        variant: "secondary",
        size: "xs",
        onClick: () => connectExisting(profile),
      }, { signal }));
      profileWidgetHandles.push(ctx.ui.mountButton(deleteHost, {
        label: "Elimina",
        icon: ICON_TRASH,
        iconOnly: true,
        variant: "ghost",
        size: "xs",
        onClick: () => deleteProfile(profile.id),
      }, { signal }));
    }
  }

  async function refresh(): Promise<void> {
    try {
      const profiles = await ctx.call<ConnectionProfile[]>("cm-list-profiles");
      if (signal.aborted) return;
      feedback.hidden = true;
      renderProfiles(profiles);
    } catch (error: unknown) {
      if (!signal.aborted) showError(error);
    }
  }

  void refresh();

  let disposed = false;
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    disposeProfileButtons();
    for (const handle of screenWidgetHandles.splice(0)) handle.dispose();
    root.remove();
  }
  signal.addEventListener("abort", dispose, { once: true });
  if (signal.aborted) dispose();

  return { refresh, dispose };
}

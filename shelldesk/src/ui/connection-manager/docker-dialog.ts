/**
 * Docker connection dialog – opened via ctx.ui.openDialog.
 */

import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { DockerProfile, TestDockerResult } from "../../types/connection.ts";
import {

  fieldRow,
  makeInput,
  setInlineMessage,
  setButtonBusy,

} from "./dom-helpers.ts";
import { DEFAULT_DOCKER_ENDPOINT, generateId, validateDockerEndpoint } from "../../core/connection-logic.ts";

export function openDockerDialog(
  ctx: PluginFrontendContext,
  signal: AbortSignal,
  existingProfile: DockerProfile | null,
  onSave: (profile: DockerProfile) => Promise<void>,
  onTemporaryConnect: (profile: DockerProfile) => Promise<void>,
): void {
  const isEdit = existingProfile !== null;
  let dialogHandle: ReturnType<PluginFrontendContext["ui"]["openDialog"]> | undefined;



  function buildContent(container: HTMLElement, dialogSignal: AbortSignal): () => void {
    container.style.cssText = "display:flex;flex-direction:column;gap:16px;padding:16px;min-width:460px;max-width:540px;";

    // — Heading
    const heading = document.createElement("h2");
    heading.style.cssText = "font-family:var(--font-title,serif);font-size:var(--lh-text-xl,20px);font-weight:700;margin:0;color:var(--foreground);";
    heading.textContent = isEdit ? "Modifica connessione Docker" : "Nuova connessione Docker";
    container.appendChild(heading);

    // — Fields
    const displayNameInput = makeInput({
      value: existingProfile?.displayName ?? "",
      placeholder: "Docker locale",
    });
    const endpointInput = makeInput({
      value: existingProfile?.endpoint ?? DEFAULT_DOCKER_ENDPOINT,
      placeholder: DEFAULT_DOCKER_ENDPOINT,
    });
    const contextInput = makeInput({
      value: existingProfile?.contextName ?? "",
      placeholder: "Nome da docker context ls (opzionale)",
    });

    container.append(
      fieldRow("Nome", displayNameInput),
      fieldRow("Endpoint Docker", endpointInput),
      fieldRow("Contesto Docker (opzionale)", contextInput)
    );
    const securityHint = document.createElement("p");
    securityHint.style.cssText = "margin:0;color:var(--muted-foreground);font-size:var(--lh-text-xs,11px);line-height:1.4;";
    securityHint.textContent = `Inserisci un contesto esistente da “docker context ls”. Se lo lasci vuoto, useremo l’endpoint; con quello predefinito (${DEFAULT_DOCKER_ENDPOINT}) la CLI Docker usa DOCKER_HOST, se impostato, altrimenti il contesto corrente. Le connessioni TCP remote richiedono un contesto configurato con TLS.`;
    container.appendChild(securityHint);

    // — Inline message area
    const msgEl = document.createElement("div");
    msgEl.style.display = "none";
    container.appendChild(msgEl);


    // — Buttons row
    const buttonsRow = document.createElement("div");
    buttonsRow.style.cssText = "display:flex;gap:8px;justify-content:flex-end;border-top:1px solid var(--border);padding-top:12px;margin-top:4px;";

    const testBtnContainer = document.createElement("span");
    const temporaryBtnContainer = document.createElement("span");
    const saveBtnContainer = document.createElement("span");
    buttonsRow.append(testBtnContainer);
    if (!isEdit) buttonsRow.appendChild(temporaryBtnContainer);
    buttonsRow.appendChild(saveBtnContainer);
    container.appendChild(buttonsRow);

    const testHandle = ctx.ui.mountButton(
      testBtnContainer,
      {
        label: "Verifica connessione",
        variant: "secondary",
        size: "sm",
        onClick: async () => {
          const endpoint = endpointInput.value.trim();
          const contextName = contextInput.value.trim() || undefined;
          if (!endpoint) {
            setInlineMessage(msgEl, "error", "Inserisci un endpoint Docker.");
            return;
          }
          const endpointError = validateDockerEndpoint(endpoint, contextName);
          if (endpointError) {
            setInlineMessage(msgEl, "error", endpointError.message);
            return;
          }
          testHandle.update({ disabled: true, label: "Verifica…" });
          setInlineMessage(msgEl, null, "");

          try {
            const result = await ctx.call<TestDockerResult>("cm-test-docker", {
              endpoint,
              contextName,
            });

            if (result.ok) {
              setInlineMessage(msgEl, "success", `Connessione riuscita. Container attivi: ${result.containers?.length ?? 0}.`);
            } else {
              setInlineMessage(msgEl, "error", result.error ?? "Connessione non riuscita.");
            }
          } catch (err: unknown) {
            setInlineMessage(msgEl, "error", err instanceof Error ? err.message : "Errore sconosciuto.");
          } finally {
            testHandle.update({ disabled: false, label: "Verifica connessione" });
          }
        },
      },
      { signal: dialogSignal }
    );

    const saveHandle = ctx.ui.mountButton(
      saveBtnContainer,
      {
        label: isEdit ? "Salva" : "Salva e connetti",
        variant: "default",
        size: "sm",
        onClick: async () => {
          const profile = readProfile(msgEl);
          if (!profile) return;

          saveHandle.update({ disabled: true, label: "Salvataggio…" });

          try {
            await onSave(profile);
            dialogHandle?.dispose();
          } catch (err: unknown) {
            setInlineMessage(msgEl, "error", err instanceof Error ? err.message : "Salvataggio non riuscito.");
            saveHandle.update({ disabled: false, label: isEdit ? "Salva" : "Salva e connetti" });
          }
        },
      },
      { signal: dialogSignal }
    );

    function readProfile(message: HTMLElement): DockerProfile | null {
      const displayName = displayNameInput.value.trim();
      const endpoint = endpointInput.value.trim();
      const contextName = contextInput.value.trim() || undefined;
      if (!displayName) {
        setInlineMessage(message, "error", "Inserisci un nome per la connessione.");
        return null;
      }
      if (!endpoint) {
        setInlineMessage(message, "error", "Inserisci un endpoint Docker.");
        return null;
      }
      const endpointError = validateDockerEndpoint(endpoint, contextName);
      if (endpointError) {
        setInlineMessage(message, "error", endpointError.message);
        return null;
      }
      return {
        type: "docker",
        id: existingProfile?.id ?? generateId(),
        displayName,
        endpoint,
        contextName,
        createdAt: existingProfile?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }

    const temporaryHandle = !isEdit ? ctx.ui.mountButton(
      temporaryBtnContainer,
      {
        label: "Connetti senza salvare",
        variant: "secondary",
        size: "sm",
        onClick: async () => {
          const profile = readProfile(msgEl);
          if (!profile) return;
          temporaryHandle?.update({ disabled: true, label: "Connessione…" });
          try {
            await onTemporaryConnect(profile);
            dialogHandle?.dispose();
          } catch (err: unknown) {
            setInlineMessage(msgEl, "error", err instanceof Error ? err.message : "Connessione non riuscita.");
            temporaryHandle?.update({ disabled: false, label: "Connetti senza salvare" });
          }
        },
      },
      { signal: dialogSignal },
    ) : null;


    return () => {
      testHandle.dispose();
      saveHandle.dispose();
      temporaryHandle?.dispose();
    };
  }

  dialogHandle = ctx.ui.openDialog(
    {
      title: isEdit ? "Modifica connessione Docker" : "Nuova connessione Docker",
      content: (container, dialogSignal) => {
        return buildContent(container, dialogSignal);
      },
    },
    { signal }
  );
}

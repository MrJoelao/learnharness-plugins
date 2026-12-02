/**
 * SSH connection dialog – opened via ctx.ui.openDialog.
 */

import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { SshProfile, TestSshResult } from "../../types/connection.ts";
import {
  fieldRow,
  makeInput,
  makeSelect,
  setInlineMessage,
  svgIcon,
  ICON_WARNING,
} from "./dom-helpers.ts";
import { generateId } from "../../core/connection-logic.ts";

export function openSshDialog(
  ctx: PluginFrontendContext,
  signal: AbortSignal,
  existingProfile: SshProfile | null,
  onSave: (profile: SshProfile, sessionPassword?: string) => Promise<void>,
  onTemporaryConnect: (profile: SshProfile) => Promise<void>,
): void {
  const isEdit = existingProfile !== null;
  let dialogHandle: ReturnType<PluginFrontendContext["ui"]["openDialog"]> | undefined;

  function buildContent(container: HTMLElement, dialogSignal: AbortSignal): () => void {
    container.style.cssText = "display:flex;flex-direction:column;gap:16px;padding:16px;min-width:460px;max-width:540px;";

    const heading = document.createElement("h2");
    heading.style.cssText = "font-family:var(--font-title,serif);font-size:var(--lh-text-xl,20px);font-weight:700;margin:0;color:var(--foreground);";
    heading.textContent = isEdit ? "Modifica connessione SSH" : "Nuova connessione SSH";
    container.appendChild(heading);

    // — Fields
    const displayNameInput = makeInput({ value: existingProfile?.displayName ?? "", placeholder: "Il mio server" });
    const hostInput = makeInput({ value: existingProfile?.host ?? "", placeholder: "192.168.1.100" });

    const portInput = makeInput({ value: String(existingProfile?.port ?? 22), placeholder: "22", type: "number" });
    portInput.min = "1";
    portInput.max = "65535";

    const usernameInput = makeInput({ value: existingProfile?.username ?? "", placeholder: "ubuntu" });
    const dirInput = makeInput({ value: existingProfile?.initialDirectory ?? "", placeholder: "~ (opzionale)" });

    const authMethodSelect = makeSelect(
      [
        { value: "key", label: "Chiave SSH" },
        { value: "password", label: "Password" },
      ],
      existingProfile?.authMethod ?? "key"
    );

    // Key path row (shown when authMethod === "key")
    const keyPathInput = makeInput({
      value: existingProfile?.keyPath ?? "~/.ssh/id_rsa",
      placeholder: "~/.ssh/id_rsa",
    });
    const keyPathRow = fieldRow("Percorso della chiave privata", keyPathInput);

    // OpenSSH prompts for password in the interactive terminal.
    const passwordRow = document.createElement("div");
    passwordRow.style.cssText = "font-size:var(--lh-text-xs,11px);color:var(--muted-foreground);";
    const passwordNote = document.createElement("div");
    passwordNote.style.cssText = "font-size:var(--lh-text-xs,11px);color:var(--muted-foreground);";
    passwordNote.textContent = "OpenSSH chiederà la password nel terminale. Non verrà salvata.";
    passwordRow.appendChild(passwordNote);

    function updateAuthFields(): void {
      const method = authMethodSelect.value as "key" | "password";
      keyPathRow.style.display = method === "key" ? "flex" : "none";
      passwordRow.style.display = method === "password" ? "flex" : "none";
    }
    authMethodSelect.addEventListener("change", updateAuthFields);

    container.append(
      fieldRow("Nome", displayNameInput),
      fieldRow("Host", hostInput),
      fieldRow("Porta", portInput),
      fieldRow("Utente", usernameInput),
      fieldRow("Cartella iniziale (opzionale)", dirInput),
      fieldRow("Autenticazione", authMethodSelect),
      keyPathRow,
      passwordRow
    );
    updateAuthFields();

    // — Inline message
    const msgEl = document.createElement("div");
    msgEl.style.display = "none";
    container.appendChild(msgEl);

    // — Fingerprint display
    const fpEl = document.createElement("div");
    fpEl.style.display = "none";
    fpEl.style.cssText += ";padding:8px;background:color-mix(in srgb,var(--card) 80%,var(--background));border-radius:var(--radius,8px);border:1px solid var(--border);font-family:var(--font-mono,monospace);font-size:var(--lh-text-xs,11px);color:var(--muted-foreground);word-break:break-all;";
    container.appendChild(fpEl);

    // — Host key changed warning
    const hkcWarning = document.createElement("div");
    hkcWarning.style.display = "none";
    hkcWarning.style.cssText += ";display:none;padding:12px;background:color-mix(in srgb,var(--lh-warning) 10%,var(--background));border:1px solid var(--lh-warning);border-radius:var(--radius,8px);font-size:var(--lh-text-sm,12.5px);color:var(--foreground);";
    hkcWarning.innerHTML = "";
    container.appendChild(hkcWarning);

    // — Buttons row
    const buttonsRow = document.createElement("div");
    buttonsRow.style.cssText = "display:flex;gap:8px;justify-content:flex-end;border-top:1px solid var(--border);padding-top:12px;margin-top:4px;";

    const testBtnContainer = document.createElement("span");
    const trustKeyBtnContainer = document.createElement("span");
    trustKeyBtnContainer.style.display = "none";
    const temporaryBtnContainer = document.createElement("span");
    const saveBtnContainer = document.createElement("span");
    buttonsRow.append(testBtnContainer, trustKeyBtnContainer);
    if (!isEdit) buttonsRow.appendChild(temporaryBtnContainer);
    buttonsRow.appendChild(saveBtnContainer);
    container.appendChild(buttonsRow);

    let lastTestResult: TestSshResult | null = null;
    let hostKeyBlocked = false;
    let isTesting = false;
    let temporaryHandle: ReturnType<PluginFrontendContext["ui"]["mountButton"]> | null = null;
    const profileInputs = [
      displayNameInput,
      hostInput,
      portInput,
      usernameInput,
      dirInput,
      authMethodSelect,
      keyPathInput,
    ];

    const testHandle = ctx.ui.mountButton(
      testBtnContainer,
      {
        label: "Verifica connessione",
        variant: "secondary",
        size: "sm",
        onClick: async () => {
          const host = hostInput.value.trim();
          const port = parseInt(portInput.value, 10);
          const username = usernameInput.value.trim();
          const authMethod = authMethodSelect.value as "key" | "password";
          const keyPath = keyPathInput.value.trim() || undefined;

          if (!host || !username || isNaN(port)) {
            setInlineMessage(msgEl, "error", "Host, porta e utente sono obbligatori.");
            return;
          }

          isTesting = true;
          testHandle.update({ disabled: true, label: "Verifica…" });
          temporaryHandle?.update({ disabled: true });
          for (const input of profileInputs) input.disabled = true;
          lastTestResult = null;
          hostKeyBlocked = false;
          saveHandle.update({ disabled: false });
          setInlineMessage(msgEl, null, "");
          fpEl.style.display = "none";
          hkcWarning.style.display = "none";
          trustKeyBtnContainer.style.display = "none";
          trustKeyHandle.update({ disabled: true });

          try {
            const result = await ctx.call<TestSshResult>("cm-test-ssh", {
              host,
              port,
              username,
              authMethod,
              keyPath,
              knownFingerprint: existingProfile?.knownHostFingerprint,
            });
            lastTestResult = result;

            if (result.hostKeyChanged) {
              hostKeyBlocked = true;
              hkcWarning.style.display = "block";
              hkcWarning.innerHTML = "";
              const warnIcon = svgIcon(ICON_WARNING);
              warnIcon.style.cssText = "width:16px;height:16px;flex-shrink:0;margin-top:1px;";
              const warnText = document.createElement("span");
              warnText.textContent =
                "Il server presenta una chiave diversa. Verifica la nuova impronta con l’amministratore prima di accettarla.";
              const flex = document.createElement("div");
              flex.style.cssText = "display:flex;gap:8px;align-items:flex-start;";
              flex.append(warnIcon, warnText);
              hkcWarning.appendChild(flex);
              if (result.hostKeyFingerprint) {
                fpEl.style.display = "block";
                fpEl.textContent = `Nuova impronta della chiave: ${result.hostKeyFingerprint}`;
                trustKeyBtnContainer.style.display = "inline-flex";
                trustKeyHandle.update({ disabled: false });
              }
              setInlineMessage(msgEl, "error", "Connessione bloccata. Verifica e accetta la nuova chiave prima di continuare.");
              saveHandle.update({ disabled: true });
            } else if (result.ok) {
              setInlineMessage(msgEl, "success", "Connessione verificata.");
              if (result.hostKeyFingerprint) {
                fpEl.style.display = "block";
                fpEl.textContent = `Chiave del server: ${result.hostKeyFingerprint}`;
              }
              trustKeyBtnContainer.style.display = "none";
              saveHandle.update({ disabled: false });
            } else {
              setInlineMessage(msgEl, "warning", result.error ?? "Verifica le credenziali. La chiave del server è stata verificata.");
              if (result.hostKeyFingerprint) {
                fpEl.style.display = "block";
                fpEl.textContent = `Chiave del server: ${result.hostKeyFingerprint}`;
              }
              trustKeyBtnContainer.style.display = "none";
              saveHandle.update({ disabled: false });
            }
          } catch (err: unknown) {
            setInlineMessage(msgEl, "error", err instanceof Error ? err.message : "Errore sconosciuto.");
          } finally {
            isTesting = false;
            for (const input of profileInputs) input.disabled = false;
            temporaryHandle?.update({ disabled: hostKeyBlocked });
            testHandle.update({ disabled: false, label: "Verifica connessione" });
          }
        },
      },
      { signal: dialogSignal }
    );

    const trustKeyHandle = ctx.ui.mountButton(
      trustKeyBtnContainer,
      {
        label: "Accetta nuova chiave e connetti",
        variant: "secondary",
        size: "sm",
        onClick: async () => {
          const fingerprint = lastTestResult?.hostKeyFingerprint;
          if (!hostKeyBlocked || !fingerprint) return;

          trustKeyHandle.update({ disabled: true, label: "Aggiornamento chiave…" });
          for (const input of profileInputs) input.disabled = true;
          try {
            await onSave(createProfile(fingerprint));
            dialogHandle?.dispose();
          } catch (err: unknown) {
            for (const input of profileInputs) input.disabled = false;
            setInlineMessage(msgEl, "error", err instanceof Error ? err.message : "Impossibile aggiornare la chiave del server.");
            trustKeyHandle.update({ disabled: false, label: "Accetta nuova chiave e connetti" });
          }
        },
      },
      { signal: dialogSignal }
    );

    function createProfile(knownHostFingerprint?: string): SshProfile {
      const displayName = displayNameInput.value.trim();
      const host = hostInput.value.trim();
      const port = parseInt(portInput.value, 10);
      const username = usernameInput.value.trim();
      const authMethod = authMethodSelect.value as "key" | "password";
      return {
        type: "ssh",
        id: existingProfile?.id ?? generateId(),
        displayName,
        host,
        port,
        username,
        authMethod,
        keyPath: authMethod === "key" ? (keyPathInput.value.trim() || undefined) : undefined,
        initialDirectory: dirInput.value.trim() || undefined,
        knownHostFingerprint: knownHostFingerprint ?? existingProfile?.knownHostFingerprint,
        createdAt: existingProfile?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }

    if (!isEdit) {
      temporaryHandle = ctx.ui.mountButton(
        temporaryBtnContainer,
        {
          label: "Connetti senza salvare",
          variant: "secondary",
          size: "sm",
          onClick: async () => {
            if (isTesting || hostKeyBlocked) return;
            const profile = createProfile(lastTestResult?.hostKeyFingerprint);
            if (!profile.displayName || !profile.host || !profile.username || !Number.isInteger(profile.port) || profile.port < 1 || profile.port > 65535) {
              setInlineMessage(msgEl, "error", "Nome, host, porta valida e utente sono obbligatori.");
              return;
            }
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
      );
    }

    const saveHandle = ctx.ui.mountButton(
      saveBtnContainer,
      {
        label: isEdit ? "Salva" : "Salva e connetti",
        variant: "default",
        size: "sm",
        onClick: async () => {
          if (hostKeyBlocked) {
            setInlineMessage(msgEl, "error", "Prima di salvare devi verificare la nuova chiave del server.");
            return;
          }
          const profile = createProfile(lastTestResult?.hostKeyFingerprint);

          if (!profile.displayName || !profile.host || !profile.username || isNaN(profile.port)) {
            setInlineMessage(msgEl, "error", "Nome, host, porta e utente sono obbligatori.");
            return;
          }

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

    return () => {
      testHandle.dispose();
      trustKeyHandle.dispose();
      temporaryHandle?.dispose();
      saveHandle.dispose();
    };
  }

  dialogHandle = ctx.ui.openDialog(
    {
      title: isEdit ? "Modifica connessione SSH" : "Nuova connessione SSH",
      content: (container, dialogSignal) => {
        return buildContent(container, dialogSignal);
      },
    },
    { signal }
  );
}

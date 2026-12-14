import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const mainPath = new URL("../src/main.ts", import.meta.url);
const screenPath = new URL("../src/ui/connection-manager/index.ts", import.meta.url);
const pickerPath = new URL("../src/main.ts", import.meta.url);
const dockerDialogPath = new URL("../src/ui/connection-manager/docker-dialog.ts", import.meta.url);
const sshDialogPath = new URL("../src/ui/connection-manager/ssh-dialog.ts", import.meta.url);
const backendPath = new URL("../src/backend/connection-manager.ts", import.meta.url);
const terminalPath = new URL("../src/backend/terminal-manager.ts", import.meta.url);
const stylesPath = new URL("../src/styles.css", import.meta.url);

test("connection screen keeps its heading and choices in one centered layout", async () => {
  const [main, screen, styles] = await Promise.all([
    readFile(mainPath, "utf8"),
    readFile(screenPath, "utf8"),
    readFile(stylesPath, "utf8"),
  ]);

  assert.doesNotMatch(main, /placeholderTitle\.textContent = "Scegli una connessione"/);
  assert.match(screen, /slp-connection-header/);
  assert.match(screen, /slp-connection-cards/);
  assert.match(screen, /Connessioni salvate/);
  assert.match(styles, /\.lh-root \.slp-connection-manager/);
  assert.match(styles, /\.slp-connection-cards[\s\S]*?@media/);
});

test("new Docker and SSH connections can start without saving a profile", async () => {
  const [screen, dockerDialog, sshDialog, backend, terminal] = await Promise.all([
    readFile(screenPath, "utf8"),
    readFile(dockerDialogPath, "utf8"),
    readFile(sshDialogPath, "utf8"),
    readFile(backendPath, "utf8"),
    readFile(terminalPath, "utf8"),
  ]);

  assert.match(screen, /cm-connect-temporary/);
  assert.match(dockerDialog, /Connetti senza salvare/);
  assert.match(sshDialog, /Connetti senza salvare/);
  assert.match(backend, /cm-connect-temporary/);
  assert.match(backend, /setActiveConnection\(conn, /);
  const temporaryHandler = backend.match(/ctx\.handle\("cm-connect-temporary",[\s\S]*?\n    \}\)\n  \);/)?.[0] ?? "";
  assert.match(temporaryHandler, /setActiveConnection\(/);
  assert.doesNotMatch(temporaryHandler, /persistActiveConnection\(/);
  assert.match(terminal, /getActiveConnection\(workspaceId\)/);
});

test("container picker uses a bounded list of accessible buttons", async () => {
  const [main, styles] = await Promise.all([
    readFile(pickerPath, "utf8"),
    readFile(stylesPath, "utf8"),
  ]);

  assert.match(main, /slp-container-picker/);
  assert.match(main, /slp-container-list/);
  assert.match(main, /row\.type = "button"/);
  assert.match(styles, /\.lh-root\.slp-container-picker\s*\{/);
  assert.match(styles, /\.lh-root \.slp-container-list\s*\{[^}]*max-height:/s);
});

test("container picker uses the host dialog surface instead of painting a second background", async () => {
  const styles = await readFile(stylesPath, "utf8");

  assert.match(styles, /\.lh-root\.slp-container-picker\s*\{[^}]*height:\s*auto;[^}]*background-color:\s*transparent;/s);
});

test("cancelling the container picker rolls back a newly selected connection", async () => {
  const main = await readFile(mainPath, "utf8");

  assert.match(main, /if \(!containerId\)\s*\{\s*if \(!context\.signal\.aborted && disconnectOnPickerCancel\) handleDisconnect\(\);\s*return;\s*\}/);
  assert.match(main, /launchTerminal\(conn, connectionAttempt\.signal, true\)/);
});

test("a failed disconnect reports it and leaves the workspace usable", async () => {
  const main = await readFile(mainPath, "utf8");
  const disconnect = main.match(/function handleDisconnect\([\s\S]*?\n      \}\n/)?.[0] ?? "";

  assert.match(disconnect, /connectionAttempt = new AbortController\(\);\s*showWorkspaceError\("Impossibile disconnettersi\./);
  // The error hides the terminal launcher pill; dismissing it must bring the pill back.
  assert.match(main, /onClick: \(\) => \{\s*clearWorkspaceError\(\);\s*if \(!terminalPanel\) showTerminalLauncher\(\);/);
  assert.doesNotMatch(main, /slp-open-terminal-btn/);
});

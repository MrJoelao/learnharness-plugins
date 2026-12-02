# Technical Decisions – ShellDesk

## 1. Secret Handling

### SSH Passwords
SSH passwords are **never persisted** to disk. Password authentication is interactive: OpenSSH prompts inside the terminal session. The plugin does not read, pass, or store the password. Host-key verification remains mandatory.

### SSH Private Keys
Only the **file path** to the private key is stored (e.g. `~/.ssh/id_rsa`). The key file content is never read, copied, or stored by the plugin. The SSH CLI reads the file directly at connection time using its own permission model.

### SDK Keystore
The LearnHarness Plugin SDK (`learnharness-plugin-api`) does **not** expose a secure keystore or secrets manager API in this version. The only writable storage API is `ctx.dataDirectory` (a plain filesystem directory). Secrets stored there would be plaintext JSON — unacceptable for passwords or private keys. This gap is mitigated by the approach above (paths only, no passwords to disk).

## 2. Docker Transport: child_process docker CLI

**Decision:** Use Node `child_process.execFile("docker", ...)` rather than a third-party library such as `dockerode`.

**Rationale:**
- **Zero extra dependencies.** The plugin system bundles code into a CJS file; each dependency adds bundle size and supply-chain risk.
- **Context-aware.** `docker --context <name>` and `docker -H <endpoint>` are first-class CLI flags and work correctly with any Docker context, TLS, or socket config the user has set up system-wide.
- **No unauthenticated TCP.** We pass the endpoint string as-is from user input. The user must set up TLS at the system level for TCP connections; we do not add certificate flags automatically, nor do we disable verification.
- **Limitation:** Requires `docker` CLI to be in `$PATH`. Documented in error messages returned to the user.

## 3. SSH Transport: child_process ssh + ssh-keyscan

**Decision:** Use `ssh-keyscan` for host-key fingerprint retrieval and `ssh -o BatchMode=yes` for a connectivity test, rather than the `ssh2` npm library.

**Rationale:**
- **Zero extra dependencies.** Same reasoning as Docker.
- **Respects system ssh_config.** The system OpenSSH client honours `~/.ssh/config`, system-level `known_hosts`, ProxyJump, etc. — a custom library would need to replicate all of this.
- **Host key TOFU.** We collect the fingerprint via `ssh-keyscan` and compare it to the stored `knownHostFingerprint`. If the fingerprint changes, we block the connection and show an explicit warning. This is enforced both in the backend and surfaced clearly in the dialog UI.
- **No `StrictHostKeyChecking=no` for real connections.** We pass it only during the test-phase fingerprint scan (a read-only operation). Actual `ssh` connections in Task 2 will use `StrictHostKeyChecking=accept-new` or rely on the user's existing `known_hosts`.
- **Limitation:** Requires `ssh` and `ssh-keyscan` in `$PATH` (standard on Linux/macOS). Documented in error messages.

## 4. SDK APIs Used

| API | Usage |
|---|---|
| `ctx.handle(name, handler)` | Register all `cm:*` backend operations |
| `ctx.dataDirectory` | Persist profile JSON files (`cm-profiles.json`, `cm-active.json`) |
| `ctx.registerMode(definition)` | Register the shelldesk-mode |
| `ctx.ui.openDialog(props, options)` | Docker and SSH connection dialogs |
| `ctx.ui.mountButton(container, props, options)` | All action buttons (test, save, connect, disconnect, delete) |
| `ctx.call<T>(operation, input)` | Frontend → backend bridge for all cm: operations |
| `context.signal` | Abort signal for all mount/widget lifetimes |

## 6. Contextual Assistant (Task 4)

**Verified SDK surface:** frontend `PluginFrontendContext` does not expose raw model execution. The backend `PluginBackendContext` exposes `inference.catalog()`, `inference.stream({ model, context, purpose, options, signal })`, `events.emit(topic, data)`, and `handle(name, handler)`. The frontend uses `ctx.call(...)` for request/cancel/catalog operations and `ctx.onNotification(...)` for live deltas. Notifications are not durable or replayed, so an assistant run belongs to the active workspace view and is cooperatively cancelled when that view is disposed.

**UI:** `ctx.ui.mountModelPicker`, `mountThinkingPicker`, `mountComposer`, and `mountMarkdown` are available and used. Model selection comes from the host catalog; there is no silent provider/model fallback. Calls use `purpose: "user"` and require an explicit composer send.

**Context contract:** each request uses one system message for read-only and untrusted-data instructions and a user message containing the question plus the active PDF context and/or recent terminal output. At most the latest eight chat messages are included. PDF context is the active document's extracted visible pages plus the PDF module's one-page margin, capped at 18,000 characters. Terminal output is excluded by default, only recent rendered output is exposed when opted in, capped at 4,000 characters, and common credential patterns/private-key blocks are redacted. The sent context is shown in the expandable preview. No commands/tools are attached to inference.

**Limits:** selected PDF text is not currently exposed by the canvas-based viewer; the context therefore includes extracted page text only. Credential redaction catches common patterns, not every possible secret format, so the preview remains visible before the user sends. The assistant transcript is in-memory for the current view and is not persisted.

## 7. Workspace Integration and Lifecycle (Task 6)

**Workspace storage:** use `PluginWorkspaceRendererContext.storage` for a versioned `shelldesk-workspace-state` record containing assistant preferences, assistant panel width, and PDF tab names/page/zoom plus active name. PDF bytes and paths are not written there. Open PDF bytes are stored separately in a local IndexedDB cache when the default-on `rememberOpenPdfs` setting is enabled. The plugin does not encrypt this local cache or send it to the backend. Disabling the setting clears the cache. The persisted active connection is managed by Task 1 and contains only the secret-stripped profile metadata; passwords and terminal sessions are not persisted.

**Ownership:** the workspace renderer owns the PDF viewer, assistant, terminal panel, and resize listeners. Page/tab/context changes update workspace metadata. Leaving the renderer flushes the metadata and closes the terminal process/stream; hiding or resizing the floating panel and changing PDF tabs do not close the session. A container-selection dialog is scoped to its connection attempt and is cancelled on disconnect or a newer attempt.

**Migration:** current workspace metadata uses `version: 1`; unknown or malformed values are ignored and defaults are used. No PTY/session identifier is stored because sessions cannot be restored after backend restart.

## 8. AI Command Handoff (Task 5)

Only explicitly labelled shell code fences (`bash`, `sh`, `shell`, `zsh`, or `fish`) receive handoff controls. Copy preserves the suggested text. Insert uses xterm's paste path, requires the same ready terminal session that was active when the question was sent, rejects control characters and multiline/oversized snippets, and never appends Enter. There is no Execute action in this release; execution remains the learner's own terminal action.

## 5. Blocks and Limitations

| Issue | Impact | Mitigation |
|---|---|---|
| No SDK keystore | SSH passwords cannot be persisted securely | Passwords are session-only, not saved |
| `BatchMode=yes` SSH test cannot authenticate with passwords | Test reports that host key was verified and defers authentication to the terminal | OpenSSH prompts interactively; no `sshpass` installation required |
| Docker TCP without TLS | Potential insecure connection | User must configure TLS at system level; we do not add `--tls` flags automatically |
| `ssh-keygen -l -f /dev/stdin` may not be available on all systems | Fingerprint display may fail | Error is non-fatal; test continues |
| `ctx.ui.openDialog` content API uses `PluginUiContent` with function signature | Dialog cleanup returned from content function | Properly returned from content mount function |

## 9. Local Document Editor

The document workspace uses CodeMirror 6 directly, bundled into the frontend by esbuild. CodeMirror lives in a Shadow DOM so its generated styles do not leak into LearnHarness or other plugin surfaces. Markdown, JSON, JavaScript/TypeScript, and Python receive language support; other accepted text formats use plain text.

PDFs and text files are opened through the standard HTML file input (`<input type="file">`), which works in the LearnHarness runtime and is invoked directly from the user's gesture. Opening does not depend on the File System Access API, which can block `FileSystemFileHandle.getFile()` in some runtime contexts. Saving a text file uses `window.showSaveFilePicker()` and suggests the original name as the destination; users can select the original file to replace it. If writing is unavailable or denied, the plugin downloads a copy and states that the original was not changed.

Accepted text extensions include `.txt`, `.md`, `.markdown`, `.mdx`, `.json`, `.yaml`, `.yml`, `.toml`, `.ini`, `.csv`, `.log`, `.xml`, `.html`, `.htm`, `.css`, `.js`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.jsx`, `.py`, `.sh`, `.bash`, `.zsh`, `.sql`, `.conf`, `.properties`, `.env`, `.gitignore`, `.dockerignore`, `.editorconfig`, `.npmrc`, and common extensionless names (`Dockerfile`, `Makefile`, `LICENSE`, `README`). Text must be valid UTF-8 and no larger than 2 MiB. The workspace permits up to 10 open documents total.

The local PDF cache stores document bytes by open-tab ID so PDFs, page position, zoom, and the active tab can be restored without a file-picker prompt. The default-on setting is shown in plugin settings; turning it off removes cached PDF bytes. Text files are not cached, and text documents are not added to AI context. Dirty tabs prompt before being discarded; an app-level `beforeunload` guard also protects dirty buffers when the window closes.

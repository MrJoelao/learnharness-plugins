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
- **No unauthenticated TCP.** `tcp://` endpoints are only accepted through a named context. With the default endpoint and no context, a `DOCKER_HOST` that is not `unix://`, `npipe://`, `ssh://` or `fd://` (a value without a scheme is TCP) is refused unless `DOCKER_TLS_VERIFY` is non-empty. The contents of a named context are not inspected for TLS; we neither add certificate flags nor disable verification.
- **Limitation:** Requires `docker` CLI to be in `$PATH`. Documented in error messages returned to the user.

## 3. SSH Transport: child_process ssh + ssh-keyscan

**Decision:** Use `ssh-keyscan` for host-key fingerprint retrieval and `ssh -o BatchMode=yes` for a connectivity test, rather than the `ssh2` npm library.

**Rationale:**
- **Zero extra dependencies.** Same reasoning as Docker.
- **ssh_config is resolved with `ssh -G`.** The host field may be a `Host` alias. `ssh -G` gives the real `hostname`, `port`, `hostkeyalias` and whether a `ProxyJump`/`ProxyCommand` applies. ssh itself still receives the alias, so the user's `Host` blocks keep applying. The user's `known_hosts` is never consulted or written for the destination.
- **Port 22 means "not set".** `-p` beats `Port` in ssh_config and 22 is the form's default, so `-p` is passed only for other ports. An alias with its own `Port` works with the default; the cost is that 22 cannot be forced over a configured port. The profile's user name always beats `User`, and its key path is added to the configured `IdentityFile`s.
- **Direct destinations use `ssh-keyscan`** on the resolved address. The scanned line is renamed to the name ssh will look up (`hostkeyalias`, else `host` or `[host]:port`). OpenSSH takes `HostKeyAlias none` literally, as the name `none`, so ShellDesk does too. `ssh-keyscan` ignores other options such as `BindAddress` or `KexAlgorithms`.
- **Behind `ProxyJump`/`ProxyCommand`, ssh learns the key.** `ssh-keyscan` cannot follow a proxy, so ssh runs against the destination with an empty temporary `UserKnownHostsFile`, `StrictHostKeyChecking=accept-new`, one plain host key type per check, and the recorded line is the scan result. The probe offers no credential (every method disabled, so only the `none` request is sent), runs no command (`-N`), and disables agent, X11, port and tunnel forwarding, `LocalCommand`, `RemoteCommand`, connection sharing and, where `ssh -G` reports it, `ForkAfterAuthentication`. A server that accepts `none` would stay connected, so the probe is ended two seconds after the key arrives. Rejected alternative: using the probe for direct hosts too, which would send the user name to an unverified server where `ssh-keyscan` sends nothing.
- **Jump hosts are verified by the user's own configuration.** Command-line `-o` options apply to the destination process only; the `ssh` that OpenSSH starts for `ProxyJump` gets just `-F`, user, port and the remaining jumps. Jump hosts therefore use the normal `known_hosts` and authentication settings. `ProxyCommand` and `Match exec` from the user's ssh_config run, as with plain `ssh`.
- **Limits behind a proxy.** The probe and the non-interactive runs have no terminal and set `SSH_ASKPASS_REQUIRE=never`, so every jump host must already be in `known_hosts` and authenticate without a prompt (ssh-agent or an unencrypted key); otherwise the check fails with ssh's own message, never as a changed key. A destination that only offers SHA-1 `ssh-rsa` signatures cannot be probed. `accept-new` needs OpenSSH 7.6.
- **Host key TOFU.** We store the fingerprint and key type, preferring ed25519, then ecdsa, then rsa on first use. `ssh-keyscan` (or the probe) connects once per key type and OpenSSH 9.8+ (`PerSourcePenalties`) blocks a client after a handful of unauthenticated connections, so a typed pin is scanned alone first (one connection) and a failed check makes at most five. A key that passed the check is reused for 60 seconds when opening sessions; the connection screen always scans, and ssh still verifies the server against the cached line. "Changed" is reported only for a different key of the stored type, or, for profiles saved without a type, when all three types were obtained and none matches. Anything else is an "incomplete scan": no connection and no offer to accept a key. Consequence: a server that permanently drops the stored key type (or a legacy profile on a server with fewer than three types whose key changed) needs a recreated profile.
- **No ssh_config bypass of the pin.** Verified invocations set `VerifyHostKeyDNS=no`, `NoHostAuthenticationForLocalhost=no` and `ControlPath=none`. `KnownHostsCommand=none` needs OpenSSH 8.5 and older clients reject unknown options, so it is added on macOS 12+ and wherever `ssh -G` reports a configured `KnownHostsCommand`, which proves support. `IgnoreUnknown` is not used because a command-line value would replace the user's own (for example `IgnoreUnknown UseKeychain`).
- **ssh_config must not break or widen non-terminal runs.** When ShellDesk passes a command and `ssh -G` reports a `RemoteCommand`, it adds `RemoteCommand=none`; a terminal without an initial directory keeps the configured one. For terminals, commands and the test login, a reported `ForkAfterAuthentication yes` is turned off and a `SessionType` of `none` or `subsystem` is reset to `default` (under `subsystem` the `RemoteCommand` is dropped too, as it names a subsystem). `ssh -G` itself refuses `ForkAfterAuthentication` without a command, so it is then repeated with the option off. Command execution and the test login clear forwardings and disable `LocalCommand`; the test login also disables agent and X11 forwarding, which command execution leaves to ssh_config.
- **Batch mode only without a terminal.** Tests and command execution use `BatchMode=yes`; interactive sessions do not, so OpenSSH can ask for a password or key passphrase.
- **Values are never options.** Host, username, key path, Docker context and container id beginning with `-` are rejected.
- **No `StrictHostKeyChecking=no` anywhere.** Test logins and sessions use `StrictHostKeyChecking=yes` with a temporary known_hosts holding only the matched key; ShellDesk never writes the destination to the user's `~/.ssh/known_hosts`. `accept-new` appears only in the credential-less probe, against its own temporary file. If no key can be obtained, no login is attempted.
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

**Context contract:** each request uses one system message for the permission-mode, pedagogical-mode and untrusted-data instructions and a user message containing the question plus the active document context and/or recent terminal output; closing tags of `<active_document>`, `<active_pdf>` and `<terminal_output>` inside their content are neutralized. At most the latest eight chat messages are included. PDF context is the active document's extracted visible pages plus the PDF module's one-page margin, capped at 18,000 characters. When the active tab is a text file in the CodeMirror editor, its current buffer (including unsaved changes) is sent as `<active_document name="…" dirty="true|false">`, passed through `redactSensitiveText()` and capped at `MAX_DOCUMENT_CHARS` (18,000). It follows the same "include PDF" toggle as the PDF. Terminal output is excluded by default, only recent rendered output is exposed when opted in, capped at 4,000 characters, and common credential patterns, URL credentials (`scheme://user:[REDACTED]@host`) and private-key blocks are redacted. The sent context is shown in the expandable preview. The tools attached to inference depend on the permission mode: `read_only` allows `read_pdf`, `web_search` and `web_fetch` and no commands; `confirm_commands` adds `exec_command` after user approval; `autonomous` adds it without approval. Tool calls are projected into the transcript as collapsible details with redacted, truncated arguments and output. Each assistant session registers its own agent definition, so tools resolve that workspace's PDF tab, connection and container (N1 isolation); `exec_command` and approvals refuse without a workspace.

**Active text document: on-send injection, no tool.** The text document is injected when the user sends, like the PDF. There is no `read_active_document` tool: the user sees exactly what is sent in the preview, and a tool would let the model read a buffer the user did not review.

**Sensitive-file exclusion.** `isSensitiveDocument` in `src/core/assistant-context.ts` excludes a document when its name is `.env`, `.env.*`, `.envrc`, `*.env`, `.npmrc`, `.netrc`, `.pgpass`, `.pypirc`, `.htpasswd`, `kubeconfig` or `id_rsa`/`id_dsa`/`id_ecdsa`/`id_ed25519` (with any suffix); ends in `.pem`, `.key`, `.p12`, `.pfx`, `.tfvars`, `.tfstate`, `.kdbx` or `.keystore`; contains `secret(s)`, `password(s)`, `passwd`, `token(s)`, `key(s)` or `credential(s)` as a whole token (`api-key.txt`, `aws_credentials`, but not `keyboard.md`); or its content contains a PEM `-----BEGIN … PRIVATE KEY-----` header. The check runs on the basename of the document path, so directories do not affect it. Such files still open and edit normally but are never sent; `describeAssistantContext`, shared by the preview and the real send, adds a notice instead of a source.

**Pedagogical modes.** `AssistantPedagogicalMode` is `socratic` (default), `scaffolding` or `copilot`, and appends mode-specific rules to the system instructions. Socratic guides with questions and terminal micro-experiments and withholds the ready-to-copy command until the student explicitly asks or has tried several times. Scaffolding gives a partial skeleton or numbered steps and checks understanding after each one. Copilot answers directly with commands and debugging. Socratic and scaffolding add an anti-substitution guardrail: even when the permission mode allows `exec_command`, the assistant uses commands only to inspect state or demonstrate a small step and does not execute the final solution unless the student explicitly asks. The mode is chosen from a composer chip (`ctx.ui.openMenu`), persisted in the global `assistant-settings.json` and in the workspace state, and is part of the agent-definition signature, so changing it re-registers the definition.

**Limits:** selected PDF text is not currently exposed by the canvas-based viewer; the context therefore includes extracted page text only. Credential redaction catches common patterns, not every possible secret format, so the preview remains visible before the user sends. The assistant transcript is in-memory for the current view and is not persisted. The backend builds the agent definition from the global `assistant-settings.json`, not from workspace state: a mode saved in a workspace applies only once it is written globally (the composer chip does this on selection). `permissionMode` has the same limitation.

## 7. Workspace Integration and Lifecycle (Task 6)

**Workspace storage:** use `PluginWorkspaceRendererContext.storage` for a versioned `shelldesk-workspace-state` record containing assistant preferences, assistant panel width, and PDF tab names/page/zoom plus active name. PDF bytes and paths are not written there. Open PDF bytes are stored separately in a local IndexedDB cache when the default-on `rememberOpenPdfs` setting is enabled. The plugin does not encrypt this local cache or send it to the backend. Disabling the setting clears the cache. The persisted active connections (one per workspace) contain only the secret-stripped profile metadata; passwords and terminal sessions are not persisted.

**Ownership:** the workspace renderer owns the PDF viewer, assistant, terminal panel, and resize listeners. Page/tab/context changes update workspace metadata. Leaving the renderer flushes the metadata; the backend keeps the terminal session, which is reattached only if connection type, profile and target (SSH host, port, user; Docker endpoint, context) still match. Hiding or resizing the floating panel and changing PDF tabs do not close the session. Disconnect closes that workspace's sessions of the profile only; profile deletion closes them in every workspace. Active connections are persisted per workspace in `cm-active.json` (`{ version: 2, workspaces }`). A workspace never inherits another's connection: `cm-get-active` without a workspace id returns null, and only profile deletion is global. The pre-v2 single-connection file is ignored on upgrade, so users reconnect once, and the first save overwrites it. Concurrent creations for the same workspace and target share one session. A container-selection dialog is scoped to its connection attempt and is cancelled on disconnect or a newer attempt.

**Migration:** current workspace metadata uses `version: 1`; unknown or malformed values are ignored and defaults are used. No PTY/session identifier is stored because sessions cannot be restored after backend restart.

## 8. AI Command Handoff (Task 5)

Only explicitly labelled shell code fences (`bash`, `sh`, `shell`, `zsh`, or `fish`) receive handoff controls. Copy preserves the suggested text. Insert uses xterm's paste path, requires the same ready terminal session that was active when the question was sent, rejects control characters and multiline/oversized snippets, and never appends Enter. These controls have no Execute action: a suggested block runs only when the learner runs it. Command execution by the assistant goes through the `exec_command` tool and its permission mode (Section 6).

## 5. Blocks and Limitations

| Issue | Impact | Mitigation |
|---|---|---|
| No SDK keystore | SSH passwords cannot be persisted securely | Passwords are session-only, not saved |
| `BatchMode=yes` SSH test cannot authenticate with passwords | Test reports that host key was verified and defers authentication to the terminal | OpenSSH prompts interactively; no `sshpass` installation required |
| Docker TCP inside a named context | The context may lack TLS | User must configure TLS in the context; we do not add `--tls` flags automatically |
| `ctx.ui.openDialog` content API uses `PluginUiContent` with function signature | Dialog cleanup returned from content function | Properly returned from content mount function |

## 9. Local Document Editor

The document workspace uses CodeMirror 6 directly, bundled into the frontend by esbuild. CodeMirror lives in a Shadow DOM so its generated styles do not leak into LearnHarness or other plugin surfaces. Markdown, JSON, JavaScript/TypeScript, and Python receive language support; other accepted text formats use plain text.

PDFs and text files are opened through the standard HTML file input (`<input type="file">`), which works in the LearnHarness runtime and is invoked directly from the user's gesture. Opening does not depend on the File System Access API, which can block `FileSystemFileHandle.getFile()` in some runtime contexts. Saving a text file uses `window.showSaveFilePicker()` and suggests the original name as the destination; users can select the original file to replace it. If writing is unavailable or denied, the plugin downloads a copy and states that the original was not changed.

Accepted text extensions include `.txt`, `.md`, `.markdown`, `.mdx`, `.json`, `.yaml`, `.yml`, `.toml`, `.ini`, `.csv`, `.log`, `.xml`, `.html`, `.htm`, `.css`, `.js`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.jsx`, `.py`, `.sh`, `.bash`, `.zsh`, `.sql`, `.conf`, `.properties`, `.env`, `.gitignore`, `.dockerignore`, `.editorconfig`, `.npmrc`, and common extensionless names (`Dockerfile`, `Makefile`, `LICENSE`, `README`). Text must be valid UTF-8 and no larger than 2 MiB. The workspace permits up to 10 open documents total.

The local PDF cache stores document bytes by open-tab ID so PDFs, page position, zoom, and the active tab can be restored without a file-picker prompt. The default-on setting is shown in plugin settings; turning it off removes cached PDF bytes. Text files are not cached. The active text document is added to AI context on send (Section 6). Dirty tabs prompt before being discarded; an app-level `beforeunload` guard also protects dirty buffers when the window closes.

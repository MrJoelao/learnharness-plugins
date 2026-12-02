import { basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export interface DocumentEditorHandle {
  getValue(): string;
  focus(): void;
  dispose(): void;
}

export function mountDocumentEditor(
  container: HTMLElement,
  fileName: string,
  initialValue: string,
  onChange: (value: string) => void,
  onSave: () => void,
): DocumentEditorHandle {
  const shadow = container.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    :host { display: block; width: 100%; height: 100%; min-width: 0; min-height: 0; }
    .cm-editor { height: 100%; color: var(--primary); background: var(--background); font-size: var(--text-base); }
    .cm-editor:focus, .cm-editor:focus-visible, .cm-editor.cm-focused { outline: none !important; }
    .cm-scroller { overflow: auto; font-family: var(--font-mono); line-height: 1.5; scrollbar-width: thin; scrollbar-color: var(--border) transparent; }
    .cm-content { padding: 16px; }
    .cm-editor .cm-gutters { color: var(--muted-foreground) !important; background: var(--card) !important; border-right: 1px solid var(--border) !important; }
    .cm-editor .cm-lineNumbers .cm-gutterElement { color: var(--muted-foreground) !important; }
    .cm-editor .cm-activeLineGutter { color: var(--primary) !important; background: color-mix(in srgb, var(--accent) 65%, transparent) !important; }
    .cm-activeLine { background: color-mix(in srgb, var(--accent) 65%, transparent); }
    .cm-cursor, .cm-dropCursor { border-left-color: var(--primary); }
    .cm-selectionBackground, .cm-focused .cm-selectionBackground { background: color-mix(in srgb, var(--primary) 22%, transparent) !important; }
  `;
  shadow.appendChild(style);

  const language = languageForFile(fileName);
  const view = new EditorView({
    state: EditorState.create({
      doc: initialValue,
      extensions: [
        basicSetup,
        ...(language ? [language] : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChange(update.state.doc.toString());
        }),
        EditorView.domEventHandlers({
          keydown(event) {
            if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return false;
            event.preventDefault();
            onSave();
            return true;
          },
        }),
      ],
    }),
    parent: shadow,
    root: shadow,
  });

  return {
    getValue: () => view.state.doc.toString(),
    focus: () => view.focus(),
    dispose: () => {
      view.destroy();
      shadow.replaceChildren();
    },
  };
}

function languageForFile(fileName: string) {
  const extension = fileName.toLowerCase().split(".").at(-1);
  if (extension === "md" || extension === "markdown" || extension === "mdx") return markdown();
  if (extension === "json") return json();
  if (extension === "js" || extension === "mjs" || extension === "cjs") return javascript();
  if (extension === "ts" || extension === "tsx") return javascript({ typescript: true, jsx: extension === "tsx" });
  if (extension === "jsx") return javascript({ jsx: true });
  if (extension === "py") return python();
  return null;
}

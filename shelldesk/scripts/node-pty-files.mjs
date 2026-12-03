import path from "node:path";

// Native addons, the macOS spawn-helper, and on Windows the DLLs and executables
// that conpty/winpty load or launch. Debug symbols and build leftovers stay out.
export function isNodePtyRuntimeFile(file) {
  return /\.(node|dll|exe)$/.test(file) || path.basename(file) === "spawn-helper";
}

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { mountConnectionStatusBar } from "../src/ui/connection-manager/status-bar.ts";
import type { ActiveConnection } from "../src/types/connection.ts";

/** Just enough DOM to see what is shown where. */
class Node {
  children: Node[] = [];
  parent: Node | null = null;
  hidden = false;
  className = "";
  textContent = "";
  style = {};
  classList = {
    toggle: (name: string, on: boolean) => {
      const names = this.className.split(" ").filter((other) => other && other !== name);
      this.className = (on ? [...names, name] : names).join(" ");
    },
  };
  setAttribute() {}
  private adopt(nodes: Node[]) {
    for (const node of nodes) {
      node.remove();
      node.parent = this;
    }
    return nodes;
  }
  append(...nodes: Node[]) { this.children.push(...this.adopt(nodes)); }
  appendChild(node: Node) { this.append(node); }
  prepend(node: Node) { this.children.unshift(...this.adopt([node])); }
  remove() {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
}

function mount(t: TestContext) {
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.document = { createElement: () => new Node(), querySelector: () => null };
  globals.window = { localStorage: { getItem: () => "0" } };
  t.after(() => { delete globals.document; delete globals.window; });
  const root = new Node();
  const ctx = { ui: { mountButton: () => ({ update() {}, dispose() {} }) } } as unknown as PluginFrontendContext;
  const handle = mountConnectionStatusBar(root as unknown as HTMLElement, ctx, new AbortController().signal, () => {});
  const bar = root.children[0]!;
  const workspace = new Node();
  root.append(workspace);
  const toggle = () => [...root.children, ...bar.children].find((node) => node.className.includes("slp-status-sidebar-toggle"))!;
  return { handle, root, bar, workspace, toggle };
}

const connection: ActiveConnection = {
  type: "local",
  profile: { type: "local", id: "l", displayName: "Local", createdAt: "", updatedAt: "" },
  connectedAt: "",
  meta: {},
};

test("the status bar stays out of the way until a connection exists", (t) => {
  const { handle, bar } = mount(t);
  assert.equal(bar.hidden, true);
  handle.update(connection);
  assert.equal(bar.hidden, false);
  handle.update(null);
  assert.equal(bar.hidden, true);
});

test("without the bar, the sidebar toggle floats after the screen so window dragging cannot cover it", (t) => {
  const { handle, root, bar, workspace, toggle } = mount(t);
  handle.update(null);
  assert.equal(toggle().parent, root);
  assert.ok(root.children.indexOf(toggle()) > root.children.indexOf(workspace));
  assert.match(toggle().className, /is-floating/);
  handle.update(connection);
  assert.equal(bar.children[0], toggle());
  assert.doesNotMatch(toggle().className, /is-floating/);
  handle.update(null);
  handle.dispose();
  assert.deepEqual(root.children, [workspace]);
});

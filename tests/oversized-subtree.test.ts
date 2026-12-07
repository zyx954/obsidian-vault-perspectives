import assert from "assert";

// Mock the 'obsidian' module before importing modules that depend on it.
// ExplorerObserver only needs TFolder/TAbstractFile for instanceof checks
// and Notice as a no-op; it imports VaultPerspectivesPlugin as a type only
// (`import type`), so main.ts is never evaluated here.
class MockTFolder {
  path: string;
  children: any[];
  constructor(path: string, children: any[] = []) {
    this.path = path;
    this.children = children;
  }
}
class MockTFile {
  path: string;
  constructor(path: string) {
    this.path = path;
  }
}

require.cache["obsidian"] = {
  id: "obsidian",
  filename: "obsidian",
  loaded: true,
  exports: {
    TFolder: MockTFolder,
    TFile: MockTFile,
    Notice: class Notice {
      constructor(_message: string, _duration?: number) {}
    }
  }
} as any;

const Module = require("module");
const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: any[]) {
  if (request === "obsidian") {
    return "obsidian";
  }
  return originalResolveFilename.call(this, request, ...rest);
};

import { ExplorerObserver } from "../src/explorer/ExplorerObserver";

console.log("Running oversized-subtree fallback tests...");

function makeFileItem(path: string, collapsed: boolean) {
  const item = {
    el: {} as any,
    collapsed,
    setCollapsed(next: boolean) {
      item.collapsed = next;
    }
  };
  return item;
}

function makeView(fileItems: Record<string, any>) {
  return {
    fileItems,
    tree: { infinityScroll: { invalidateAll: () => {}, compute: () => {} } }
  };
}

function makePlugin(root: MockTFolder, view: any, activeFilePath?: string) {
  return {
    app: {
      vault: { getRoot: () => root },
      workspace: {
        getActiveFile: () => (activeFilePath ? { path: activeFilePath } : null),
        getLeavesOfType: (type: string) => (type === "file-explorer" ? [{ view }] : [])
      }
    }
  };
}

// Case 1: a root-level folder expanded past the threshold gets collapsed.
{
  const bigChildren = Array.from({ length: 350 }, (_, i) => new MockTFile(`Big/f${i}.md`));
  const big = new MockTFolder("Big", bigChildren);
  const small = new MockTFolder("Small", [new MockTFile("Small/f.md")]);
  const root = new MockTFolder("", [big, small]);

  const fileItems: Record<string, any> = {
    Big: makeFileItem("Big", false),
    Small: makeFileItem("Small", false)
  };
  for (const f of bigChildren) fileItems[f.path] = makeFileItem(f.path, false);
  fileItems["Small/f.md"] = makeFileItem("Small/f.md", false);

  const view = makeView(fileItems);
  const observer = new ExplorerObserver(makePlugin(root, view) as any, {} as any);
  const changed = observer.collapseOversizedSubtrees();

  assert.strictEqual(changed, true, "Oversized root folder should be collapsed");
  assert.strictEqual(fileItems["Big"].collapsed, true, "Big should be collapsed");
  assert.strictEqual(fileItems["Small"].collapsed, false, "Small stays untouched");
}

// Case 2: the deepest offending folder is collapsed, not its ancestor.
{
  const hugeChildren = Array.from({ length: 350 }, (_, i) => new MockTFile(`Parent/Child/f${i}.md`));
  const child = new MockTFolder("Parent/Child", hugeChildren);
  const sibling = new MockTFile("Parent/note.md");
  const parent = new MockTFolder("Parent", [sibling, child]);
  const root = new MockTFolder("", [parent]);

  const fileItems: Record<string, any> = {
    Parent: makeFileItem("Parent", false),
    "Parent/Child": makeFileItem("Parent/Child", false),
    "Parent/note.md": makeFileItem("Parent/note.md", false)
  };
  for (const f of hugeChildren) fileItems[f.path] = makeFileItem(f.path, false);

  const view = makeView(fileItems);
  const observer = new ExplorerObserver(makePlugin(root, view) as any, {} as any);
  observer.collapseOversizedSubtrees();

  assert.strictEqual(fileItems["Parent/Child"].collapsed, true, "The actual oversized folder should collapse");
  assert.strictEqual(fileItems["Parent"].collapsed, false, "Its ancestor should stay expanded");
}

// Case 3: a folder on the active file's ancestor chain is never collapsed,
// even if it (or its child) is the one exceeding the threshold.
{
  const hugeChildren = Array.from({ length: 350 }, (_, i) => new MockTFile(`Parent/Child/f${i}.md`));
  const child = new MockTFolder("Parent/Child", hugeChildren);
  const parent = new MockTFolder("Parent", [child]);
  const root = new MockTFolder("", [parent]);

  const fileItems: Record<string, any> = {
    Parent: makeFileItem("Parent", false),
    "Parent/Child": makeFileItem("Parent/Child", false)
  };
  for (const f of hugeChildren) fileItems[f.path] = makeFileItem(f.path, false);

  const view = makeView(fileItems);
  const observer = new ExplorerObserver(
    makePlugin(root, view, "Parent/Child/f0.md") as any,
    {} as any
  );
  const changed = observer.collapseOversizedSubtrees();

  assert.strictEqual(changed, false, "Nothing should collapse on the active file's ancestor chain");
  assert.strictEqual(fileItems["Parent/Child"].collapsed, false);
  assert.strictEqual(fileItems["Parent"].collapsed, false);
}

// Case 4: a folder below the threshold is left alone.
{
  const smallChildren = Array.from({ length: 10 }, (_, i) => new MockTFile(`Folder/f${i}.md`));
  const folder = new MockTFolder("Folder", smallChildren);
  const root = new MockTFolder("", [folder]);

  const fileItems: Record<string, any> = { Folder: makeFileItem("Folder", false) };
  for (const f of smallChildren) fileItems[f.path] = makeFileItem(f.path, false);

  const view = makeView(fileItems);
  const observer = new ExplorerObserver(makePlugin(root, view) as any, {} as any);
  const changed = observer.collapseOversizedSubtrees();

  assert.strictEqual(changed, false);
  assert.strictEqual(fileItems["Folder"].collapsed, false);
}

console.log("✓ All oversized-subtree fallback tests passed successfully!");

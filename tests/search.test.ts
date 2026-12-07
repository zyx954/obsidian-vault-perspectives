import assert from "assert";
import Module from "module";

// Mock the 'obsidian' module before importing modules that depend on it
const mockTFolder = class TFolder {};
const mockTFile = class TFile {};

const originalResolveFilename = (Module as any)._resolveFilename;
(Module as any)._resolveFilename = function(request: string, parent: any, isMain: boolean, options: any) {
  if (request === "obsidian") {
    return "obsidian";
  }
  return originalResolveFilename.apply(this, arguments);
};

require.cache["obsidian"] = {
  id: "obsidian",
  filename: "obsidian",
  loaded: true,
  exports: {
    TFolder: mockTFolder,
    TFile: mockTFile,
    setIcon: () => {},
    Notice: class Notice {}
  }
} as any;

import { normalizeName, VaultSearchIndex } from "../src/search/VaultSearchIndex";
import { isPathInsidePerspective, searchPerspective, getAncestorPaths } from "../src/search/PerspectiveSearch";
import { SearchEntry } from "../src/search/search.types";

console.log("Running search & performance tests...");

// Mock classes for Obsidian structures since we run in Node.js environment
class MockFolder extends mockTFolder {
  path: string;
  name: string;
  parent: MockFolder | null;
  children: any[] = [];
  constructor(path: string, name: string, parent: MockFolder | null = null) {
    super();
    this.path = path;
    this.name = name;
    this.parent = parent;
  }
}

class MockFile extends mockTFile {
  path: string;
  name: string;
  parent: MockFolder | null;
  constructor(path: string, name: string, parent: MockFolder | null = null) {
    super();
    this.path = path;
    this.name = name;
    this.parent = parent;
  }
}

(async () => {
  try {
  // 1. Test case: Name Normalization
  assert.strictEqual(normalizeName("Hello WORLD  "), "hello world");
  assert.strictEqual(normalizeName("Ünïcode"), "ünïcode");
  // Unicode normalization (NFKC) test
  assert.strictEqual(normalizeName("①"), "1"); // ① is normalized to 1 under NFKC
  assert.strictEqual(normalizeName(""), "");

  // 2. Test case: Perspective boundary checks (isPathInsidePerspective)
  const workScopeLower = ["work", "areas/clients"];
  assert.strictEqual(isPathInsidePerspective("work", workScopeLower), true, "Selected folder itself should be inside");
  assert.strictEqual(isPathInsidePerspective("work/doc.md", workScopeLower), true, "Descendant file should be inside");
  assert.strictEqual(isPathInsidePerspective("work/sub/doc.md", workScopeLower), true, "Deep descendant file should be inside");
  assert.strictEqual(isPathInsidePerspective("areas/clients/folder", workScopeLower), true, "Descendant folder should be inside");
  assert.strictEqual(isPathInsidePerspective("areas", workScopeLower), false, "Ancestor folder should NOT be inside");
  assert.strictEqual(isPathInsidePerspective("life", workScopeLower), false, "Sibling folder should NOT be inside");
  assert.strictEqual(isPathInsidePerspective("workprojects", workScopeLower), false, "Unrelated folder starting with prefix should NOT be inside");
  assert.strictEqual(isPathInsidePerspective("", workScopeLower), false, "Root path should NOT be inside");

  // 3. Test case: Scoped query name matching
  const mockEntries: SearchEntry[] = [
    { path: "Work/Project A/status.md", pathLower: "work/project a/status.md", name: "status.md", normalizedName: "status.md", parentPath: "Work/Project A", type: "file" },
    { path: "Work/Project B/reports.pdf", pathLower: "work/project b/reports.pdf", name: "reports.pdf", normalizedName: "reports.pdf", parentPath: "Work/Project B", type: "file" },
    { path: "Life/Personal/status.md", pathLower: "life/personal/status.md", name: "status.md", normalizedName: "status.md", parentPath: "Life/Personal", type: "file" },
    { path: "Archive/old_report.md", pathLower: "archive/old_report.md", name: "old_report.md", normalizedName: "old_report.md", parentPath: "Archive", type: "file" },
    { path: "Work/Project A", pathLower: "work/project a", name: "Project A", normalizedName: "project a", parentPath: "Work", type: "folder" }
  ];

  // 3. Test case: Scoped query name matching
  assert.deepStrictEqual(getAncestorPaths("A/B/C"), ["A/B", "A"]);
  assert.deepStrictEqual(getAncestorPaths("A"), []);

  // Switch perspective scoped queries
  const workResults = searchPerspective("status", ["Work"], false, mockEntries, "exact-name");
  assert.strictEqual(workResults.matched.size, 1, "Should return 1 match under Work perspective");
  assert.ok(workResults.matched.has("Work/Project A/status.md"));
  assert.ok(workResults.ancestors.has("Work/Project A"));
  assert.ok(workResults.ancestors.has("Work"));

  const globalResults = searchPerspective("status", [], true, mockEntries, "exact-name");
  assert.strictEqual(globalResults.matched.size, 2, "Should return 2 matches under Global perspective");

  // Match only name, not parent path
  const reportResults = searchPerspective("Project", ["Work"], false, mockEntries, "exact-name");
  assert.strictEqual(reportResults.matched.size, 1, "Should only match entry containing name 'Project' (not parent path)");
  assert.ok(reportResults.matched.has("Work/Project A"));
  assert.ok(!reportResults.matched.has("Work/Project A/status.md"), "Folder match should not automatically match children");

  // folder-scope mode tests
  const mockFolderEntries: SearchEntry[] = [
    { path: "Root", pathLower: "root", name: "Root", normalizedName: "root", parentPath: "", type: "folder" },
    { path: "Root/Ledger analysis", pathLower: "root/ledger analysis", name: "Ledger analysis", normalizedName: "ledger analysis", parentPath: "Root", type: "folder" },
    { path: "Root/Ledger analysis/README.md", pathLower: "root/ledger analysis/readme.md", name: "README.md", normalizedName: "readme.md", parentPath: "Root/Ledger analysis", type: "file" },
    { path: "Root/Ledger analysis/Costs.md", pathLower: "root/ledger analysis/costs.md", name: "Costs.md", normalizedName: "costs.md", parentPath: "Root/Ledger analysis", type: "file" },
    { path: "Root/Other", pathLower: "root/other", name: "Other", normalizedName: "other", parentPath: "Root", type: "folder" },
    { path: "Root/Other/Ledger report.md", pathLower: "root/other/ledger report.md", name: "Ledger report.md", normalizedName: "ledger report.md", parentPath: "Root/Other", type: "file" },
    { path: "Root/Ledger tools", pathLower: "root/ledger tools", name: "Ledger tools", normalizedName: "ledger tools", parentPath: "Root", type: "folder" },
    { path: "Root/Ledger tools/script.ts", pathLower: "root/ledger tools/script.ts", name: "script.ts", normalizedName: "script.ts", parentPath: "Root/Ledger tools", type: "file" }
  ];

  const folderScopeResults = searchPerspective("Ledger", [], true, mockFolderEntries, "folder-scope");
  assert.ok(folderScopeResults.matchedFolderRoots.has("Root/Ledger analysis"));
  assert.ok(folderScopeResults.matchedFolderRoots.has("Root/Ledger tools"));
  assert.ok(!folderScopeResults.matchedFolderRoots.has("Root/Other/Ledger report.md"));

  // Compression verification
  const mockNestedEntries: SearchEntry[] = [
    { path: "Root/Ledger", pathLower: "root/ledger", name: "Ledger", normalizedName: "ledger", parentPath: "Root", type: "folder" },
    { path: "Root/Ledger/Ledger analysis", pathLower: "root/ledger/ledger analysis", name: "Ledger analysis", normalizedName: "ledger analysis", parentPath: "Root/Ledger", type: "folder" }
  ];
  const nestedResults = searchPerspective("Ledger", [], true, mockNestedEntries, "folder-scope");
  assert.strictEqual(nestedResults.matchedFolderRoots.size, 1);
  assert.ok(nestedResults.matchedFolderRoots.has("Root/Ledger"));
  assert.ok(!nestedResults.matchedFolderRoots.has("Root/Ledger/Ledger analysis"), "Should compress nested matches");

  // Visibility checks helper
  const checkFolderScopeVisible = (path: string, roots: string[]): boolean => {
    const pathLower = path.toLowerCase();
    return roots.some((root) => {
      const rootLower = root.toLowerCase();
      return (
        path === root ||
        pathLower.startsWith(rootLower + "/") ||
        rootLower.startsWith(pathLower + "/")
      );
    });
  };

  assert.ok(checkFolderScopeVisible("Root/Ledger analysis/README.md", ["Root/Ledger analysis"])); // Descendant
  assert.ok(checkFolderScopeVisible("Root", ["Root/Ledger analysis"])); // Ancestor
  assert.ok(checkFolderScopeVisible("Root/Ledger analysis", ["Root/Ledger analysis"])); // Equal
  assert.ok(!checkFolderScopeVisible("Root/Other/Ledger report.md", ["Root/Ledger analysis"])); // Unrelated sibling

  // 4. Test case: Index Incremental updating
  const mockApp = {
    vault: {
      getAllLoadedFiles: () => []
    },
    workspace: {
      onLayoutReady: (cb: () => void) => cb()
    }
  } as any;

  const searchIndex = new VaultSearchIndex(mockApp);
  // Directly load files and test index state
  const folder1 = new MockFolder("Work", "Work");
  const file1 = new MockFile("Work/A.md", "A.md", folder1);
  searchIndex.addFile(folder1 as any);
  searchIndex.addFile(file1 as any);

  let entries = searchIndex.getAllEntries();
  assert.strictEqual(entries.length, 2);
  assert.ok(entries.some(e => e.path === "Work/A.md"));

  // Rename
  const renamedFile1 = new MockFile("Work/B.md", "B.md", folder1);
  searchIndex.renameFile("Work/A.md", renamedFile1 as any);
  entries = searchIndex.getAllEntries();
  assert.strictEqual(entries.length, 2);
  assert.ok(!entries.some(e => e.path === "Work/A.md"));
  assert.ok(entries.some(e => e.path === "Work/B.md"));

  // Folder rename path propagation
  const folder2 = new MockFolder("Project", "Project");
  const file2 = new MockFile("Project/Doc.md", "Doc.md", folder2);
  const folder3 = new MockFolder("Project/Sub", "Sub", folder2);
  const file3 = new MockFile("Project/Sub/Doc.md", "Doc.md", folder3);

  searchIndex.addFile(folder2 as any);
  searchIndex.addFile(file2 as any);
  searchIndex.addFile(folder3 as any);
  searchIndex.addFile(file3 as any);

  const renamedFolder2 = new MockFolder("NewProject", "NewProject");
  searchIndex.renameFile("Project", renamedFolder2 as any);

  const postRenameEntries = searchIndex.getAllEntries();
  assert.ok(postRenameEntries.some(e => e.path === "NewProject"));
  assert.ok(postRenameEntries.some(e => e.path === "NewProject/Doc.md"));
  assert.ok(postRenameEntries.some(e => e.path === "NewProject/Sub"));
  assert.ok(postRenameEntries.some(e => e.path === "NewProject/Sub/Doc.md"));
  assert.ok(!postRenameEntries.some(e => e.path.startsWith("Project/")));

  // Delete
  searchIndex.removeFile("NewProject/Doc.md");
  assert.ok(!searchIndex.getAllEntries().some(e => e.path === "NewProject/Doc.md"));

  // 5. Test case: 40,000+ files scale performance test
  console.log("Constructing 40,000 mock search index entries...");
  const largeEntries: SearchEntry[] = [];
  for (let i = 0; i < 40000; i++) {
    const isDoc = i % 2 === 0;
    const path = isDoc ? `Work/Folder_${i % 500}/Document_${i}.md` : `Life/Personal/Item_${i}.png`;
    const name = isDoc ? `Document_${i}.md` : `Item_${i}.png`;
    largeEntries.push({
      path,
      pathLower: path.toLowerCase(),
      name,
      normalizedName: normalizeName(name),
      parentPath: isDoc ? `Work/Folder_${i % 500}` : "Life/Personal",
      type: isDoc ? "file" : "folder"
    });
  }

  // Exact name profiling
  const startTime = process.hrtime();
  const perfResults = searchPerspective("Document_1234", ["Work"], false, largeEntries, "exact-name");
  const diff = process.hrtime(startTime);
  const durationMs = (diff[0] * 1e9 + diff[1]) / 1e6;

  console.log(`- Exact name mode: query returned ${perfResults.matched.size} matches`);
  console.log(`- Exact name mode search took: ${durationMs.toFixed(2)} ms`);

  // Assert performance limits
  assert.ok(durationMs < 20, `Exact name mode must take < 20ms (actual: ${durationMs.toFixed(2)} ms)`);
  assert.strictEqual(perfResults.matched.size, 6);

  // Folder scope profiling
  const folderStartTime = process.hrtime();
  const folderPerfResults = searchPerspective("Item_23", [], true, largeEntries, "folder-scope");
  const folderDiff = process.hrtime(folderStartTime);
  const folderDurationMs = (folderDiff[0] * 1e9 + folderDiff[1]) / 1e6;

  console.log(`- Folder scope mode: matched ${folderPerfResults.matchedFolderRoots.size} folder roots`);
  console.log(`- Folder scope mode search took: ${folderDurationMs.toFixed(2)} ms`);

  assert.ok(folderDurationMs < 20, `Folder scope mode must take < 20ms (actual: ${folderDurationMs.toFixed(2)} ms)`);

  // 6. Real-time transient filter and debouncing tests
  console.log("Running real-time transient filter and debouncing tests...");
  // Mock window/document if needed
  (global as any).window = global;
  (global as any).document = {
    createElement: (tag: string) => {
      const el: any = {
        tagName: tag.toUpperCase(),
        classList: new Set(),
        children: [] as any[],
        appendChild: (child: any) => {
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        addEventListener: (evt: string, cb: any) => {
          el.listeners = el.listeners || {};
          el.listeners[evt] = cb;
        },
        addClass: (cls: string) => {
          el.classList.add(cls);
        },
        removeClass: (cls: string) => {
          el.classList.delete(cls);
        },
        setText: (txt: string) => {
          el.innerText = txt;
        },
        empty: () => {
          el.children = [];
          el.innerText = "";
        },
        setAttribute: (name: string, value: string) => {
          el.attributes = el.attributes || {};
          el.attributes[name] = value;
        },
        style: {},
        show: () => { el.style.display = ""; },
        hide: () => { el.style.display = "none"; },
        toggle: (show: boolean) => { el.style.display = show ? "" : "none"; },
        parentNode: null,
        after: () => {},
        blur: () => {},
        focus: () => {}
      };
      return el;
    }
  };
  // Obsidian's global element helpers
  (global as any).createEl = (tag: string) => (global as any).document.createElement(tag);
  (global as any).createDiv = () => (global as any).createEl("div");
  (global as any).HTMLElement = class {};
  (global as any).HTMLInputElement = class {};
  (global as any).HTMLButtonElement = class {};

  // Import ExplorerSearchPanel
  const { ExplorerSearchPanel } = require("../src/search/ExplorerSearchPanel");

  // Create store mock
  let saveCallbackCalls = 0;
  const mockPStore = {
    getActivePerspective: () => ({
      id: "test",
      name: "Test",
      selectedFolderPaths: ["Work"],
      sourceMode: "manual-folders",
      folderKeywords: [],
      excludedFolderPaths: []
    }),
    saveCallback: async () => {
      saveCallbackCalls++;
    },
    plugin: {
      observer: {
        syncCalls: 0,
        sync() {
          this.syncCalls++;
        }
      }
    }
  } as any;

  const mockIndex = {
    getAllEntries: () => [
      { path: "Work/A.md", pathLower: "work/a.md", name: "A.md", normalizedName: "a.md", parentPath: "Work", type: "file" },
      { path: "Work/B.md", pathLower: "work/b.md", name: "B.md", normalizedName: "b.md", parentPath: "Work", type: "file" },
      { path: "Life/C.md", pathLower: "life/c.md", name: "C.md", normalizedName: "c.md", parentPath: "Life", type: "file" }
    ]
  } as any;

  const searchPanel = new ExplorerSearchPanel(
    mockApp,
    mockPStore,
    mockIndex,
    () => mockPStore.plugin.observer.sync()
  );

  // Mount to a mock container
  const mockContainer = {
    classList: new Set(),
    addClass(cls: string) { this.classList.add(cls); },
    removeClass(cls: string) { this.classList.delete(cls); },
    querySelectorAll: () => []
  } as any;
  const mockToolbar = {
    after: () => {}
  } as any;

  searchPanel.mount(mockContainer, mockToolbar);

  // Assert input mount
  const panelUI = searchPanel.mountedPanels.get(mockContainer);
  assert.ok(panelUI);
  assert.strictEqual(panelUI.inputEl.placeholder, "Search files and folders...");
  assert.strictEqual(panelUI.inputEl.attributes["aria-label"], "Search files and folders");
  assert.strictEqual(panelUI.modeBtn.type, "button");
  assert.strictEqual(
    panelUI.modeBtn.attributes["aria-label"],
    "Search mode: exact name. Switch to folder scope"
  );

  // Test 10.1: Debounced input matching
  panelUI.inputEl.value = "a";
  panelUI.inputEl.listeners["input"]();
  panelUI.inputEl.value = "b";
  panelUI.inputEl.listeners["input"]();
  panelUI.inputEl.value = "c";
  panelUI.inputEl.listeners["input"](); // Multiple quick typings

  assert.strictEqual(mockPStore.plugin.observer.syncCalls, 0, "Observer sync should not be called synchronously during typing");

  // Wait 200ms for debounce
  await new Promise((resolve) => setTimeout(resolve, 200));

  assert.strictEqual(searchPanel.getAppliedQuery(), "c", "Debounced search should apply the final query");
  assert.strictEqual(mockPStore.plugin.observer.syncCalls, 1, "Observer sync should be called exactly once after debounce");

  // Test 10.2: Concurrency generation protection
  const origSearchPerspective = require("../src/search/PerspectiveSearch").searchPerspective;
  require("../src/search/PerspectiveSearch").searchPerspective = (query: string, ...args: any[]) => {
    if (query === "slow") {
      return { matched: new Set(["slow"]), ancestors: new Set(), matchedFolderRoots: new Set() };
    }
    return origSearchPerspective(query, ...args);
  };

  // Trigger "slow" query
  searchPanel.applyTransientFilter("slow", "exact-name");
  // Immediately trigger "fast" query
  searchPanel.applyTransientFilter("fast", "exact-name");

  assert.strictEqual(searchPanel.getAppliedQuery(), "fast");
  assert.strictEqual(searchPanel.getFilteredPaths().matched.has("slow"), false, "Obsolete query results must be discarded");

  // Restore searchPerspective
  require("../src/search/PerspectiveSearch").searchPerspective = origSearchPerspective;

  // Test 10.4: Empty query clearing
  panelUI.inputEl.value = "";
  panelUI.inputEl.listeners["input"]();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.strictEqual(searchPanel.getAppliedQuery(), "", "Empty input should clear applied query");
  assert.strictEqual(searchPanel.getFilteredPaths().matched.size, 0, "Cleared filter should yield empty results");

  // Test 10.5: Mode switching recalculation
  panelUI.inputEl.value = "a";
  panelUI.inputEl.listeners["input"]();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const currentSyncs = mockPStore.plugin.observer.syncCalls;

  // Toggle mode to folder-scope
  panelUI.modeBtn.listeners["click"]();
  assert.strictEqual(searchPanel.getFilterMode(), "folder-scope");
  assert.strictEqual(mockPStore.plugin.observer.syncCalls, currentSyncs + 1, "Mode switch must trigger sync immediately without waiting for typing");
  assert.strictEqual(
    panelUI.modeBtn.attributes["aria-label"],
    "Search mode: folder scope. Switch to exact name"
  );

  panelUI.modeBtn.listeners["click"]();
  assert.strictEqual(searchPanel.getFilterMode(), "exact-name");
  assert.strictEqual(mockPStore.plugin.observer.syncCalls, currentSyncs + 2);

  // Test 10.6: Dynamic resolver and save data isolation
  assert.strictEqual(saveCallbackCalls, 0, "Transient filter should never write settings or call saveData");

  searchPanel.unmountAll();

  console.log("✓ All search and performance tests passed successfully!");
} catch (error) {
  console.error("✗ Test failed:");
  console.error(error);
  process.exit(1);
}
})();

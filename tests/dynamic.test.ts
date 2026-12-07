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
    Notice: class Notice {},
    App: class App {}
  }
} as any;

import { PerspectiveStore } from "../src/perspective/PerspectiveStore";
import { VaultPerspectivesSettings } from "../src/perspective/perspective.types";
import {
  buildDynamicAncestorSet,
  resolveDynamicFolders,
  isPathVisibleInDynamicPerspective
} from "../src/perspective/DynamicFolderResolver";
import { DynamicPerspectiveRefreshService } from "../src/perspective/DynamicPerspectiveRefreshService";
import { SearchEntry } from "../src/search/search.types";
import { parseDisplayPathLines } from "../src/perspective/DisplayPathBatch";

console.log("Running dynamic folder perspectives tests...");

// Setup mock entries
const mockEntries: SearchEntry[] = [
  { path: "Projects/Ledger analysis", pathLower: "projects/ledger analysis", name: "Ledger analysis", normalizedName: "ledger analysis", parentPath: "Projects", type: "folder" },
  { path: "Projects/Ledger analysis/doc1.md", pathLower: "projects/ledger analysis/doc1.md", name: "doc1.md", normalizedName: "doc1.md", parentPath: "Projects/Ledger analysis", type: "file" },
  { path: "Archive/Ledger old backup", pathLower: "archive/ledger old backup", name: "Ledger old backup", normalizedName: "ledger old backup", parentPath: "Archive", type: "folder" },
  { path: "Archive/Ledger old backup/doc2.md", pathLower: "archive/ledger old backup/doc2.md", name: "doc2.md", normalizedName: "doc2.md", parentPath: "Archive/Ledger old backup", type: "file" },
  { path: "Projects/Plain project", pathLower: "projects/plain project", name: "Plain project", normalizedName: "plain project", parentPath: "Projects", type: "folder" },
  // Nested matching folders
  { path: "Finance/Ledger", pathLower: "finance/ledger", name: "Ledger", normalizedName: "ledger", parentPath: "Finance", type: "folder" },
  { path: "Finance/Ledger/Ledger analysis", pathLower: "finance/ledger/ledger analysis", name: "Ledger analysis", normalizedName: "ledger analysis", parentPath: "Finance/Ledger", type: "folder" }
];

(async () => {
  try {
    // 1. Test case: resolveDynamicFolders matching
    // Keywords NFKC/case insensitivity, OR matching
    const result1 = resolveDynamicFolders(["Ledger", "①"], [], mockEntries);
    // Matches: "Projects/Ledger analysis", "Archive/Ledger old backup", "Finance/Ledger", "Finance/Ledger/Ledger analysis"
    assert.strictEqual(result1.matchedFolderPaths.length, 4);
    assert.ok(result1.matchedFolderPaths.includes("Projects/Ledger analysis"));
    assert.ok(result1.matchedFolderPaths.includes("Archive/Ledger old backup"));
    assert.ok(result1.matchedFolderPaths.includes("Finance/Ledger"));

    // 2. Test case: root path compression
    // "Finance/Ledger" and "Finance/Ledger/Ledger analysis" both matched, but "Finance/Ledger" contains the other, so only "Finance/Ledger" should be effective root.
    assert.strictEqual(result1.effectiveMatchedRoots.length, 3);
    assert.ok(result1.effectiveMatchedRoots.includes("Projects/Ledger analysis"));
    assert.ok(result1.effectiveMatchedRoots.includes("Archive/Ledger old backup"));
    assert.ok(result1.effectiveMatchedRoots.includes("Finance/Ledger"));
    assert.ok(!result1.effectiveMatchedRoots.includes("Finance/Ledger/Ledger analysis"), "Nested match should be compressed");

    // 3. Test case: Exclusion rules
    const result2 = resolveDynamicFolders(["Ledger"], ["Archive/Ledger old backup"], mockEntries);
    assert.strictEqual(result2.matchedFolderPaths.length, 4, "Exclusions don't alter raw matches");
    assert.strictEqual(result2.includedCount, 3);
    assert.strictEqual(result2.excludedCount, 1);
    assert.ok(!result2.effectiveMatchedRoots.includes("Archive/Ledger old backup"), "Excluded folder should not be an effective root");

    // 4. Test case: isPathVisibleInDynamicPerspective
    // Roots: ["Projects/Ledger analysis", "Finance/Ledger"], Excluded: ["Archive/Ledger old backup"]
    const roots = new Set(["Projects/Ledger analysis".toLowerCase(), "Finance/Ledger".toLowerCase()]);
    const ancestors = buildDynamicAncestorSet(roots);
    const excluded = new Set(["Archive/Ledger old backup".toLowerCase()]);

    // Necessary ancestor of root is visible
    assert.strictEqual(isPathVisibleInDynamicPerspective("Projects", roots, ancestors, excluded), true);
    // Root itself is visible
    assert.strictEqual(isPathVisibleInDynamicPerspective("Projects/Ledger analysis", roots, ancestors, excluded), true);
    // Descendant of root is visible
    assert.strictEqual(isPathVisibleInDynamicPerspective("Projects/Ledger analysis/doc1.md", roots, ancestors, excluded), true);
    // Unrelated folder is hidden
    assert.strictEqual(isPathVisibleInDynamicPerspective("Projects/Plain project", roots, ancestors, excluded), false);
    // Excluded folder is hidden
    assert.strictEqual(isPathVisibleInDynamicPerspective("Archive/Ledger old backup", roots, ancestors, excluded), false);
    // Excluded folder descendant is hidden
    assert.strictEqual(isPathVisibleInDynamicPerspective("Archive/Ledger old backup/doc2.md", roots, ancestors, excluded), false);

    // 5. Test case: Empty keyword matches no folders
    const resultEmpty = resolveDynamicFolders([], [], mockEntries);
    assert.strictEqual(resultEmpty.matchedFolderPaths.length, 0);
    assert.strictEqual(
      isPathVisibleInDynamicPerspective("Projects/Ledger analysis", new Set(), new Set(), new Set()),
      false
    );

    // 6. Test case: Settings migration & lifecycle handlers
    const mockApp = {
      vault: {
        getAbstractFileByPath: () => null
      }
    } as any;

    let saved = false;
    const legacySettings: VaultPerspectivesSettings = {
      version: 1,
      activePerspectiveId: "work",
      perspectives: [
        {
          id: "work",
          name: "Work",
          selectedFolderPaths: ["Inbox"]
        } as any
      ],
      showHiddenCreationNotice: true
    };

    const store = new PerspectiveStore(mockApp, legacySettings, async () => {
      saved = true;
    });

    // Verify migration
    const workP = store.settings.perspectives[0];
    assert.strictEqual(workP.sourceMode, "manual-folders");
    assert.deepStrictEqual(workP.folderKeywords, []);
    assert.deepStrictEqual(workP.excludedFolderPaths, []);
    assert.strictEqual(saved, true, "Migration should trigger saveCallback");

    // Empty non-global perspectives must not hide the complete explorer during
    // startup. The store should fall back to the built-in Global perspective.
    const unsafeSettings: VaultPerspectivesSettings = {
      version: 1,
      activePerspectiveId: "empty",
      perspectives: [
        {
          id: "empty",
          name: "Empty",
          selectedFolderPaths: [],
          sourceMode: "manual-folders",
          folderKeywords: [],
          excludedFolderPaths: []
        },
        {
          id: "global",
          name: "All files",
          selectedFolderPaths: [],
          isGlobal: true,
          sourceMode: "manual-folders",
          folderKeywords: [],
          excludedFolderPaths: []
        }
      ],
      showHiddenCreationNotice: true
    };
    const unsafeStore = new PerspectiveStore(mockApp, unsafeSettings, async () => {});
    assert.strictEqual(unsafeStore.ensureSafeActivePerspective(), true);
    assert.strictEqual(unsafeStore.settings.activePerspectiveId, "global");
    assert.strictEqual(unsafeStore.settings.perspectives[1].name, "All files");

    const safeStore = new PerspectiveStore(mockApp, legacySettings, async () => {});
    assert.strictEqual(safeStore.ensureSafeActivePerspective(), false);
    assert.strictEqual(safeStore.settings.activePerspectiveId, "work");

    // Lifecycle updates: rename folders
    workP.excludedFolderPaths = ["Archive/Ledger old backup"];
    workP.selectedFolderPaths = ["Archive/Ledger old backup", "Projects"];

    await store.handleFolderRenamed("Archive/Ledger old backup", "History/Ledger old backup");
    assert.deepStrictEqual(workP.excludedFolderPaths, ["History/Ledger old backup"]);
    assert.deepStrictEqual(workP.selectedFolderPaths, ["History/Ledger old backup", "Projects"]);

    // Lifecycle updates: delete folder
    await store.handleFolderDeleted("History/Ledger old backup");
    assert.deepStrictEqual(workP.excludedFolderPaths, []);
    assert.deepStrictEqual(workP.selectedFolderPaths, ["Projects"]);

    // Batch input accepts one path per line, normalizes valid file/folder
    // paths, and skips missing paths, root, and duplicates without aborting.
    assert.deepStrictEqual(
      parseDisplayPathLines("  A/B  \n\n./A//C/\r\nMissing"),
      ["A/B", "./A//C/", "Missing"]
    );
    let batchSaveCount = 0;
    const batchFiles: Record<string, any> = {
      "A/B": { path: "A/B", children: [] },
      "A/C": { path: "A/C", children: [] },
      "note.md": { path: "note.md" },
      "Notes/Plan.md": { path: "Notes/Plan.md" },
      "LICENSE": { path: "LICENSE" }
    };
    const batchSettings: VaultPerspectivesSettings = {
      version: 1,
      activePerspectiveId: "batch",
      perspectives: [{
        id: "batch",
        name: "Batch",
        selectedFolderPaths: ["A/B"],
        sourceMode: "manual-folders",
        folderKeywords: [],
        excludedFolderPaths: []
      }],
      showHiddenCreationNotice: true
    };
    const batchStore = new PerspectiveStore({
      vault: {
        getAbstractFileByPath: (path: string) => batchFiles[path] || null
      }
    } as any, batchSettings, async () => { batchSaveCount++; });
    const batchResult = await batchStore.addExistingPaths("batch", [
      "A/B",
      "./A//C/",
      "A/C",
      "Missing",
      "note.md",
      "note.md",
      "Notes/Plan",
      "LICENSE",
      "/"
    ]);
    assert.deepStrictEqual(batchResult.addedPaths, ["A/C", "note.md", "Notes/Plan.md", "LICENSE"]);
    assert.deepStrictEqual(batchResult.duplicatePaths, ["A/B", "A/C", "note.md"]);
    assert.deepStrictEqual(batchResult.invalidPaths, ["Missing", "/"]);
    assert.deepStrictEqual(
      batchSettings.perspectives[0].selectedFolderPaths,
      ["A/B", "A/C", "note.md", "Notes/Plan.md", "LICENSE"]
    );
    assert.strictEqual(batchSaveCount, 1, "A valid batch should be persisted once");

    // 7. Test case: Mode toggles don't delete configuration
    workP.sourceMode = "manual-folders";
    workP.selectedFolderPaths = ["A"];
    workP.folderKeywords = ["kw"];
    workP.excludedFolderPaths = ["ex"];

    // Toggle modes and check properties are retained
    workP.sourceMode = "dynamic-folders";
    assert.deepStrictEqual(workP.selectedFolderPaths, ["A"]);
    workP.sourceMode = "manual-folders";
    assert.deepStrictEqual(workP.folderKeywords, ["kw"]);
    assert.deepStrictEqual(workP.excludedFolderPaths, ["ex"]);

    // DOM visibility checks must read the cached dynamic result. Repeated
    // checks must not rescan or copy the complete search index.
    let getEntriesCalls = 0;
    const cachedSettings: VaultPerspectivesSettings = {
      version: 1,
      activePerspectiveId: "dynamic",
      perspectives: [
        {
          id: "dynamic",
          name: "Dynamic",
          selectedFolderPaths: [],
          sourceMode: "dynamic-folders",
          folderKeywords: ["Ledger"],
          excludedFolderPaths: []
        },
        {
          id: "global",
          name: "Global",
          selectedFolderPaths: [],
          isGlobal: true,
          sourceMode: "manual-folders",
          folderKeywords: [],
          excludedFolderPaths: []
        }
      ],
      showHiddenCreationNotice: true
    };
    const cachedStore = new PerspectiveStore(mockApp, cachedSettings, async () => {});
    const mockSearchIndex = {
      getIsReady: () => true,
      getAllEntries: () => {
        getEntriesCalls++;
        return mockEntries;
      }
    } as any;
    cachedStore.setSearchIndex(mockSearchIndex);
    for (let i = 0; i < 500; i++) {
      cachedStore.isPathVisible("Projects/Ledger analysis/doc1.md");
    }
    assert.strictEqual(getEntriesCalls, 0, "Visibility checks must read cache and not call searchIndex at all");

    // Test 13.7: Startup without cache
    const stateNotResolved = cachedStore.getRefreshState("dynamic");
    assert.strictEqual(stateNotResolved.status, "not-resolved");
    assert.strictEqual(
      cachedStore.isPathVisible("Unrelated/file.md"),
      true,
      "An unresolved dynamic perspective must fail open"
    );

    const unresolvedStartupStore = new PerspectiveStore(
      mockApp,
      JSON.parse(JSON.stringify(cachedSettings)),
      async () => {}
    );
    assert.strictEqual(unresolvedStartupStore.ensureSafeActivePerspective(), true);
    assert.strictEqual(unresolvedStartupStore.settings.activePerspectiveId, "global");

    let prematureReads = 0;
    const loadingSearchIndex = {
      getIsReady: () => false,
      getAllEntries: () => {
        prematureReads++;
        return mockEntries;
      }
    } as any;
    const loadingRefreshService = new DynamicPerspectiveRefreshService(cachedStore, loadingSearchIndex);
    const loadingRefreshResult = await loadingRefreshService.refreshPerspective("dynamic");
    assert.strictEqual(loadingRefreshResult.success, false);
    assert.strictEqual(
      loadingRefreshResult.error,
      "Search index is still loading. Try again shortly."
    );
    assert.strictEqual(prematureReads, 0, "Refresh must not read an incomplete index");
    assert.strictEqual(cachedStore.settings.perspectives[0].resolutionCache, undefined);

    // Test 13.3: Manual refresh once
    const refreshService = new DynamicPerspectiveRefreshService(cachedStore, mockSearchIndex);
    const refreshRes = await refreshService.refreshPerspective("dynamic");
    assert.strictEqual(refreshRes.success, true);
    assert.strictEqual(getEntriesCalls, 1, "Resolver should be called exactly once during manual refresh");
    assert.strictEqual(refreshRes.matchedFolderCount, 4); // matching "Ledger" (4 folders matched)
    assert.strictEqual(refreshRes.effectiveRootCount, 3);

    const stateFresh = cachedStore.getRefreshState("dynamic");
    assert.strictEqual(stateFresh.status, "fresh");
    assert.strictEqual(stateFresh.pendingFolderChangeCount, 0);
    assert.strictEqual(cachedStore.ensureSafeActivePerspective(), false);

    const validCache = cachedStore.settings.perspectives[0].resolutionCache!;
    validCache.configFingerprint = "stale-config";
    assert.strictEqual(
      cachedStore.isPathVisible("Unrelated/file.md"),
      true,
      "A stale dynamic cache must fail open"
    );
    validCache.configFingerprint = "Ledger|";

    // Test 13.2: DOM sync does not resolve
    for (let i = 0; i < 500; i++) {
      cachedStore.isPathVisible("Projects/Ledger analysis/doc1.md");
    }
    assert.strictEqual(getEntriesCalls, 1, "DOM sync calls must not invoke resolver");

    // Test 13.1: Folder events do not resolve, only mark dirty
    cachedStore.markDynamicPerspectivesDirty();
    cachedStore.markDynamicPerspectivesDirty();
    const stateDirty = cachedStore.getRefreshState("dynamic");
    assert.strictEqual(stateDirty.status, "dirty");
    assert.strictEqual(stateDirty.pendingFolderChangeCount, 2);
    assert.strictEqual(getEntriesCalls, 1, "Folder events must not trigger Resolver calls");

    // Test 13.4: Repeat click / concurrency protection
    const p1 = refreshService.refreshPerspective("dynamic");
    const p2 = refreshService.refreshPerspective("dynamic");
    const [res1, res2] = await Promise.all([p1, p2]);
    assert.ok(res1.success || res2.success);
    assert.ok(!res1.success || !res2.success);
    assert.strictEqual(
      res1.success ? res2.error : res1.error,
      "Refresh already in progress"
    );

    // Test 13.6: Persisted cache reload
    const reloadedStore = new PerspectiveStore(mockApp, cachedSettings, async () => {});
    reloadedStore.setSearchIndex(mockSearchIndex);
    const stateReloaded = reloadedStore.getRefreshState("dynamic");
    assert.strictEqual(stateReloaded.status, "fresh", "Cache should be loaded at startup");
    assert.strictEqual(reloadedStore.isPathVisible("Projects/Ledger analysis/doc1.md"), true, "Visibility should be restored from cache");

    // Test 13.8: Configuration changes mark dirty but do not call Resolver
    cachedStore.markPerspectiveDirty("dynamic");
    const stateConfigDirty = cachedStore.getRefreshState("dynamic");
    assert.strictEqual(stateConfigDirty.status, "dirty");
    assert.strictEqual(getEntriesCalls, 2, "Config change should not trigger resolver calls");

    // 8. 40K performance benchmarking
    console.log("Running 40,000 items benchmark for dynamic perspectives...");
    const largeEntries: SearchEntry[] = [];

    // Construct 2,000 folders, 38,000 files
    for (let i = 0; i < 2000; i++) {
      largeEntries.push({
        path: `Folder_${i}`,
        pathLower: `folder_${i}`,
        name: `Folder_${i}`,
        normalizedName: `folder_${i}`,
        parentPath: "",
        type: "folder"
      });
    }
    for (let i = 0; i < 38000; i++) {
      largeEntries.push({
        path: `Folder_${i % 2000}/File_${i}.md`,
        pathLower: `folder_${i % 2000}/file_${i}.md`,
        name: `File_${i}.md`,
        normalizedName: `file_${i}.md`,
        parentPath: `Folder_${i % 2000}`,
        type: "file"
      });
    }

    const startTime = Date.now();
    const perfResult = resolveDynamicFolders(["folder_1", "folder_2"], ["Folder_10"], largeEntries);
    const elapsed = Date.now() - startTime;

    console.log(`- Folder index size: ${largeEntries.filter(e => e.type === "folder").length} entries`);
    console.log(`- Total files & folders: ${largeEntries.length} entries`);
    console.log(`- Matches found: ${perfResult.matchedFolderPaths.length}`);
    console.log(`- Excluded: ${perfResult.excludedCount}`);
    console.log(`- Effective roots: ${perfResult.effectiveMatchedRoots.length}`);
    console.log(`- Execution elapsed time: ${elapsed} ms`);

    console.log("✓ All dynamic perspective tests passed successfully!");
  } catch (err) {
    console.error("Test failed:", err);
    process.exit(1);
  }
})();

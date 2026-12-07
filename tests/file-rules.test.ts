import assert from "assert";
import Module from "module";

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
    TFolder: class TFolder {},
    TFile: class TFile {},
    setIcon: () => {},
    Notice: class Notice {},
    App: class App {}
  }
} as any;

import { PerspectiveStore } from "../src/perspective/PerspectiveStore";
import { PerspectiveDefinition, VaultPerspectivesSettings } from "../src/perspective/perspective.types";
import {
  buildDynamicAncestorSet,
  hasFileLevelRules,
  isPathVisibleInDynamicPerspective,
  matchesPropertyRule,
  resolveDynamicFolders
} from "../src/perspective/DynamicFolderResolver";
import {
  computeConfigFingerprint,
  DynamicPerspectiveRefreshService
} from "../src/perspective/DynamicPerspectiveRefreshService";
import { SearchEntry } from "../src/search/search.types";

console.log("Running file-level dynamic rule tests...");

function entry(path: string, type: "file" | "folder"): SearchEntry {
  const name = path.split("/").pop()!;
  const parentPath = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return {
    path,
    pathLower: path.toLowerCase(),
    name,
    normalizedName: name.normalize("NFKC").toLocaleLowerCase().trim(),
    parentPath,
    type
  };
}

const entries: SearchEntry[] = [
  entry("Mind", "folder"),
  entry("Mind/Fear", "folder"),
  entry("Mind/Fear/Fear index.md", "file"),
  entry("Mind/Fear/A fear mechanism.md", "file"),
  entry("Mind/Fear/Plain note.md", "file"),
  entry("Mind/Fear/attachment.png", "file"),
  entry("Mind/Archive", "folder"),
  entry("Mind/Archive/Old index.md", "file"),
  entry("Personal", "folder"),
  entry("Personal/Profile.md", "file"),
  entry("Personal/Diary.md", "file")
];

const frontmatter: Record<string, Record<string, unknown>> = {
  "Mind/Fear/A fear mechanism.md": { read_for: ["system"] },
  "Mind/Fear/Plain note.md": { read_for: "subsystem" },
  "Personal/Profile.md": { Read_For: ["self", "system"] },
  "Personal/Diary.md": { read_for: [] },
  "Mind/Archive/Old index.md": { read_for: ["system"] }
};
const getFrontmatter = (path: string) => frontmatter[path];

(async () => {
  try {
    // 1. Property rule semantics
    assert.strictEqual(matchesPropertyRule({ read_for: ["system"] }, { key: "read_for", value: "system" }), true);
    assert.strictEqual(matchesPropertyRule({ read_for: "system" }, { key: "read_for", value: "system" }), true, "Scalar values match");
    assert.strictEqual(matchesPropertyRule({ read_for: "subsystem" }, { key: "read_for", value: "system" }), false, "No substring matching");
    assert.strictEqual(matchesPropertyRule({ Read_For: ["system"] }, { key: "read_for", value: "system" }), true, "Keys are case-insensitive");
    assert.strictEqual(matchesPropertyRule({ level: "a" }, { key: "level", value: "A" }), true, "Values are case-insensitive");
    assert.strictEqual(matchesPropertyRule({ level: 3 }, { key: "level", value: "3" }), true, "Numbers compare as text");
    assert.strictEqual(matchesPropertyRule({ read_for: [] }, { key: "read_for", value: "" }), false, "Empty list is not a value");
    assert.strictEqual(matchesPropertyRule({ read_for: ["self"] }, { key: "read_for", value: "" }), true, "Empty rule value means any value");
    assert.strictEqual(matchesPropertyRule(undefined, { key: "read_for", value: "system" }), false);

    // 2. Folder-only calls keep their old results
    const folderOnly = resolveDynamicFolders(["Fear"], [], entries);
    assert.deepStrictEqual(folderOnly.matchedFolderPaths, ["Mind/Fear"]);
    assert.deepStrictEqual(folderOnly.matchedFilePaths, []);
    assert.deepStrictEqual(folderOnly.effectiveMatchedRoots, ["Mind/Fear"]);

    // 3. File keywords and property rules, OR-combined, with exclusions
    const fileResult = resolveDynamicFolders([], ["Mind/Archive"], entries, {
      fileKeywords: ["index"],
      propertyRules: [{ key: "read_for", value: "system" }],
      getFrontmatter
    });
    assert.deepStrictEqual(
      [...fileResult.matchedFilePaths].sort(),
      ["Personal/Profile.md", "Mind/Archive/Old index.md", "Mind/Fear/A fear mechanism.md", "Mind/Fear/Fear index.md"].sort()
    );
    assert.strictEqual(fileResult.excludedCount, 1, "Files in excluded folders are excluded");
    assert.deepStrictEqual(
      [...fileResult.effectiveMatchedRoots].sort(),
      ["Personal/Profile.md", "Mind/Fear/A fear mechanism.md", "Mind/Fear/Fear index.md"].sort()
    );

    // 4. Property rules without a frontmatter lookup are ignored
    const noLookup = resolveDynamicFolders([], [], entries, {
      propertyRules: [{ key: "read_for", value: "system" }]
    });
    assert.deepStrictEqual(noLookup.effectiveMatchedRoots, []);

    // 5. A file inside a matched folder is compressed into the folder root
    const mixed = resolveDynamicFolders(["Fear"], [], entries, {
      propertyRules: [{ key: "read_for", value: "system" }],
      getFrontmatter
    });
    assert.ok(mixed.effectiveMatchedRoots.includes("Mind/Fear"));
    assert.ok(!mixed.effectiveMatchedRoots.includes("Mind/Fear/A fear mechanism.md"));

    // 6. Visibility: matched files and their ancestors only
    const rootsLower = new Set(fileResult.effectiveMatchedRoots.map((p) => p.toLowerCase()));
    const ancestors = buildDynamicAncestorSet(rootsLower);
    const excluded = new Set(["Mind/Archive"]);
    const visible = (path: string) => isPathVisibleInDynamicPerspective(path, rootsLower, ancestors, excluded);
    assert.strictEqual(visible("Mind"), true);
    assert.strictEqual(visible("Mind/Fear"), true);
    assert.strictEqual(visible("Mind/Fear/A fear mechanism.md"), true);
    assert.strictEqual(visible("Mind/Fear/Plain note.md"), false);
    assert.strictEqual(visible("Mind/Fear/attachment.png"), false);
    assert.strictEqual(visible("Mind/Archive"), false);
    assert.strictEqual(visible("Personal/Diary.md"), false);

    // 7. Fingerprints of folder-only perspectives are unchanged
    const legacy: PerspectiveDefinition = {
      id: "x", name: "x", selectedFolderPaths: [], folderKeywords: ["b", "a"], excludedFolderPaths: ["z"]
    };
    assert.strictEqual(computeConfigFingerprint(legacy), "a,b|z");
    assert.strictEqual(computeConfigFingerprint({ ...legacy, fileKeywords: [], propertyRules: [] }), "a,b|z");
    assert.notStrictEqual(
      computeConfigFingerprint({ ...legacy, propertyRules: [{ key: "read_for", value: "system" }] }),
      "a,b|z"
    );
    assert.strictEqual(hasFileLevelRules(legacy), false);
    assert.strictEqual(hasFileLevelRules({ propertyRules: [{ key: " ", value: "x" }] }), false);
    assert.strictEqual(hasFileLevelRules({ fileKeywords: ["index"] }), true);

    // 8. Live refresh: saves and notifies only when roots change
    const settings: VaultPerspectivesSettings = {
      version: 1,
      activePerspectiveId: "system",
      perspectives: [
        {
          id: "system",
          name: "system",
          selectedFolderPaths: [],
          sourceMode: "dynamic-folders",
          folderKeywords: [],
          excludedFolderPaths: [],
          propertyRules: [{ key: "read_for", value: "system" }]
        },
        { id: "global", name: "Global", selectedFolderPaths: [], isGlobal: true }
      ],
      showHiddenCreationNotice: true
    };
    let saves = 0;
    const store = new PerspectiveStore({} as any, settings, async () => { saves++; });
    const searchIndex = { getIsReady: () => true, getAllEntries: () => entries } as any;
    store.setSearchIndex(searchIndex);
    let listenerCalls = 0;
    store.onChange(() => { listenerCalls++; });
    const service = new DynamicPerspectiveRefreshService(store, searchIndex, getFrontmatter);
    let liveCalls = 0;
    service.onLiveRootsChanged = () => { liveCalls++; };

    saves = 0;
    await service.refreshLivePerspectives();
    assert.strictEqual(saves, 1, "First live refresh writes the cache");
    assert.strictEqual(liveCalls, 1);
    assert.strictEqual(listenerCalls, 0, "Live refresh must not reset the explorer through change listeners");
    assert.strictEqual(store.isPathVisible("Mind/Fear/A fear mechanism.md"), true);
    assert.strictEqual(store.isPathVisible("Mind/Fear/Plain note.md"), false);

    await service.refreshLivePerspectives();
    assert.strictEqual(saves, 1, "Unchanged roots must not save again");
    assert.strictEqual(liveCalls, 1);

    frontmatter["Mind/Fear/Plain note.md"] = { read_for: ["system"] };
    await service.refreshLivePerspectives();
    assert.strictEqual(saves, 2);
    assert.strictEqual(liveCalls, 2);
    assert.strictEqual(store.isPathVisible("Mind/Fear/Plain note.md"), true);

    // Incremental check: typing that keeps a note's match state must not re-resolve
    const fresh = new DynamicPerspectiveRefreshService(store, searchIndex, getFrontmatter);
    const nameOf = (path: string) => path.split("/").pop()!.normalize("NFKC").toLocaleLowerCase().trim();
    const plain = "Mind/Fear/A fear mechanism.md";
    assert.strictEqual(fresh.fileChangeAffectsLive(plain, nameOf(plain), frontmatter[plain]), true,
      "Before the first resolve every change must refresh");
    await fresh.refreshLivePerspectives();
    assert.strictEqual(fresh.fileChangeAffectsLive(plain, nameOf(plain), frontmatter[plain]), false,
      "Same match state after an edit -> no refresh");
    const other = "Mind/Fear/Plain note.md";
    assert.strictEqual(fresh.fileChangeAffectsLive(other, nameOf(other), frontmatter[other]), false);
    assert.strictEqual(fresh.fileChangeAffectsLive(other, nameOf(other), {}), true,
      "Removing the matching property flips the match -> refresh");
    frontmatter[other] = {};
    await fresh.refreshLivePerspectives();
    assert.strictEqual(fresh.fileChangeAffectsLive(other, nameOf(other), {}), false,
      "After the refresh the cached set follows the new state");
    const kw = "Mind/Fear/Fear index.md";
    assert.strictEqual(fresh.fileChangeAffectsLive(kw, nameOf(kw), {}), false,
      "File-keyword matches do not depend on properties");

    console.log("✓ All file-level dynamic rule tests passed successfully!");
  } catch (err) {
    console.error("Test failed:", err);
    process.exit(1);
  }
})();

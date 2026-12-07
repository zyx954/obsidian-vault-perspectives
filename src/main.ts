import type { AppWithSetting } from "./async-handler";
import { Plugin, Notice, TAbstractFile, TFile, TFolder } from "obsidian";
import { VaultPerspectivesSettings, DEFAULT_SETTINGS } from "./perspective/perspective.types";
import { PerspectiveStore } from "./perspective/PerspectiveStore";
import { ExplorerObserver } from "./explorer/ExplorerObserver";
import { ExplorerToolbar } from "./explorer/ExplorerToolbar";
import { PerspectiveSettingTab } from "./settings/PerspectiveSettingTab";
import { PerspectiveSwitcherModal } from "./settings/PerspectiveSwitcherModal";
import { VaultSearchIndex } from "./search/VaultSearchIndex";
import { ExplorerSearchPanel } from "./search/ExplorerSearchPanel";
import { DynamicPerspectiveRefreshService, RefreshResult } from "./perspective/DynamicPerspectiveRefreshService";
import { hasFileLevelRules } from "./perspective/DynamicFolderResolver";
import { normalizeName } from "./search/VaultSearchIndex";

const LIVE_REFRESH_DELAY_MS = 1000;

function describeRefresh(res: RefreshResult): string {
  const files = res.matchedFileCount ? `, ${res.matchedFileCount} files` : "";
  return `matched ${res.matchedFolderCount} folders${files} (${res.effectiveRootCount} roots)`;
}

export default class VaultPerspectivesPlugin extends Plugin {
  settings!: VaultPerspectivesSettings;
  store!: PerspectiveStore;
  observer!: ExplorerObserver;
  toolbar!: ExplorerToolbar;
  searchIndex!: VaultSearchIndex;
  searchPanel!: ExplorerSearchPanel;
  refreshService!: DynamicPerspectiveRefreshService;
  private lastPerspectiveId: string = "global";
  private isLayoutReady: boolean = false;
  private liveRefreshTimer: number | null = null;

  async onload() {
    await this.loadSettings();

    this.store = new PerspectiveStore(
      this.app,
      this.settings,
      async () => {
        await this.saveSettings();
      }
    );
    const resetUnsafePerspective = this.store.ensureSafeActivePerspective();
    if (resetUnsafePerspective) {
      await this.saveSettings();
    }

    this.observer = new ExplorerObserver(this, this.store);
    this.toolbar = new ExplorerToolbar(this, this.store);
    this.searchIndex = new VaultSearchIndex(this.app);
    this.refreshService = new DynamicPerspectiveRefreshService(
      this.store,
      this.searchIndex,
      (path) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile ? this.app.metadataCache.getFileCache(file)?.frontmatter : undefined;
      }
    );
    this.store.setSearchIndex(this.searchIndex);
    this.searchPanel = new ExplorerSearchPanel(
      this.app,
      this.store,
      this.searchIndex,
      () => this.observer.sync(true)
    );
    this.refreshService.onLiveRootsChanged = () => {
      this.searchPanel.refreshAll();
      this.observer.scheduleSync();
    };
    this.searchIndex.onReady(() => {
      this.store.recalculateActivePerspectiveRoots();
      this.observer.scheduleSync();
      this.scheduleLiveRefresh();
    });
    this.searchIndex.init();

    // Ribbon Icon for manual refresh
    this.addRibbonIcon("refresh-cw", "Refresh current dynamic perspective", async () => {
      const active = this.store.getActivePerspective();
      if (active.sourceMode !== "dynamic-folders") {
        new Notice("Current perspective is not a dynamic view.");
        return;
      }
      new Notice(`Refreshing "${active.name}" perspective...`);
      const res = await this.refreshService.refreshPerspective(active.id);
      if (res.success) {
        new Notice(
          `Refreshed "${active.name}": ${describeRefresh(res)} in ${res.elapsedMs}ms.`
        );
      } else {
        new Notice(`Failed to refresh "${active.name}": ${res.error}`);
      }
    });

    this.addSettingTab(new PerspectiveSettingTab(this.app, this, this.store));

    // Monitor perspective store changes
    this.store.onChange((activeP) => {
      this.toolbar.updateChips();
      this.searchPanel.refreshAll(); // Refresh active search queries with new scope
      if (!activeP.isGlobal) {
        // Fold any oversized expanded subtree left over from a previous view
        // before reflowing, so it cannot monopolize the virtual-scroll
        // window and push this perspective's other selected folders out of
        // reach (see P2 stage note on vault-perspectives).
        this.observer.collapseOversizedSubtrees();
      }
      this.observer.clearRevealedPath();
      this.observer.sync(true); // Reflow from the top when the visible tree scope changes
    });

    // Start observer and toolbar mounts when layout is fully ready
    this.app.workspace.onLayoutReady(() => {
      this.isLayoutReady = true;
      this.observer.start();
      this.toolbar.mountAll();
      if (resetUnsafePerspective) {
        new Notice(
          "Vault Perspectives: the active perspective was empty or unresolved, so all files are shown.",
          5000
        );
      }
    });

    // Re-mount on layout adjustments (tab layout changes, sidebar updates)
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.toolbar.mountAll();
        this.observer.scheduleSync();
      })
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        this.observer.scheduleSync();
      })
    );

    // File keywords and property rules follow note edits automatically
    this.registerEvent(
      this.app.metadataCache.on("changed", (file, _data, cache) => {
        if (!this.hasLivePerspectives(true)) return;
        // Only re-resolve when this note's match state actually changed.
        if (!this.refreshService.fileChangeAffectsLive(file.path, normalizeName(file.name), cache?.frontmatter)) return;
        this.scheduleLiveRefresh();
      })
    );
    // Frontmatter may still be indexing when the search index becomes ready
    const onFirstResolved = this.app.metadataCache.on("resolved", () => {
      this.app.metadataCache.offref(onFirstResolved);
      this.scheduleLiveRefresh();
    });
    this.registerEvent(onFirstResolved);

    // Watch for new files/folders created in hidden paths
    this.registerEvent(
      this.app.vault.on("create", (file: TAbstractFile) => {
        // Layout readiness precedes the idle bulk-index pass. Ignore vault
        // hydration events until that pass completes; the bulk scan captures
        // their final state without thousands of dirty saves and DOM syncs.
        if (!this.isLayoutReady || !this.searchIndex.getIsReady()) return;
        
        // Ignore internal/hidden system paths (.obsidian, .git, etc.)
        const isInternal = file.path.split("/").some((part) => part.startsWith("."));
        if (isInternal) return;

        this.searchIndex.addFile(file); // Update search index
        if (file instanceof TFolder) {
          this.store.markDynamicPerspectivesDirty();
        }
        this.scheduleLiveRefresh();
        this.observer.scheduleSync();

        if (this.settings.showHiddenCreationNotice) {
          const visible = this.store.isPathVisible(file.path);
          if (!visible) {
            const activeP = this.store.getActivePerspective();
            new Notice(
              `"${file.name}" created, but is hidden under current "${activeP.name}" view. Switch to "All files" to see it.`,
              5000
            );
          }
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("delete", async (file: TAbstractFile) => {
        if (!this.isLayoutReady || !this.searchIndex.getIsReady()) return;

        const isInternal = file.path.split("/").some((part) => part.startsWith("."));
        if (isInternal) return;

        this.searchIndex.removeFile(file.path); // Update search index
        await this.store.handleFolderDeleted(file.path); // Handle lifecycle exclusions sync
        if (file instanceof TFolder) {
          this.store.markDynamicPerspectivesDirty();
        }
        this.scheduleLiveRefresh();
        this.observer.scheduleSync();
      })
    );

    this.registerEvent(
      this.app.vault.on("rename", async (file: TAbstractFile, oldPath: string) => {
        if (!this.isLayoutReady || !this.searchIndex.getIsReady()) return;

        const isInternal = file.path.split("/").some((part) => part.startsWith("."));
        if (isInternal) return;

        this.searchIndex.renameFile(oldPath, file); // Update search index
        await this.store.handleFolderRenamed(oldPath, file.path); // Handle exclusions rename sync
        if (file instanceof TFolder) {
          this.store.markDynamicPerspectivesDirty();
        }
        this.scheduleLiveRefresh();
        this.observer.scheduleSync();
      })
    );

    // Register user commands
    this.registerCommands();

    // Store active perspective as the current active on launch
    this.lastPerspectiveId = this.settings.activePerspectiveId;
  }

  private hasLivePerspectives(propertyRulesOnly = false): boolean {
    return this.settings.perspectives.some((p) =>
      p.sourceMode === "dynamic-folders"
      && !p.isGlobal
      && (propertyRulesOnly ? (p.propertyRules || []).length > 0 : hasFileLevelRules(p))
    );
  }

  /** Debounced re-resolution of perspectives with file-level rules. */
  scheduleLiveRefresh() {
    if (!this.searchIndex.getIsReady() || !this.hasLivePerspectives()) return;
    if (this.liveRefreshTimer !== null) window.clearTimeout(this.liveRefreshTimer);
    this.liveRefreshTimer = window.setTimeout(() => {
      this.liveRefreshTimer = null;
      void this.refreshService.refreshLivePerspectives();
    }, LIVE_REFRESH_DELAY_MS);
  }

  onunload() {
    if (this.liveRefreshTimer !== null) window.clearTimeout(this.liveRefreshTimer);
    this.observer.clearAllVisibility();
    this.observer.stop();
    this.toolbar.unmountAll();
    this.searchPanel.unmountAll();
    this.searchIndex.clear();

    // Clean up all .vp-hidden classes inside the file explorers
    const containers = document.querySelectorAll(
      '.workspace-leaf-content[data-type="file-explorer"]'
    );
    for (const container of Array.from(containers)) {
      if (container.instanceOf(HTMLElement)) {
        const hiddenNodes = container.querySelectorAll(".vp-hidden, .vp-hidden-by-filter");
        for (const node of Array.from(hiddenNodes)) {
          if (node.instanceOf(HTMLElement)) {
            node.classList.remove("vp-hidden");
            node.classList.remove("vp-hidden-by-filter");
          }
        }
      }
    }
  }

  async loadSettings() {
    this.settings = Object.assign({}, structuredClone(DEFAULT_SETTINGS), (await this.loadData()) as Partial<VaultPerspectivesSettings> | null);
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  private registerCommands() {
    // 1. Reset and switch to global view
    this.addCommand({
      id: "vp-reset-to-global",
      name: "Reset filters and show all files",
      callback: async () => {
        await this.store.setActivePerspective("global");
        new Notice("Showing all files.");
      },
    });

    // 2. Open view switcher suggest modal
    this.addCommand({
      id: "vp-switch-perspective",
      name: "Switch perspective",
      callback: () => {
        new PerspectiveSwitcherModal(this.app, this.store).open();
      },
    });

    // 3. Switch back to the previously active view
    this.addCommand({
      id: "vp-switch-to-previous",
      name: "Switch to previous view",
      callback: async () => {
        const current = this.settings.activePerspectiveId;
        if (this.lastPerspectiveId && this.lastPerspectiveId !== current) {
          const temp = current;
          await this.store.setActivePerspective(this.lastPerspectiveId);
          this.lastPerspectiveId = temp;
          const active = this.store.getActivePerspective();
          new Notice(`Switched back to "${active.name}" view.`);
        } else {
          new Notice("No previous perspective view recorded.");
        }
      },
    });

    // 4. Open perspective settings configuration panel
    this.addCommand({
      id: "vp-manage-perspectives",
      name: "Manage perspectives",
      callback: () => {
        const setting = (this.app as unknown as AppWithSetting).setting;
        if (setting) {
          setting.open();
          setting.openTabById(this.manifest.id);
        }
      },
    });

    // 5. Add parent folder of active file directly to active perspective
    this.addCommand({
      id: "vp-add-current-folder",
      name: "Add current folder to active perspective",
      callback: async () => {
        const activeFile = this.app.workspace.getActiveFile();
        if (!activeFile) {
          new Notice("No active file is open.");
          return;
        }

        const activeP = this.store.getActivePerspective();
        if (activeP.isGlobal) {
          new Notice("Cannot add folders to the built-in \"All files\" perspective.");
          return;
        }

        const parentFolder = activeFile.parent;
        if (!parentFolder || parentFolder.path === "/" || parentFolder.path === "") {
          new Notice("Root folder cannot be custom filtered.");
          return;
        }

        const paths = [...activeP.selectedFolderPaths];
        if (!paths.includes(parentFolder.path)) {
          paths.push(parentFolder.path);
          await this.store.updateFolderPaths(activeP.id, paths);
          new Notice(`Added "${parentFolder.path}" to "${activeP.name}" perspective.`);
          this.observer.scheduleSync();
        } else {
          new Notice(`"${parentFolder.path}" is already in "${activeP.name}".`);
        }
      },
    });

    // Listen to changes to keep track of last active perspective
    this.store.onChange((activeP) => {
      const current = activeP.id;
      if (this.settings.activePerspectiveId !== current) {
        this.lastPerspectiveId = this.settings.activePerspectiveId;
      }
    });

    // 6. Refresh current active dynamic perspective manually
    this.addCommand({
      id: "refresh-current-dynamic-perspective",
      name: "Refresh current dynamic perspective",
      callback: async () => {
        const active = this.store.getActivePerspective();
        if (active.sourceMode !== "dynamic-folders") {
          new Notice("Current perspective is not a dynamic view.");
          return;
        }
        new Notice(`Refreshing "${active.name}" perspective...`);
        const res = await this.refreshService.refreshPerspective(active.id);
        if (res.success) {
          new Notice(
            `Refreshed "${active.name}": ${describeRefresh(res)} in ${res.elapsedMs}ms.`
          );
        } else {
          new Notice(`Failed to refresh "${active.name}": ${res.error}`);
        }
      }
    });

    // 7. Refresh all dynamic perspectives manually
    this.addCommand({
      id: "refresh-all-dynamic-perspectives",
      name: "Refresh all dynamic perspectives",
      callback: async () => {
        new Notice("Refreshing all dynamic perspectives...");
        const res = await this.refreshService.refreshAllPerspectives();
        let succeeded = 0;
        let failed = 0;
        for (const r of Object.values(res.results)) {
          if (r.success) succeeded++;
          else failed++;
        }
        new Notice(
          `Refreshed ${res.totalCount} dynamic perspectives:\n${succeeded} succeeded\n${failed} failed.`
        );
      }
    });
  }
}

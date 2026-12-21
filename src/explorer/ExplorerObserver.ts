import { FileExplorerAdapter, NativeFileExplorerItem, NativeFileExplorerView } from "./FileExplorerAdapter";
import { PerspectiveStore } from "../perspective/PerspectiveStore";
import { Notice, TFolder, TAbstractFile } from "obsidian";
import { isOnActiveFileChain, isRevealExempt } from "../perspective/PerspectiveMatcher";
import type VaultPerspectivesPlugin from "../main";

interface OversizedFolderCulprit {
  item: NativeFileExplorerItem;
  path: string;
}

export class ExplorerObserver {
  // A folder expanded past this many currently-visible descendant rows can
  // monopolize Obsidian's virtualized file-explorer scroll window, pushing
  // sibling folders (including other perspective-selected roots) out of
  // reach even after resetting scroll to the top.
  private static readonly OVERSIZED_SUBTREE_THRESHOLD = 300;

  private observer: MutationObserver | null = null;
  private revealedPath: string | null = null;
  private revealObserver: MutationObserver | null = null;
  private plugin: VaultPerspectivesPlugin;
  private store: PerspectiveStore;
  private syncDebounceTimer: number | null = null;
  private startRetryTimer: number | null = null;
  private startupSyncTimers = new Set<number>();
  private interactionContainers = new Set<HTMLElement>();
  private hasLoggedSyncError = false;
  private isSyncing = false;
  private syncRequestedWhileRunning = false;
  private resetScrollOnNextSync = false;
  // Set on start(); cleared once a reflow ran with `.vp-hidden` actually
  // effective and the explorer measurable, or when startup syncs run out.
  private needsVerifiedReflow = false;
  // Obsidian's virtual-scroll cache (`item.info.hidden`) does not follow our
  // CSS class. After one reflow for the current filter, stale measurements
  // stay stale, and reflowing again on every sync pegs the renderer.
  private lastFilterKey = "";
  private reflowedForFilter = false;
  private readonly handleExplorerInteraction = () => this.scheduleSync();

  constructor(plugin: VaultPerspectivesPlugin, store: PerspectiveStore) {
    this.plugin = plugin;
    this.store = store;
  }

  /**
   * Starts observing the workspace DOM for file explorer rendering events.
   */
  start() {
    this.stop();

    const containers = FileExplorerAdapter.findExplorerContainers();
    if (containers.length === 0) {
      // File explorer layout not ready yet. Keep the retry cancellable so an
      // unloaded plugin cannot resurrect its observer.
      this.startRetryTimer = window.setTimeout(() => {
        this.startRetryTimer = null;
        this.start();
      }, 100);
      return;
    }

    // Filtering relies on the native File Explorer item model. When a future
    // Obsidian version no longer exposes it, sync() leaves the tree unfiltered
    // instead of guessing from the rendered DOM.

    this.observeExplorerContainers();

    this.needsVerifiedReflow = true;
    this.sync();
    this.scheduleBoundedStartupSyncs();
  }

  /**
   * Stops observing the DOM mutations and clears debounced sync timers.
   */
  stop() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.revealObserver) {
      this.revealObserver.disconnect();
      this.revealObserver = null;
    }
    if (this.syncDebounceTimer !== null) {
      window.clearTimeout(this.syncDebounceTimer);
      this.syncDebounceTimer = null;
    }
    if (this.startRetryTimer !== null) {
      window.clearTimeout(this.startRetryTimer);
      this.startRetryTimer = null;
    }
    for (const timer of this.startupSyncTimers) {
      window.clearTimeout(timer);
    }
    this.startupSyncTimers.clear();
    for (const container of this.interactionContainers) {
      this.detachInteractionListeners(container);
    }
    this.interactionContainers.clear();
  }

  /**
   * Triggers a debounced sync of folder/file visibility.
   */
  scheduleSync(resetScroll = false) {
    this.resetScrollOnNextSync = this.resetScrollOnNextSync || resetScroll;
    if (this.syncDebounceTimer !== null) {
      window.clearTimeout(this.syncDebounceTimer);
    }
    this.syncDebounceTimer = window.setTimeout(() => {
      this.syncDebounceTimer = null;
      const shouldResetScroll = this.resetScrollOnNextSync;
      this.resetScrollOnNextSync = false;
      this.sync(shouldResetScroll);
    }, 50);
  }

  /**
   * Syncs visibility states of all rendered file explorer elements.
   */
  sync(resetScroll = false) {
    if (this.isSyncing) {
      this.syncRequestedWhileRunning = true;
      this.resetScrollOnNextSync = this.resetScrollOnNextSync || resetScroll;
      return;
    }

    this.isSyncing = true;

    // Temporarily disconnect observers to prevent handling mutations caused by our own class edits.
    // The reveal observer watches class changes; leaving it connected would
    // re-enter sync when we add or remove vp-hidden.
    if (this.observer) {
      this.observer.disconnect();
    }
    if (this.revealObserver) {
      this.revealObserver.disconnect();
    }

    try {
      const containers = FileExplorerAdapter.findExplorerContainers();
      const activeP = this.store.getActivePerspective();
      const isGlobal = !!activeP.isGlobal;
      const appliedQuery = this.plugin.searchPanel ? this.plugin.searchPanel.getAppliedQuery() : "";
      const mode = this.plugin.searchPanel ? this.plugin.searchPanel.getFilterMode() : "exact-name";

      let matchedPaths = new Set<string>();
      let ancestorPaths = new Set<string>();
      let matchedFolderRoots = new Set<string>();

      if (appliedQuery) {
        const results = this.plugin.searchPanel.getFilteredPaths();
        matchedPaths = results.matched;
        ancestorPaths = results.ancestors;
        matchedFolderRoots = results.matchedFolderRoots;
      }

      // Pre-normalize roots for folder-scope mode to avoid lowercasing inside the loop
      const folderScopeRoots: { path: string; lower: string }[] = [];
      if (appliedQuery && mode === "folder-scope") {
        for (const root of Array.from(matchedFolderRoots)) {
          folderScopeRoots.push({
            path: root,
            lower: root.toLowerCase()
          });
        }
      }

      const activeFilePath = this.plugin.app.workspace.getActiveFile()?.path ?? null;
      const filterKey = [
        activeP.id,
        isGlobal ? "1" : "0",
        appliedQuery,
        mode,
        activeFilePath ?? "",
        this.revealedPath ?? ""
      ].join("\0");
      let filterChanged = false;
      if (filterKey !== this.lastFilterKey) {
        this.lastFilterKey = filterKey;
        this.reflowedForFilter = false;
        filterChanged = true;
      }
      // Reveal-current-file can only locate a row that is visible, so the active file's chain
      // is exempt from the perspective filter (not from keyword search, which is explicit input).
      const isVisibleByPerspective = (path: string): boolean =>
        isGlobal ||
        this.store.isPathVisible(path) ||
        isOnActiveFileChain(path, activeFilePath) ||
        isRevealExempt(path, this.revealedPath);

      const computeHidden = (path: string): boolean => {
        if (isGlobal && !appliedQuery) {
          return false;
        }
        const visibleByPerspective = isVisibleByPerspective(path);
        let visibleByKeyword = true;
        if (appliedQuery && mode === "exact-name") {
          visibleByKeyword = matchedPaths.has(path) || ancestorPaths.has(path);
        } else if (appliedQuery && mode === "folder-scope") {
          const pathLower = path.toLowerCase();
          visibleByKeyword = folderScopeRoots.some((root) => {
            return (
              path === root.path ||
              pathLower.startsWith(root.lower + "/") ||
              root.lower.startsWith(pathLower + "/")
            );
          });
        }
        return !visibleByPerspective || !visibleByKeyword;
      };

      const nativeViews = FileExplorerAdapter.findNativeExplorerViews(this.plugin.app.workspace);
      const verifyReflow =
        this.needsVerifiedReflow && FileExplorerAdapter.isHiddenClassEffective();
      // After the current filter has been applied and reflowed, later syncs
      // only need to touch rows the virtual scroll has rendered again.
      const renderedOnly = !filterChanged && this.reflowedForFilter && !resetScroll && !verifyReflow;
      let allVerified = nativeViews.length > 0;

      for (const view of nativeViews) {
        let visibilityChanged = false;
        let staleMeasurement = false;

        if (isGlobal && !appliedQuery) {
          visibilityChanged = renderedOnly
            ? FileExplorerAdapter.clearRenderedHiddenStates(view)
            : FileExplorerAdapter.clearNativeHiddenStates(view);
        } else {
          const entries = renderedOnly
            ? FileExplorerAdapter.getRenderedFileItems(view)
            : FileExplorerAdapter.getNativeFileItems(view);
          for (const { path, item } of entries) {
            const visibleByPerspective = isVisibleByPerspective(path);
            visibilityChanged =
              FileExplorerAdapter.setNodeHidden(item.el, !visibleByPerspective) ||
              visibilityChanged;

            let visibleByKeyword = true;
            if (appliedQuery && mode === "exact-name") {
              visibleByKeyword = matchedPaths.has(path) || ancestorPaths.has(path);
            } else if (appliedQuery && mode === "folder-scope") {
              const pathLower = path.toLowerCase();
              visibleByKeyword = folderScopeRoots.some((root) => {
                return (
                  path === root.path ||
                  pathLower.startsWith(root.lower + "/") ||
                  root.lower.startsWith(pathLower + "/")
                );
              });
            }
            visibilityChanged =
              FileExplorerAdapter.setNodeKeywordHidden(item.el, !visibleByKeyword) ||
              visibilityChanged;
          }
        }

        // Obsidian only re-measures rows it decides to re-render, so its
        // cached geometry can keep counting a hidden row at full height long
        // after we hid it. `info.hidden` often stays false after CSS hiding,
        // so a stale reading is a reason to reflow once per filter, not on
        // every later sync (file-open, layout-change, explorer clicks).
        const checkStale = !this.reflowedForFilter || visibilityChanged || resetScroll || verifyReflow;
        staleMeasurement = checkStale && this.hasStaleMeasurements(view, computeHidden);

        if (FileExplorerAdapter.shouldReflow(visibilityChanged, resetScroll, verifyReflow, staleMeasurement, this.reflowedForFilter)) {
          const measured = FileExplorerAdapter.reflowNativeExplorerView(view, resetScroll);
          allVerified = allVerified && measured;
          if (measured) {
            this.reflowedForFilter = true;
          }
        }
      }

      if (verifyReflow && allVerified) {
        this.needsVerifiedReflow = false;
      }

      // Fallback for Obsidian versions without the native item model: do not
      // filter at all. Rendered-only filtering leaves stale heights in the
      // virtualized tree, and showing everything is safer than hiding rows.
      if (nativeViews.length === 0) {
        for (const container of containers) {
          FileExplorerAdapter.clearAllHiddenStates(container);
        }
      }
    } catch (error) {
      // An internal File Explorer API changed shape. Show everything rather
      // than leave the tree half-filtered, and keep the plugin running.
      try {
        this.clearAllVisibility();
      } catch {
        // Nothing else to undo.
      }
      if (!this.hasLoggedSyncError) {
        this.hasLoggedSyncError = true;
        console.error("Vault Perspectives: filtering disabled, File Explorer internals not recognized.", error);
      }
    } finally {
      this.isSyncing = false;
      this.observeExplorerContainers();

      if (this.syncRequestedWhileRunning) {
        this.syncRequestedWhileRunning = false;
        this.scheduleSync(this.resetScrollOnNextSync);
      }
    }
  }

  /**
   * Observe only data-path changes in compatibility fallback mode. Watching
   * childList creates a feedback loop with Obsidian's virtualized tree: hiding
   * a row makes Obsidian render a replacement row, which would otherwise
   * trigger another full sync.
   *
   * User interactions and a bounded startup sequence cover inserted rows
   * without reacting to renderer-generated replacement children forever.
   */
  private observeExplorerContainers() {
    const containers = FileExplorerAdapter.findExplorerContainers();
    const currentContainers = new Set(containers);

    for (const container of this.interactionContainers) {
      if (!currentContainers.has(container) || !container.isConnected) {
        this.detachInteractionListeners(container);
        this.interactionContainers.delete(container);
      }
    }

    for (const container of containers) {
      if (!this.interactionContainers.has(container)) {
        container.addEventListener("pointerup", this.handleExplorerInteraction, true);
        container.addEventListener("keydown", this.handleExplorerInteraction, true);
        this.interactionContainers.add(container);
      }

      this.observer?.observe(container, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-path"]
      });
    }

    this.observeReveals(containers);
  }

  clearRevealedPath(): void {
    this.revealedPath = null;
  }

  /**
   * revealInFolder focuses and flashes the target row even when it is
   * display:none. Watch that class change and temporarily exempt the path.
   * Re-attached here, next to the interaction listeners, so a layout-change
   * sync picks up new explorer containers.
   */
  private observeReveals(containers: HTMLElement[]) {
    if (!this.revealObserver) {
      this.revealObserver = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          const target = mutation.target;
          if (!(target.instanceOf(Element))) {
            continue;
          }
          if (
            !target.classList.contains("is-flashing") &&
            !target.classList.contains("has-focus")
          ) {
            continue;
          }

          const pathHost = target.hasAttribute("data-path")
            ? target
            : target.closest("[data-path]");
          const path = pathHost?.getAttribute("data-path");
          if (!path || path === this.revealedPath) {
            continue;
          }

          // Only a row we are currently hiding can qualify: a visible row
          // gains focus from ordinary navigation, which must not widen the
          // exemption to its subtree. A hidden row is display:none, so the
          // only way it gains focus is a programmatic reveal.
          const row = pathHost?.closest(".tree-item");
          if (!row?.classList.contains("vp-hidden")) {
            continue;
          }

          this.revealedPath = path;
          // MutationObserver callbacks are microtasks, earlier than the
          // setTimeout(0/50/100ms) parent-chain clicks Folder Navigator uses
          // to expand the row. A debounced scheduleSync would still leave the
          // row display:none when those clicks run, so the expand would miss.
          this.sync();
          for (const view of FileExplorerAdapter.findNativeExplorerViews(this.plugin.app.workspace)) {
            FileExplorerAdapter.scrollItemIntoView(view, path);
          }
        }
      });
    }

    for (const container of containers) {
      this.revealObserver.observe(container, {
        subtree: true,
        attributes: true,
        attributeFilter: ["class"]
      });
    }
  }

  private detachInteractionListeners(container: HTMLElement) {
    container.removeEventListener("pointerup", this.handleExplorerInteraction, true);
    container.removeEventListener("keydown", this.handleExplorerInteraction, true);
  }

  /**
   * Fallback for the virtual-scroll blowup described in the P2 stage note:
   * collapses whichever currently-expanded folder(s) are the most specific
   * cause of an oversized render window, so other selected folders in the
   * active perspective stay reachable. Only call this right after a
   * perspective switch (not on every debounced sync), so it never fights
   * a user's manual expand/collapse during normal browsing.
   */
  collapseOversizedSubtrees(): boolean {
    const nativeViews = FileExplorerAdapter.findNativeExplorerViews(this.plugin.app.workspace);
    if (nativeViews.length === 0) {
      return false;
    }

    const activeFile = this.plugin.app.workspace.getActiveFile();
    const protectedPaths = ExplorerObserver.ancestorPathsOf(activeFile?.path);

    let changed = false;
    for (const view of nativeViews) {
      const culprits: OversizedFolderCulprit[] = [];
      for (const child of this.plugin.app.vault.getRoot().children) {
        this.collectOversizedDescendants(view, child, protectedPaths, culprits);
      }

      for (const { item } of culprits) {
        if (FileExplorerAdapter.collapseFolderItem(item)) {
          changed = true;
        }
      }

      if (culprits.length > 0) {
        const names = culprits.map((c) => c.path.split("/").pop()).join(", ");
        new Notice(
          `Vault Perspectives: auto-collapsed oversized folder(s) (${names}) so other selected folders stay visible in this view.`,
          6000
        );
      }
    }
    return changed;
  }

  /**
   * Walks the rows Obsidian actually accounts for — descending only into
   * expanded folders, exactly like its virtual scroll does — and reports the
   * first row whose cached measurement disagrees with the visibility we
   * applied. Bounded by the number of expanded rows, not the vault size.
   */
  private hasStaleMeasurements(
    view: NativeFileExplorerView,
    shouldHide: (path: string) => boolean
  ): boolean {
    const walk = (file: TAbstractFile): boolean => {
      const item = view.fileItems[file.path];
      if (!item) {
        return false;
      }
      if (FileExplorerAdapter.hasStaleMeasurement(item, shouldHide(file.path))) {
        return true;
      }
      if (file instanceof TFolder && item.collapsed === false) {
        for (const child of file.children) {
          if (walk(child)) {
            return true;
          }
        }
      }
      return false;
    };

    for (const child of this.plugin.app.vault.getRoot().children) {
      if (walk(child)) {
        return true;
      }
    }
    return false;
  }

  private static ancestorPathsOf(path: string | undefined): Set<string> {
    const result = new Set<string>();
    if (!path) {
      return result;
    }
    const segments = path.split("/");
    let prefix = "";
    for (let i = 0; i < segments.length - 1; i++) {
      prefix = prefix ? `${prefix}/${segments[i]}` : segments[i];
      result.add(prefix);
    }
    return result;
  }

  /**
   * Returns the number of visible rows `file` contributes (itself plus, if
   * it is an expanded folder, its visible descendants). While descending,
   * records in `culprits` the most specific expanded folder(s) whose own
   * subtree alone exceeds the threshold — i.e. not merely a folder whose
   * total is only large because one of its already-recorded children is.
   */
  private collectOversizedDescendants(
    view: NativeFileExplorerView,
    file: TAbstractFile,
    protectedPaths: Set<string>,
    culprits: OversizedFolderCulprit[]
  ): number {
    if (!(file instanceof TFolder)) {
      return 1;
    }

    const item = view.fileItems[file.path];
    if (!item || item.collapsed !== false) {
      // Collapsed (or not yet modeled): contributes one row, and its
      // children currently add nothing to the render window.
      return 1;
    }

    let count = 1;
    const childCulprits: OversizedFolderCulprit[] = [];
    for (const child of file.children) {
      count += this.collectOversizedDescendants(view, child, protectedPaths, childCulprits);
    }

    if (childCulprits.length > 0) {
      culprits.push(...childCulprits);
    } else if (
      count - 1 > ExplorerObserver.OVERSIZED_SUBTREE_THRESHOLD &&
      !protectedPaths.has(file.path)
    ) {
      culprits.push({ item, path: file.path });
    }
    return count;
  }

  clearAllVisibility() {
    for (const view of FileExplorerAdapter.findNativeExplorerViews(this.plugin.app.workspace)) {
      if (FileExplorerAdapter.clearNativeHiddenStates(view)) {
        FileExplorerAdapter.reflowNativeExplorerView(view, false);
      }
    }
    for (const container of FileExplorerAdapter.findExplorerContainers()) {
      FileExplorerAdapter.clearAllHiddenStates(container);
    }
  }

  private scheduleBoundedStartupSyncs() {
    const delays = [100, 300, 1000, 3000];
    for (const delay of delays) {
      const timer = window.setTimeout(() => {
        this.startupSyncTimers.delete(timer);
        this.sync();
        if (delay === delays[delays.length - 1]) {
          // Bound the forced reflows so a missing stylesheet cannot make
          // every later layout-change pay for a full re-measure.
          this.needsVerifiedReflow = false;
        }
      }, delay);
      this.startupSyncTimers.add(timer);
    }
  }
}

import { App, setIcon } from "obsidian";
import { VaultSearchIndex } from "./VaultSearchIndex";
import { searchPerspective, FilterMode, SearchResult } from "./PerspectiveSearch";
import { PerspectiveStore } from "../perspective/PerspectiveStore";

export class ExplorerSearchPanel {
  private app: App;
  private store: PerspectiveStore;
  private index: VaultSearchIndex;
  private onFilterChanged: () => void;

  private draftQuery: string = "";
  private appliedQuery: string = "";
  private filterMode: FilterMode = "exact-name";

  private filterDebounceTimer: number | null = null;
  private filterGeneration: number = 0;
  private filterCache: SearchResult = { matched: new Set(), ancestors: new Set(), matchedFolderRoots: new Set() };

  // Keep track of DOM elements we create for each container
  private mountedPanels: Map<HTMLElement, {
    inputEl: HTMLInputElement;
    clearBtn: HTMLButtonElement;
    searchBarContainer: HTMLElement;
    statusEl: HTMLElement;
    modeBtn: HTMLButtonElement;
  }> = new Map();

  constructor(
    app: App,
    store: PerspectiveStore,
    index: VaultSearchIndex,
    onFilterChanged: () => void
  ) {
    this.app = app;
    this.store = store;
    this.index = index;
    this.onFilterChanged = onFilterChanged;
  }

  getAppliedQuery(): string {
    return this.appliedQuery;
  }

  getFilterMode(): FilterMode {
    return this.filterMode;
  }

  /**
   * Returns matched and ancestor paths for the current pre-calculated transient filter.
   */
  getFilteredPaths(): SearchResult {
    return this.filterCache;
  }

  /**
   * Apply filter transient query and mode with generation protection
   */
  applyTransientFilter(query: string, mode: FilterMode) {
    this.draftQuery = query;
    const cleanQuery = query.trim();
    this.appliedQuery = cleanQuery;
    this.filterMode = mode;

    const generation = ++this.filterGeneration;

    const activeP = this.store.getActivePerspective();
    const isGlobal = !!activeP.isGlobal;
    const scopeFolderPaths = activeP.sourceMode === "dynamic-folders"
      ? (this.store as any).activeDynamicRoots || []
      : activeP.selectedFolderPaths || [];

    let results: SearchResult = { matched: new Set(), ancestors: new Set(), matchedFolderRoots: new Set() };
    if (cleanQuery) {
      results = searchPerspective(
        cleanQuery,
        scopeFolderPaths,
        isGlobal,
        this.index.getAllEntries(),
        mode
      );
    }

    if (generation !== this.filterGeneration) {
      return;
    }

    this.filterCache = results;
    this.notifyTransientFilterChanged();
  }

  /**
   * Clear the current transient filter and reset input boxes
   */
  clearTransientFilter() {
    if (this.filterDebounceTimer !== null) {
      window.clearTimeout(this.filterDebounceTimer);
      this.filterDebounceTimer = null;
    }
    this.draftQuery = "";
    this.appliedQuery = "";
    this.filterCache = { matched: new Set(), ancestors: new Set(), matchedFolderRoots: new Set() };
    this.notifyTransientFilterChanged();
  }

  /**
   * Notify that the transient filter changed and trigger Explorer synchronization
   */
  notifyTransientFilterChanged() {
    this.updateMountedPanelState();

    this.onFilterChanged();
  }

  /**
   * Mounts the search bar to a file explorer view.
   */
  mount(container: HTMLElement, toolbarEl: HTMLElement) {
    if (this.mountedPanels.has(container)) return;

    // Create search bar container
    const searchBarContainer = document.createElement("div");
    searchBarContainer.addClass("vp-search-container");

    // Wrapper for input and clear icon
    const inputWrapper = document.createElement("div");
    inputWrapper.addClass("vp-search-input-wrapper");

    // Search input
    const inputEl = document.createElement("input");
    inputEl.type = "text";
    inputEl.placeholder = "Search files and folders...";
    inputEl.setAttribute("aria-label", "Search files and folders");
    inputEl.addClass("vp-search-input");
    inputEl.value = this.draftQuery;

    // Clear button
    const clearBtn = document.createElement("button") as HTMLButtonElement;
    clearBtn.type = "button";
    clearBtn.addClass("vp-search-clear");
    clearBtn.setAttribute("aria-label", "Clear search");
    clearBtn.style.display = this.draftQuery ? "flex" : "none";
    setIcon(clearBtn, "x");

    // Mode toggle button inside search input
    const modeBtn = document.createElement("button") as HTMLButtonElement;
    modeBtn.type = "button";
    modeBtn.addClass("vp-search-mode-toggle");
    this.updateModeButton(modeBtn, this.filterMode);

    inputWrapper.appendChild(inputEl);
    inputWrapper.appendChild(modeBtn);
    inputWrapper.appendChild(clearBtn);

    searchBarContainer.appendChild(inputWrapper);

    // Insert search bar right below the toolbar element in nav-header
    toolbarEl.after(searchBarContainer);

    // Status row: match count, or an explanation of the three different ways
    // the tree can end up empty. Kept as our own sibling node (not injected into
    // the virtualized `.nav-files-container`) so Obsidian's renderer cannot drop
    // it and the MutationObserver fallback cannot mistake it for a tree row.
    const statusEl = document.createElement("div");
    statusEl.addClass("vp-search-status");
    statusEl.style.display = "none";
    searchBarContainer.after(statusEl);

    // Set up event listeners
    const handleInput = () => {
      this.draftQuery = inputEl.value;
      clearBtn.style.display = inputEl.value ? "flex" : "none";

      // Update draft query across all panels to keep them in sync
      for (const panel of this.mountedPanels.values()) {
        if (panel.inputEl !== inputEl) {
          panel.inputEl.value = inputEl.value;
          panel.clearBtn.style.display = inputEl.value ? "flex" : "none";
        }
      }

      // Clear existing timer and schedule debounced search
      if (this.filterDebounceTimer !== null) {
        window.clearTimeout(this.filterDebounceTimer);
      }
      this.filterDebounceTimer = window.setTimeout(() => {
        this.filterDebounceTimer = null;
        this.applyTransientFilter(this.draftQuery, this.filterMode);
      }, 150);
    };

    const toggleMode = () => {
      const newMode = this.filterMode === "exact-name" ? "folder-scope" : "exact-name";
      this.filterMode = newMode;

      // Update icons on all mode panels
      for (const panel of this.mountedPanels.values()) {
        this.updateModeButton(panel.modeBtn, newMode);
      }

      this.applyTransientFilter(this.draftQuery, this.filterMode);
    };

    inputEl.addEventListener("input", handleInput);

    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        this.clearTransientFilter();
        inputEl.blur();
      }
    });

    clearBtn.addEventListener("click", () => {
      this.clearTransientFilter();
      inputEl.focus();
    });

    modeBtn.addEventListener("click", () => {
      toggleMode();
    });

    this.mountedPanels.set(container, {
      inputEl,
      clearBtn,
      searchBarContainer,
      statusEl,
      modeBtn
    });

    this.updateMountedPanelState();
  }

  /**
   * Unmounts all search-related DOM elements.
   */
  unmount(container: HTMLElement) {
    const panel = this.mountedPanels.get(container);
    if (!panel) return;

    if (panel.searchBarContainer.parentNode) {
      panel.searchBarContainer.parentNode.removeChild(panel.searchBarContainer);
    }
    if (panel.statusEl.parentNode) {
      panel.statusEl.parentNode.removeChild(panel.statusEl);
    }
    container.removeClass("vp-is-filtering");
    this.mountedPanels.delete(container);
  }

  unmountAll() {
    if (this.filterDebounceTimer !== null) {
      window.clearTimeout(this.filterDebounceTimer);
      this.filterDebounceTimer = null;
    }
    for (const container of Array.from(this.mountedPanels.keys())) {
      this.unmount(container);
      
      // Clear any keyword classes on elements
      const hiddenNodes = container.querySelectorAll(".vp-hidden-by-filter");
      for (const node of Array.from(hiddenNodes)) {
        if (node instanceof HTMLElement) {
          node.classList.remove("vp-hidden-by-filter");
        }
      }
    }
    this.draftQuery = "";
    this.appliedQuery = "";
    this.filterMode = "exact-name";
    this.filterCache = { matched: new Set(), ancestors: new Set(), matchedFolderRoots: new Set() };
  }

  /**
   * Refresh queries when active perspective changes.
   */
  refreshAll() {
    // Re-calculate filter cache because active perspective might have changed
    const activeP = this.store.getActivePerspective();
    const isGlobal = !!activeP.isGlobal;
    const scopeFolderPaths = activeP.sourceMode === "dynamic-folders"
      ? (this.store as any).activeDynamicRoots || []
      : activeP.selectedFolderPaths || [];

    if (this.appliedQuery) {
      this.filterCache = searchPerspective(
        this.appliedQuery,
        scopeFolderPaths,
        isGlobal,
        this.index.getAllEntries(),
        this.filterMode
      );
    } else {
      this.filterCache = { matched: new Set(), ancestors: new Set(), matchedFolderRoots: new Set() };
    }

    this.updateMountedPanelState();
  }

  private updateMountedPanelState() {
    const statusText = this.computeStatusText();
    const isEmpty = this.filterCache.matched.size === 0;

    for (const [container, panel] of this.mountedPanels.entries()) {
      panel.inputEl.value = this.draftQuery;
      panel.clearBtn.style.display = this.draftQuery ? "flex" : "none";

      if (this.appliedQuery) {
        container.addClass("vp-is-filtering");
      } else {
        container.removeClass("vp-is-filtering");
      }

      this.updateModeButton(panel.modeBtn, this.filterMode);

      if (statusText) {
        panel.statusEl.setText(statusText);
        panel.statusEl.style.display = "block";
        if (isEmpty) {
          panel.statusEl.addClass("is-empty");
        } else {
          panel.statusEl.removeClass("is-empty");
        }
      } else {
        panel.statusEl.setText("");
        panel.statusEl.style.display = "none";
        panel.statusEl.removeClass("is-empty");
      }
    }
  }

  /**
   * Explains what the user is currently looking at, so an empty tree is never
   * ambiguous. Distinguishes:
   *   - a query with hits            -> match count
   *   - a query with no hits         -> "no match", the tree is meant to be empty
   *   - a perspective with no scope  -> the tree was already empty before the query
   */
  private computeStatusText(): string {
    if (!this.appliedQuery) return "";

    const matchedCount = this.filterCache.matched.size;
    if (matchedCount > 0) {
      return `${matchedCount} match${matchedCount === 1 ? "" : "es"} for "${this.appliedQuery}"`;
    }

    const activeP = this.store.getActivePerspective();
    if (!activeP.isGlobal) {
      if (activeP.sourceMode === "dynamic-folders") {
        const roots = (this.store as any).activeDynamicRoots || [];
        if (roots.length === 0) {
          return "This dynamic view has no resolved folders yet, so there is nothing to search. Generate or refresh the dynamic view first.";
        }
      } else if ((activeP.selectedFolderPaths || []).length === 0) {
        return "This perspective has no display paths configured, so there is nothing to search. Add paths in the plugin settings.";
      }
    }

    return `No files or folders match "${this.appliedQuery}".`;
  }

  private updateModeButton(btn: HTMLButtonElement, mode: FilterMode) {
    btn.empty();
    if (mode === "exact-name") {
      setIcon(btn, "type");
      btn.title = "Mode: exact name (click to switch to folder scope)";
      btn.setAttribute("aria-label", "Search mode: exact name. Switch to folder scope");
    } else {
      setIcon(btn, "folder");
      btn.title = "Mode: folder scope (click to switch to exact name)";
      btn.setAttribute("aria-label", "Search mode: folder scope. Switch to exact name");
    }
  }
}

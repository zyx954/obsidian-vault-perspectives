// Type-only import: brings in the DOM helpers Obsidian adds globally (instanceOf, createDiv).
import type {} from "obsidian";

export interface NativeFileExplorerItem {
  el: HTMLElement;
  collapsed?: boolean;
  setCollapsed?: (collapsed: boolean) => void;
  // Obsidian's cached virtual-scroll measurement for this row. `hidden` is
  // what the renderer actually believes; a row it measured while visible
  // keeps occupying `height` even after we add a hiding class to it.
  info?: { hidden?: boolean };
}

export interface NativeInfinityScroll {
  scrollEl?: HTMLElement;
  invalidateAll?: () => void;
  compute?: (force?: boolean) => void;
  scrollIntoView?: (item: unknown, center?: boolean) => void;
}

export interface NativeFileExplorerView {
  fileItems: Record<string, NativeFileExplorerItem>;
  tree?: {
    infinityScroll?: NativeInfinityScroll;
  };
}

export interface FileExplorerWorkspace {
  getLeavesOfType(type: string): Array<{ view: unknown }>;
}

export class FileExplorerAdapter {
  /**
   * Finds all container HTMLElements of file explorer views in the workspace.
   */
  static findExplorerContainers(): HTMLElement[] {
    if (typeof document === "undefined") return [];
    const els = document.querySelectorAll('.workspace-leaf-content[data-type="file-explorer"]');
    return Array.from(els) as HTMLElement[];
  }

  /**
   * Returns native File Explorer views whose complete item model is available.
   * Obsidian virtualizes the DOM, but `fileItems` contains both rendered and
   * detached rows. Filtering this model prevents hidden, detached rows from
   * retaining stale virtual-scroll height.
   */
  static findNativeExplorerViews(workspace: FileExplorerWorkspace): NativeFileExplorerView[] {
    return workspace
      .getLeavesOfType("file-explorer")
      .map((leaf) => leaf.view)
      .filter((view): view is NativeFileExplorerView => {
        if (!view || typeof view !== "object") return false;
        const candidate = view as Partial<NativeFileExplorerView>;
        return (
          !!candidate.fileItems &&
          typeof candidate.fileItems === "object" &&
          typeof candidate.tree?.infinityScroll?.invalidateAll === "function"
        );
      });
  }

  static getNativeFileItems(
    view: NativeFileExplorerView
  ): Array<{ path: string; item: NativeFileExplorerItem }> {
    const items: Array<{ path: string; item: NativeFileExplorerItem }> = [];
    const fileItems = view.fileItems;
    for (const path in fileItems) {
      const item = fileItems[path];
      if (item?.el?.instanceOf(HTMLElement)) {
        items.push({ path, item });
      }
    }
    return items;
  }

  /**
   * Finds all rendered file tree nodes (directories and files) within a file explorer container.
   */
  static findRenderedNodes(container: HTMLElement): HTMLElement[] {
    // Find all elements with data-path attribute, which represent rendered files/folders
    const elements = container.querySelectorAll('[data-path]');
    const nodes: HTMLElement[] = [];
    const seenNodes = new Set<HTMLElement>();
    
    for (const el of Array.from(elements)) {
      if (!el.instanceOf(HTMLElement)) {
        continue;
      }
      // Get the closest tree container element. In modern Obsidian, it is a `.tree-item`.
      // Legacy Obsidian or other plugins might use `.nav-folder` or `.nav-file`.
      const containerNode = el.closest('.tree-item, .nav-folder, .nav-file');
      if (containerNode?.instanceOf(HTMLElement) && !seenNodes.has(containerNode)) {
        seenNodes.add(containerNode);
        nodes.push(containerNode);
      }
    }
    return nodes;
  }

  /**
   * Extracts the vault relative path for a given node.
   */
  static getNodePath(node: HTMLElement): string | null {
    // If the node itself has data-path, return it
    let path = node.getAttribute('data-path');
    if (path) {
      return path;
    }
    // Check if any child has data-path (e.g. .tree-item-self or .nav-folder-title)
    const titleEl = node.querySelector('[data-path]');
    if (titleEl) {
      return titleEl.getAttribute('data-path');
    }
    return null;
  }

  /**
   * Sets the hidden visibility status of a node by adding/removing the CSS class.
   */
  static setNodeHidden(node: HTMLElement, hidden: boolean): boolean {
    if (hidden) {
      if (!node.classList.contains('vp-hidden')) {
        node.classList.add('vp-hidden');
        return true;
      }
    } else {
      if (node.classList.contains('vp-hidden')) {
        node.classList.remove('vp-hidden');
        return true;
      }
    }
    return false;
  }

  /**
   * Sets the hidden visibility status of a node by adding/removing the keyword filter CSS class.
   */
  static setNodeKeywordHidden(node: HTMLElement, hidden: boolean): boolean {
    if (hidden) {
      if (!node.classList.contains('vp-hidden-by-filter')) {
        node.classList.add('vp-hidden-by-filter');
        return true;
      }
    } else {
      if (node.classList.contains('vp-hidden-by-filter')) {
        node.classList.remove('vp-hidden-by-filter');
        return true;
      }
    }
    return false;
  }

  /**
   * Clears all hidden states (.vp-hidden and .vp-hidden-by-filter classes) in a file explorer container.
   */
  static clearAllHiddenStates(container: HTMLElement): boolean {
    let changed = false;
    const hiddenNodes = container.querySelectorAll('.vp-hidden, .vp-hidden-by-filter');
    for (const node of Array.from(hiddenNodes)) {
      if (node.instanceOf(HTMLElement)) {
        if (node.classList.contains('vp-hidden')) {
          node.classList.remove('vp-hidden');
          changed = true;
        }
        if (node.classList.contains('vp-hidden-by-filter')) {
          node.classList.remove('vp-hidden-by-filter');
          changed = true;
        }
      }
    }
    return changed;
  }

  /**
   * Collapses a native folder item if it exposes `setCollapsed` and is not
   * already collapsed. Used by the oversized-subtree fallback to fold a
   * folder that is monopolizing the virtual-scroll render window.
   */
  static collapseFolderItem(item: NativeFileExplorerItem): boolean {
    if (typeof item.setCollapsed !== "function" || item.collapsed === true) {
      return false;
    }
    item.setCollapsed(true);
    return true;
  }

  /**
   * True when Obsidian's cached measurement disagrees with the visibility we
   * just applied: a row we hide that it still counts as visible keeps
   * occupying its height, and a row we show that it thinks is hidden is
   * skipped entirely. Rows it never measured carry no geometry, so they are
   * not stale. Callers must only ask about rows the renderer actually walks
   * (see ExplorerObserver.hasStaleMeasurements) — a hidden row is detached
   * from the DOM, so DOM connectivity says nothing about staleness here.
   */
  static hasStaleMeasurement(item: NativeFileExplorerItem, shouldHide: boolean): boolean {
    const measuredHidden = item.info?.hidden;
    return typeof measuredHidden === "boolean" && measuredHidden !== shouldHide;
  }

  /**
   * CSS hiding does not update Obsidian's cached `info.hidden`, so a stale
   * reading survives reflow. Reflow once for that reading; later syncs reflow
   * only when visibility, scroll, or the startup check actually changed.
   */
  static shouldReflow(visibilityChanged: boolean, resetScroll: boolean, verifyReflow: boolean, stale: boolean, alreadyReflowed: boolean): boolean {
    return visibilityChanged || resetScroll || verifyReflow || (stale && !alreadyReflowed);
  }

  /**
   * Re-scrolls to a row after we un-hide it. A reveal that happened while the
   * row was display:none computed its scroll target from a zero-height row,
   * so the row can end up outside the render window once it becomes visible.
   */
  static scrollItemIntoView(view: NativeFileExplorerView, path: string): boolean {
    const item = view.fileItems[path];
    const scrollIntoView = view.tree?.infinityScroll?.scrollIntoView;
    if (!item || typeof scrollIntoView !== "function") {
      return false;
    }
    scrollIntoView.call(view.tree!.infinityScroll, item, true);
    return true;
  }

  /** Rows currently in the explorer DOM. Virtual scroll recycles these and rewrites data-path. */
  static getRenderedFileItems(
    view: NativeFileExplorerView
  ): Array<{ path: string; item: NativeFileExplorerItem }> {
    const items: Array<{ path: string; item: NativeFileExplorerItem }> = [];
    const seen = new Set<string>();
    for (const container of this.findExplorerContainers()) {
      const nodes = container.querySelectorAll("[data-path]");
      for (let i = 0; i < nodes.length; i++) {
        const path = nodes[i].getAttribute("data-path");
        if (!path || seen.has(path)) continue;
        const item = view.fileItems[path];
        if (item?.el?.instanceOf(HTMLElement)) {
          seen.add(path);
          items.push({ path, item });
        }
      }
    }
    return items;
  }

  static clearRenderedHiddenStates(view: NativeFileExplorerView): boolean {
    let changed = false;
    for (const { item } of this.getRenderedFileItems(view)) {
      changed = this.setNodeHidden(item.el, false) || changed;
      changed = this.setNodeKeywordHidden(item.el, false) || changed;
    }
    return changed;
  }

  static clearNativeHiddenStates(view: NativeFileExplorerView): boolean {
    let changed = false;
    for (const { item } of this.getNativeFileItems(view)) {
      changed = this.setNodeHidden(item.el, false) || changed;
      changed = this.setNodeKeywordHidden(item.el, false) || changed;
    }
    return changed;
  }

  /**
   * Invalidates Obsidian's virtual-scroll measurements after visibility
   * classes change. `compute(true)` eagerly measures the complete current tree
   * so users do not need to scroll repeatedly to discover and compact rows.
   */
  static reflowNativeExplorerView(
    view: NativeFileExplorerView,
    resetScroll: boolean
  ): boolean {
    const virtualScroll = view.tree?.infinityScroll;
    if (!virtualScroll || typeof virtualScroll.invalidateAll !== "function") {
      return false;
    }

    if (resetScroll && virtualScroll.scrollEl) {
      virtualScroll.scrollEl.scrollTop = 0;
    }

    virtualScroll.invalidateAll();
    if (typeof virtualScroll.compute === "function") {
      virtualScroll.compute(true);
    }
    // Obsidian's compute() is a no-op while the explorer is not laid out;
    // report that so callers can retry instead of trusting stale heights.
    return virtualScroll.scrollEl?.offsetParent !== null;
  }

  /**
   * Obsidian injects a plugin's styles.css only after onload() resolves, so a
   * sync during onload can add `vp-hidden` before `display: none` exists and
   * the virtual scroll caches those rows as visible. Probe the live rule.
   */
  static isHiddenClassEffective(): boolean {
    if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
      return true;
    }
    const probe = createDiv({ cls: "vp-hidden" });
    document.body.appendChild(probe);
    const effective = getComputedStyle(probe).display === "none";
    probe.remove();
    return effective;
  }
}

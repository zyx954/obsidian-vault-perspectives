import { PerspectiveDefinition, VaultPerspectivesSettings, DynamicRefreshState } from "./perspective.types";
import { isPathVisible, normalizeFolderPath } from "./PerspectiveMatcher";
import {
  buildDynamicAncestorSet,
  isPathVisibleInDynamicPerspective
} from "./DynamicFolderResolver";
import { RESOLVER_VERSION, computeConfigFingerprint } from "./DynamicPerspectiveRefreshService";
import { App } from "obsidian";
import type { DisplayPathBatchResult } from "./DisplayPathBatch";
import type { VaultSearchIndex } from "../search/VaultSearchIndex";
import type { DynamicPerspectiveRefreshService } from "./DynamicPerspectiveRefreshService";

export class PerspectiveStore {
  settings: VaultPerspectivesSettings;
  private saveCallback: () => Promise<void>;
  private changeListeners: ((activePerspective: PerspectiveDefinition) => void)[] = [];
  private app: App;

  private searchIndex: VaultSearchIndex | null = null;
  private activeDynamicRoots: string[] = [];
  private activeDynamicExclusions: string[] = [];
  private activeDynamicRootsLower = new Set<string>();
  private activeDynamicAncestorsLower = new Set<string>();
  private activeDynamicExclusionsLower = new Set<string>();

  constructor(app: App, settings: VaultPerspectivesSettings, saveCallback: () => Promise<void>) {
    this.app = app;
    this.settings = settings;
    this.saveCallback = saveCallback;
    this.migrateSettings();
  }

  private migrateSettings() {
    let modified = false;
    for (const p of this.settings.perspectives) {
      if (!p.sourceMode) {
        p.sourceMode = "manual-folders";
        modified = true;
      }
      if (!p.folderKeywords) {
        p.folderKeywords = [];
        modified = true;
      }
      if (!p.excludedFolderPaths) {
        p.excludedFolderPaths = [];
        modified = true;
      }
      if (!p.selectedFolderPaths) {
        p.selectedFolderPaths = [];
        modified = true;
      }
    }
    if (modified) {
      void this.saveCallback();
    }
  }

  getSearchIndex(): VaultSearchIndex | null {
    return this.searchIndex;
  }

  getActiveDynamicRoots(): string[] {
    return this.activeDynamicRoots;
  }

  setSearchIndex(searchIndex: VaultSearchIndex) {
    this.searchIndex = searchIndex;
    this.recalculateActivePerspectiveRoots();
  }

  recalculateActivePerspectiveRoots(): void {
    const active = this.getActivePerspective();
    if (
      active.isGlobal ||
      active.sourceMode !== "dynamic-folders" ||
      !this.hasUsableDynamicResolution(active)
    ) {
      this.activeDynamicRoots = [];
      this.activeDynamicExclusions = [];
      this.activeDynamicRootsLower.clear();
      this.activeDynamicAncestorsLower.clear();
      this.activeDynamicExclusionsLower.clear();
      return;
    }

    const roots = active.resolutionCache!.effectiveRoots;
    const exclusions = active.excludedFolderPaths || [];

    this.activeDynamicRoots = roots;
    this.activeDynamicExclusions = exclusions;
    this.activeDynamicRootsLower = new Set(roots.map((root) => root.toLowerCase()));
    this.activeDynamicAncestorsLower = buildDynamicAncestorSet(this.activeDynamicRootsLower);
    this.activeDynamicExclusionsLower = new Set(exclusions.map((path) => path.toLowerCase()));
  }

  getActivePerspective(): PerspectiveDefinition {
    const activeId = this.settings.activePerspectiveId;
    const perspective = this.settings.perspectives.find(p => p.id === activeId);
    return perspective || this.settings.perspectives.find(p => p.isGlobal) || this.settings.perspectives[0];
  }

  /**
   * Prevents startup from applying an empty non-global perspective to the
   * entire native file explorer. Returning to "All files" is safer than hiding the
   * complete tree while Obsidian is still restoring its layout.
   */
  ensureSafeActivePerspective(): boolean {
    const active = this.getActivePerspective();
    if (!active || active.isGlobal) return false;

    const hasUsableScope = active.sourceMode === "dynamic-folders"
      ? this.hasUsableDynamicResolution(active)
      : (active.selectedFolderPaths || []).some((path) => path.trim().length > 0);

    if (hasUsableScope) return false;

    const global = this.settings.perspectives.find((p) => p.isGlobal);
    if (!global) return false;

    this.settings.activePerspectiveId = global.id;
    this.recalculateActivePerspectiveRoots();
    return true;
  }

  async setActivePerspective(id: string): Promise<void> {
    const exists = this.settings.perspectives.some(p => p.id === id);
    if (!exists) return;

    this.settings.activePerspectiveId = id;
    this.ensureSafeActivePerspective();
    this.recalculateActivePerspectiveRoots();

    // Trigger update immediately for snappy UI
    const active = this.getActivePerspective();
    for (const listener of this.changeListeners) {
      listener(active);
    }

    await this.saveCallback();
  }

  onChange(listener: (activePerspective: PerspectiveDefinition) => void) {
    this.changeListeners.push(listener);
  }

  isPathVisible(path: string | null | undefined): boolean {
    const active = this.getActivePerspective();
    if (active.isGlobal) {
      return true;
    }

    if (active.sourceMode === "dynamic-folders") {
      // Never hide the native explorer from an unresolved, empty, or stale
      // cache. Startup and direct view switching must remain fail-open.
      if (!this.hasUsableDynamicResolution(active)) {
        return true;
      }
      return isPathVisibleInDynamicPerspective(
        path,
        this.activeDynamicRootsLower,
        this.activeDynamicAncestorsLower,
        this.activeDynamicExclusionsLower
      );
    } else {
      return isPathVisible(path, active.selectedFolderPaths, false);
    }
  }

  private hasUsableDynamicResolution(perspective: PerspectiveDefinition): boolean {
    const cache = perspective.resolutionCache;
    if (!cache) return false;

    return cache.perspectiveId === perspective.id
      && Array.isArray(cache.effectiveRoots)
      && cache.effectiveRoots.length > 0
      && cache.lastResolvedAt > 0
      && cache.resolverVersion === RESOLVER_VERSION
      && cache.configFingerprint === computeConfigFingerprint(perspective)
      && (cache.resolvedConfigVersion ?? 0) === (perspective.configVersion || 0);
  }

  /** Returns true if a configured file or folder path no longer exists. */
  isPathInvalid(path: string): boolean {
    if (!path || path === "/" || path === "") return false;
    return !this.app.vault.getAbstractFileByPath(path);
  }

  async addPerspective(name: string): Promise<PerspectiveDefinition> {
    const id = "p_" + Date.now();
    const newP: PerspectiveDefinition = {
      id,
      name,
      selectedFolderPaths: [],
      sourceMode: "manual-folders",
      folderKeywords: [],
      excludedFolderPaths: []
    };
    this.settings.perspectives.push(newP);
    await this.saveCallback();
    return newP;
  }

  async deletePerspective(id: string): Promise<boolean> {
    const p = this.settings.perspectives.find(p => p.id === id);
    if (!p || p.isGlobal) return false;

    this.settings.perspectives = this.settings.perspectives.filter(p => p.id !== id);
    if (this.settings.activePerspectiveId === id) {
      this.settings.activePerspectiveId = "global";
    }

    // Trigger update immediately
    const active = this.getActivePerspective();
    for (const listener of this.changeListeners) {
      listener(active);
    }

    await this.saveCallback();
    return true;
  }

  async renamePerspective(id: string, newName: string): Promise<boolean> {
    const p = this.settings.perspectives.find(p => p.id === id);
    if (!p || p.isGlobal) return false;

    p.name = newName;
    await this.saveCallback();
    return true;
  }

  async updateFolderPaths(id: string, paths: string[]): Promise<boolean> {
    const p = this.settings.perspectives.find(p => p.id === id);
    if (!p || p.isGlobal) return false;

    p.selectedFolderPaths = paths;

    // Trigger update immediately
    if (this.settings.activePerspectiveId === id) {
      const active = this.getActivePerspective();
      for (const listener of this.changeListeners) {
        listener(active);
      }
    }

    await this.saveCallback();
    return true;
  }

  /**
   * Adds multiple Vault-relative file or folder paths in one save operation.
   * Missing paths, root/empty values, and duplicates are reported but
   * never persisted, so a partially valid batch can still be applied safely.
   */
  async addExistingPaths(id: string, candidates: string[]): Promise<DisplayPathBatchResult> {
    const result: DisplayPathBatchResult = {
      addedPaths: [],
      duplicatePaths: [],
      invalidPaths: []
    };
    const perspective = this.settings.perspectives.find((item) => item.id === id);
    if (!perspective || perspective.isGlobal) {
      result.invalidPaths = candidates.map((path) => path.trim()).filter(Boolean);
      return result;
    }

    const updatedPaths = [...perspective.selectedFolderPaths];
    const knownPaths = new Set(
      updatedPaths
        .map((path) => normalizeFolderPath(path)?.toLowerCase())
        .filter((path): path is string => Boolean(path))
    );

    for (const rawPath of candidates) {
      const normalizedPath = normalizeFolderPath(rawPath);
      if (!normalizedPath) {
        if (rawPath.trim()) result.invalidPaths.push(rawPath.trim());
        continue;
      }

      const normalizedLower = normalizedPath.toLowerCase();
      if (knownPaths.has(normalizedLower)) {
        result.duplicatePaths.push(normalizedPath);
        continue;
      }

      let abstractFile = this.app.vault.getAbstractFileByPath(normalizedPath);
      if (!abstractFile) {
        const markdownFile = this.app.vault.getAbstractFileByPath(`${normalizedPath}.md`);
        if (markdownFile && !("children" in markdownFile)) {
          abstractFile = markdownFile;
        }
      }
      if (!abstractFile) {
        result.invalidPaths.push(normalizedPath);
        continue;
      }

      const canonicalPath = normalizeFolderPath(abstractFile.path);
      if (!canonicalPath) {
        result.invalidPaths.push(normalizedPath);
        continue;
      }

      const canonicalLower = canonicalPath.toLowerCase();
      if (knownPaths.has(canonicalLower)) {
        result.duplicatePaths.push(canonicalPath);
        continue;
      }

      updatedPaths.push(canonicalPath);
      knownPaths.add(canonicalLower);
      result.addedPaths.push(canonicalPath);
    }

    if (result.addedPaths.length > 0) {
      await this.updateFolderPaths(id, updatedPaths);
    }
    return result;
  }

  /**
   * Moves a perspective up or down in the ordering list.
   */
  async movePerspective(id: string, direction: "up" | "down"): Promise<boolean> {
    const index = this.settings.perspectives.findIndex(p => p.id === id);
    if (index === -1) return false;

    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= this.settings.perspectives.length) {
      return false; // Out of bounds
    }

    // Swap elements in the array
    const temp = this.settings.perspectives[index];
    this.settings.perspectives[index] = this.settings.perspectives[targetIndex];
    this.settings.perspectives[targetIndex] = temp;

    // Trigger update immediately
    const active = this.getActivePerspective();
    for (const listener of this.changeListeners) {
      listener(active);
    }

    await this.saveCallback();
    return true;
  }

  async handleFolderDeleted(deletedPath: string): Promise<boolean> {
    let modified = false;
    for (const p of this.settings.perspectives) {
      if (p.isGlobal) continue;

      // 1. Clean from selectedFolderPaths
      const oldSelectedLength = p.selectedFolderPaths.length;
      p.selectedFolderPaths = p.selectedFolderPaths.filter(path => path !== deletedPath);
      if (p.selectedFolderPaths.length !== oldSelectedLength) {
        modified = true;
      }

      // 2. Clean from excludedFolderPaths
      if (p.excludedFolderPaths) {
        const oldExcludedLength = p.excludedFolderPaths.length;
        p.excludedFolderPaths = p.excludedFolderPaths.filter(path => path !== deletedPath);
        if (p.excludedFolderPaths.length !== oldExcludedLength) {
          modified = true;
        }
      }
    }

    if (modified) {
      this.recalculateActivePerspectiveRoots();
      await this.saveCallback();
    }
    return modified;
  }

  async handleFolderRenamed(oldPath: string, newPath: string): Promise<boolean> {
    let modified = false;
    const oldPathLower = oldPath.toLowerCase();

    for (const p of this.settings.perspectives) {
      if (p.isGlobal) continue;

      // 1. selectedFolderPaths rename
      p.selectedFolderPaths = p.selectedFolderPaths.map((path) => {
        const pathLower = path.toLowerCase();
        if (pathLower === oldPathLower) {
          modified = true;
          return newPath;
        }
        if (pathLower.startsWith(oldPathLower + "/")) {
          modified = true;
          return newPath + path.slice(oldPath.length);
        }
        return path;
      });

      // 2. excludedFolderPaths rename
      if (p.excludedFolderPaths) {
        p.excludedFolderPaths = p.excludedFolderPaths.map((path) => {
          const pathLower = path.toLowerCase();
          if (pathLower === oldPathLower) {
            modified = true;
            return newPath;
          }
          if (pathLower.startsWith(oldPathLower + "/")) {
            modified = true;
            return newPath + path.slice(oldPath.length);
          }
          return path;
        });
      }
    }

    if (modified) {
      this.recalculateActivePerspectiveRoots();
      await this.saveCallback();
    }
    return modified;
  }

  async saveSettingsCallback() {
    await this.saveCallback();
  }

  triggerChangeListeners() {
    const active = this.getActivePerspective();
    for (const listener of this.changeListeners) {
      listener(active);
    }
  }

  markDynamicPerspectivesDirty(): void {
    let modified = false;
    for (const p of this.settings.perspectives) {
      if (p.sourceMode === "dynamic-folders") {
        if (!p.resolutionCache) {
          p.resolutionCache = {
            perspectiveId: p.id,
            effectiveRoots: [],
            lastResolvedAt: 0,
            resolverVersion: RESOLVER_VERSION,
            configFingerprint: computeConfigFingerprint(p),
            dirty: true,
            dirtySince: Date.now(),
            pendingFolderChangeCount: 1,
            resolvedConfigVersion: 0
          };
          modified = true;
        } else {
          if (!p.resolutionCache.dirty) {
            p.resolutionCache.dirty = true;
            p.resolutionCache.dirtySince = Date.now();
          }
          p.resolutionCache.pendingFolderChangeCount++;
          modified = true;
        }
      }
    }
    if (modified) {
      void this.saveCallback();
    }
  }

  markPerspectiveDirty(perspectiveId: string): void {
    const p = this.settings.perspectives.find((x) => x.id === perspectiveId);
    if (p && p.sourceMode === "dynamic-folders") {
      p.configVersion = (p.configVersion || 0) + 1;
      if (!p.resolutionCache) {
        p.resolutionCache = {
          perspectiveId: p.id,
          effectiveRoots: [],
          lastResolvedAt: 0,
          resolverVersion: RESOLVER_VERSION,
          configFingerprint: computeConfigFingerprint(p),
          dirty: true,
          dirtySince: Date.now(),
          pendingFolderChangeCount: 0,
          resolvedConfigVersion: 0
        };
      } else {
        p.resolutionCache.dirty = true;
        p.resolutionCache.dirtySince = p.resolutionCache.dirtySince || Date.now();
      }
    }
  }

  getRefreshState(
    perspectiveId: string,
    refreshService?: Pick<DynamicPerspectiveRefreshService, "getResolvingIds" | "getError">
  ): DynamicRefreshState {
    const p = this.settings.perspectives.find((x) => x.id === perspectiveId);
    if (!p || p.sourceMode !== "dynamic-folders") {
      return {
        perspectiveId,
        status: "error",
        pendingFolderChangeCount: 0,
        configVersion: 0
      };
    }

    const configFingerprint = computeConfigFingerprint(p);
    const configVersion = p.configVersion || 0;

    if (refreshService && refreshService.getResolvingIds().has(perspectiveId)) {
      return {
        perspectiveId,
        status: "resolving",
        lastResolvedAt: p.resolutionCache?.lastResolvedAt,
        dirtySince: p.resolutionCache?.dirtySince,
        pendingFolderChangeCount: p.resolutionCache?.pendingFolderChangeCount || 0,
        configVersion,
        resolvedConfigVersion: p.resolutionCache?.resolvedConfigVersion
      };
    }

    const err = refreshService ? refreshService.getError(perspectiveId) : undefined;
    if (err) {
      return {
        perspectiveId,
        status: "error",
        lastResolvedAt: p.resolutionCache?.lastResolvedAt,
        dirtySince: p.resolutionCache?.dirtySince,
        pendingFolderChangeCount: p.resolutionCache?.pendingFolderChangeCount || 0,
        configVersion,
        resolvedConfigVersion: p.resolutionCache?.resolvedConfigVersion
      };
    }

    const cache = p.resolutionCache;
    if (!cache) {
      return {
        perspectiveId,
        status: "not-resolved",
        pendingFolderChangeCount: 0,
        configVersion
      };
    }

    const isFingerprintMismatch = cache.configFingerprint !== configFingerprint;
    const isResolverVersionMismatch = cache.resolverVersion !== RESOLVER_VERSION;
    const isDirty = cache.dirty || isFingerprintMismatch || isResolverVersionMismatch;

    return {
      perspectiveId,
      status: isDirty ? "dirty" : "fresh",
      lastResolvedAt: cache.lastResolvedAt,
      dirtySince: cache.dirtySince,
      pendingFolderChangeCount: cache.pendingFolderChangeCount,
      configVersion,
      resolvedConfigVersion: cache.resolvedConfigVersion
    };
  }
}

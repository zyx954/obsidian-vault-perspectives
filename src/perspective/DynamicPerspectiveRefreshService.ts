import { PerspectiveStore } from "./PerspectiveStore";
import { VaultSearchIndex } from "../search/VaultSearchIndex";
import { PerspectiveDefinition } from "./perspective.types";
import { FrontmatterLookup, fileMatchesFileRules, hasFileLevelRules, resolveDynamicFolders } from "./DynamicFolderResolver";

export const RESOLVER_VERSION = 2;

export interface RefreshResult {
  success: boolean;
  matchedFolderCount: number;
  matchedFileCount?: number;
  effectiveRootCount: number;
  elapsedMs: number;
  /** False when a live refresh found the cached roots already current. */
  changed?: boolean;
  error?: string;
}

export interface RefreshOptions {
  /**
   * Background refresh after a vault or metadata change: skips the save when
   * nothing changed and reports changes through `onLiveRootsChanged` instead
   * of the perspective change listeners, which reset the explorer scroll.
   */
  live?: boolean;
}

export interface RefreshAllResult {
  totalCount: number;
  successCount: number;
  failedCount: number;
  results: Record<string, RefreshResult>;
}

export function computeConfigFingerprint(p: PerspectiveDefinition): string {
  const kws = [...(p.folderKeywords || [])].sort().join(",");
  const excl = [...(p.excludedFolderPaths || [])].sort().join(",");
  const base = `${kws}|${excl}`;
  // File-level parts are appended only when present so fingerprints of
  // folder-only perspectives, and their persisted caches, stay valid.
  const fileKws = [...(p.fileKeywords || [])].sort().join(",");
  const props = (p.propertyRules || [])
    .map((rule) => `${rule.key}=${rule.value}`)
    .sort()
    .join(",");
  if (!fileKws && !props) return base;
  return `${base}|f:${fileKws}|p:${props}`;
}

export class DynamicPerspectiveRefreshService {
  private store: PerspectiveStore;
  private searchIndex: VaultSearchIndex;
  private resolvingIds = new Set<string>();
  private errors = new Map<string, string>();
  private getFrontmatter?: FrontmatterLookup;
  /** Files matched by file-level rules at the last resolve, per perspective (in memory). */
  private matchedFiles = new Map<string, Set<string>>();
  /** Called after a live refresh changed the active perspective's roots. */
  onLiveRootsChanged?: () => void;

  constructor(store: PerspectiveStore, searchIndex: VaultSearchIndex, getFrontmatter?: FrontmatterLookup) {
    this.store = store;
    this.searchIndex = searchIndex;
    this.getFrontmatter = getFrontmatter;
  }

  getResolvingIds(): Set<string> {
    return this.resolvingIds;
  }

  getError(perspectiveId: string): string | undefined {
    return this.errors.get(perspectiveId);
  }

  async refreshPerspective(perspectiveId: string, options: RefreshOptions = {}): Promise<RefreshResult> {
    const p = this.store.settings.perspectives.find((x) => x.id === perspectiveId);
    if (!p || p.sourceMode !== "dynamic-folders") {
      return {
        success: false,
        matchedFolderCount: 0,
        effectiveRootCount: 0,
        elapsedMs: 0,
        error: "Perspective not found or not in dynamic-folders mode."
      };
    }

    if (this.resolvingIds.has(perspectiveId)) {
      return {
        success: false,
        matchedFolderCount: 0,
        effectiveRootCount: 0,
        elapsedMs: 0,
        error: "Refresh already in progress"
      };
    }

    if (!this.searchIndex.getIsReady()) {
      return {
        success: false,
        matchedFolderCount: 0,
        effectiveRootCount: 0,
        elapsedMs: 0,
        error: "Search index is still loading. Try again shortly."
      };
    }

    this.resolvingIds.add(perspectiveId);
    this.errors.delete(perspectiveId);
    const startTime = Date.now();

    try {
      const entries = this.searchIndex.getAllEntries();
      const result = resolveDynamicFolders(
        p.folderKeywords || [],
        p.excludedFolderPaths || [],
        entries,
        {
          fileKeywords: p.fileKeywords,
          propertyRules: p.propertyRules,
          getFrontmatter: this.getFrontmatter
        }
      );
      this.matchedFiles.set(p.id, new Set(result.matchedFilePaths));

      if (options.live && this.isCacheCurrent(p, result.effectiveMatchedRoots)) {
        return {
          success: true,
          matchedFolderCount: result.matchedFolderPaths.length,
          matchedFileCount: result.matchedFilePaths.length,
          effectiveRootCount: result.effectiveMatchedRoots.length,
          elapsedMs: Date.now() - startTime,
          changed: false
        };
      }

      // Build Cache
      p.resolutionCache = {
        perspectiveId: p.id,
        effectiveRoots: result.effectiveMatchedRoots,
        lastResolvedAt: Date.now(),
        resolverVersion: RESOLVER_VERSION,
        configFingerprint: computeConfigFingerprint(p),
        dirty: false,
        pendingFolderChangeCount: 0,
        resolvedConfigVersion: p.configVersion || 0
      };

      // Save Settings
      await this.store.saveSettingsCallback();

      // If current perspective is the active one, rebuild query in store and sync
      const active = this.store.getActivePerspective();
      if (active.id === perspectiveId) {
        this.store.recalculateActivePerspectiveRoots();
        if (options.live) {
          this.onLiveRootsChanged?.();
        } else {
          // Trigger store listeners which will sync the observer
          this.store.triggerChangeListeners();
        }
      }

      const elapsed = Date.now() - startTime;
      return {
        success: true,
        matchedFolderCount: result.matchedFolderPaths.length,
        matchedFileCount: result.matchedFilePaths.length,
        effectiveRootCount: result.effectiveMatchedRoots.length,
        elapsedMs: elapsed,
        changed: true
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.errors.set(perspectiveId, errMsg);
      return {
        success: false,
        matchedFolderCount: 0,
        effectiveRootCount: 0,
        elapsedMs: Date.now() - startTime,
        error: errMsg
      };
    } finally {
      this.resolvingIds.delete(perspectiveId);
    }
  }

  private isCacheCurrent(p: PerspectiveDefinition, roots: string[]): boolean {
    const cache = p.resolutionCache;
    if (!cache || cache.dirty || cache.lastResolvedAt <= 0) return false;
    if (cache.resolverVersion !== RESOLVER_VERSION) return false;
    if (cache.configFingerprint !== computeConfigFingerprint(p)) return false;
    if ((cache.resolvedConfigVersion ?? 0) !== (p.configVersion || 0)) return false;
    if (cache.effectiveRoots.length !== roots.length) return false;
    const cached = new Set(cache.effectiveRoots);
    return roots.every((root) => cached.has(root));
  }

  /**
   * True when a metadata change of one note can change the result of a live
   * perspective with property rules: its match state now differs from the last
   * resolve, or that perspective has not been resolved yet. Typing in a note
   * fires "changed" on every save; without this check each save re-resolved
   * every live perspective over the whole vault (2026-12-05: 38% of JS time
   * while typing).
   */
  fileChangeAffectsLive(
    path: string,
    normalizedName: string,
    frontmatter: Record<string, unknown> | null | undefined
  ): boolean {
    const live = this.store.settings.perspectives.filter(
      (p) => p.sourceMode === "dynamic-folders" && !p.isGlobal && (p.propertyRules || []).length > 0
    );
    for (const p of live) {
      const matched = this.matchedFiles.get(p.id);
      if (!matched) return true;
      if (matched.has(path) !== fileMatchesFileRules(normalizedName, frontmatter, p)) return true;
    }
    return false;
  }

  /**
   * Re-resolves every dynamic perspective with file keywords or property
   * rules. Their matches follow note edits, so they refresh automatically
   * instead of waiting for a manual refresh like folder keywords do.
   */
  async refreshLivePerspectives(): Promise<void> {
    const livePerspectives = this.store.settings.perspectives.filter(
      (p) => p.sourceMode === "dynamic-folders" && !p.isGlobal && hasFileLevelRules(p)
    );
    for (const p of livePerspectives) {
      await this.refreshPerspective(p.id, { live: true });
    }
  }

  async refreshActivePerspective(): Promise<RefreshResult> {
    const active = this.store.getActivePerspective();
    return this.refreshPerspective(active.id);
  }

  async refreshAllPerspectives(): Promise<RefreshAllResult> {
    const dynamicPerspectives = this.store.settings.perspectives.filter(
      (p) => p.sourceMode === "dynamic-folders" && !p.isGlobal
    );

    let successCount = 0;
    let failedCount = 0;
    const results: Record<string, RefreshResult> = {};

    for (const p of dynamicPerspectives) {
      const res = await this.refreshPerspective(p.id);
      results[p.id] = res;
      if (res.success) {
        successCount++;
      } else {
        failedCount++;
      }
    }

    return {
      totalCount: dynamicPerspectives.length,
      successCount,
      failedCount,
      results
    };
  }
}

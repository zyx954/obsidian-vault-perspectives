export type PerspectiveSourceMode = "manual-folders" | "dynamic-folders";

export interface PersistedDynamicResolution {
  perspectiveId: string;
  effectiveRoots: string[];
  lastResolvedAt: number;
  resolverVersion: number;
  configFingerprint: string;
  dirty: boolean;
  dirtySince?: number;
  pendingFolderChangeCount: number;
  resolvedConfigVersion?: number;
}

export interface DynamicRefreshState {
  perspectiveId: string;
  status: "fresh" | "dirty" | "not-resolved" | "resolving" | "error";
  lastResolvedAt?: number;
  dirtySince?: number;
  pendingFolderChangeCount: number;
  configVersion: number;
  resolvedConfigVersion?: number;
}

/**
 * Matches a file when its frontmatter property `key` equals `value`, or, for
 * list properties, contains `value`. An empty `value` matches any non-empty
 * property value.
 */
export interface PropertyRule {
  key: string;
  value: string;
}

export interface PerspectiveDefinition {
  id: string;
  name: string;
  icon?: string;
  selectedFolderPaths: string[];
  isGlobal?: boolean;
  sourceMode?: PerspectiveSourceMode;
  folderKeywords?: string[];
  excludedFolderPaths?: string[];
  /** Dynamic mode: file names containing any keyword are shown individually. */
  fileKeywords?: string[];
  /** Dynamic mode: files whose frontmatter satisfies any rule are shown individually. */
  propertyRules?: PropertyRule[];
  configVersion?: number;
  resolutionCache?: PersistedDynamicResolution;
}

export interface VaultPerspectivesSettings {
  version: number;
  activePerspectiveId: string;
  perspectives: PerspectiveDefinition[];
  showHiddenCreationNotice: boolean;
}

export const DEFAULT_SETTINGS: VaultPerspectivesSettings = {
  version: 1,
  activePerspectiveId: "global",
  perspectives: [
    {
      id: "global",
      name: "All files",
      icon: "globe",
      selectedFolderPaths: [],
      isGlobal: true
    }
  ],
  showHiddenCreationNotice: true
};

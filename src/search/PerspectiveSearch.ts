import { SearchEntry } from "./search.types";
import { normalizeFolderPath } from "../perspective/PerspectiveMatcher";

export type FilterMode = "exact-name" | "folder-scope";

/**
 * Standardizes the text query for ignore-case and space-trimmed matching.
 */
export function normalizeFilterText(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().trim();
}

/**
 * Returns all ancestor directory paths for a given vault relative path.
 * E.g., "A/B/C" -> ["A/B", "A"]
 */
export function getAncestorPaths(path: string): string[] {
  const parts = path.split("/");
  const ancestors: string[] = [];
  for (let i = parts.length - 1; i > 0; i--) {
    ancestors.push(parts.slice(0, i).join("/"));
  }
  return ancestors;
}

/**
 * Checks if a given pre-lowercased path is inside the folder scope of pre-lowercased perspective paths.
 */
export function isPathInsidePerspective(
  pathLower: string,
  selectedFolderPathsLower: string[]
): boolean {
  return selectedFolderPathsLower.some((selectedLower) => {
    return (
      pathLower === selectedLower ||
      pathLower.startsWith(selectedLower + "/")
    );
  });
}

export interface SearchResult {
  matched: Set<string>;
  ancestors: Set<string>;
  matchedFolderRoots: Set<string>;
}

/**
 * Performs high-performance name matching based on the chosen mode.
 * All matched folder/file entries participate in filtering (no truncation limit).
 */
export function searchPerspective(
  query: string,
  selectedFolderPaths: string[],
  isGlobal: boolean,
  entries: SearchEntry[],
  mode: FilterMode
): SearchResult {
  const normalizedQuery = normalizeFilterText(query);
  const matched = new Set<string>();
  const ancestors = new Set<string>();
  const matchedFolderRoots = new Set<string>();

  if (!normalizedQuery) {
    return { matched, ancestors, matchedFolderRoots };
  }

  // Pre-normalize all selected folder paths once
  const selectedFolderPathsLower = isGlobal
    ? []
    : selectedFolderPaths
        .map((p) => {
          const norm = normalizeFolderPath(p);
          return norm ? norm.toLowerCase() : "";
        })
        .filter(Boolean);

  if (mode === "exact-name") {
    for (const entry of entries) {
      // 1. Perspective check
      if (!isGlobal && !isPathInsidePerspective(entry.pathLower, selectedFolderPathsLower)) {
        continue;
      }

      // 2. Name match check
      if (entry.normalizedName.includes(normalizedQuery)) {
        matched.add(entry.path);
        
        // Calculate ancestors and add them
        const itemAncestors = getAncestorPaths(entry.path);
        for (const ancestor of itemAncestors) {
          ancestors.add(ancestor);
        }
      }
    }
  } else if (mode === "folder-scope") {
    const rawMatchedFolders: string[] = [];

    for (const entry of entries) {
      // 1. Only folders can match
      if (entry.type !== "folder") {
        continue;
      }

      // 2. Perspective check
      if (!isGlobal && !isPathInsidePerspective(entry.pathLower, selectedFolderPathsLower)) {
        continue;
      }

      // 3. Name match check
      if (entry.normalizedName.includes(normalizedQuery)) {
        rawMatchedFolders.push(entry.path);
      }
    }

    // Sort by path length to process ancestors first for compression
    rawMatchedFolders.sort((a, b) => a.length - b.length);

    for (const folder of rawMatchedFolders) {
      const folderLower = folder.toLowerCase();
      // Compress: check if any existing compressed root is an ancestor of folder
      const isDescendant = Array.from(matchedFolderRoots).some((parent) => {
        const parentLower = parent.toLowerCase();
        return folderLower.startsWith(parentLower + "/");
      });
      if (!isDescendant) {
        matchedFolderRoots.add(folder);
      }
    }
  }

  return { matched, ancestors, matchedFolderRoots };
}

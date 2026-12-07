import { SearchEntry } from "../search/search.types";
import { normalizeFilterText } from "../search/PerspectiveSearch";
import { normalizeFolderPath } from "./PerspectiveMatcher";
import { PropertyRule } from "./perspective.types";

/** Returns the frontmatter of a file path, or undefined when it has none. */
export type FrontmatterLookup = (path: string) => Record<string, unknown> | null | undefined;

export interface DynamicFileMatchOptions {
  fileKeywords?: string[];
  propertyRules?: PropertyRule[];
  getFrontmatter?: FrontmatterLookup;
}

export interface DynamicPerspectiveResult {
  matchedFolderPaths: string[];
  matchedFilePaths: string[];
  excludedFolderPaths: string[];
  effectiveMatchedRoots: string[];
  includedCount: number;
  excludedCount: number;
}

function hasSelfOrAncestor(pathLower: string, pathsLower: ReadonlySet<string>): boolean {
  let current = pathLower;
  while (current) {
    if (pathsLower.has(current)) return true;
    const separator = current.lastIndexOf("/");
    if (separator < 0) return false;
    current = current.slice(0, separator);
  }
  return false;
}

function hasAncestor(pathLower: string, pathsLower: ReadonlySet<string>): boolean {
  let separator = pathLower.lastIndexOf("/");
  while (separator >= 0) {
    const parent = pathLower.slice(0, separator);
    if (pathsLower.has(parent)) return true;
    separator = parent.lastIndexOf("/");
  }
  return false;
}

export function buildDynamicAncestorSet(effectiveRootsLower: ReadonlySet<string>): Set<string> {
  const ancestors = new Set<string>();
  for (const root of effectiveRootsLower) {
    let separator = root.lastIndexOf("/");
    while (separator >= 0) {
      const parent = root.slice(0, separator);
      ancestors.add(parent);
      separator = parent.lastIndexOf("/");
    }
  }
  return ancestors;
}

/**
 * Returns whether a path is in an excluded folder subtree.
 */
export function isPathExcluded(path: string, excludedFolderPaths: string[]): boolean {
  const pathLower = path.toLowerCase();
  return excludedFolderPaths.some((excluded) => {
    const excludedLower = excluded.toLowerCase();
    return (
      pathLower === excludedLower ||
      pathLower.startsWith(excludedLower + "/")
    );
  });
}

function normalizedPropertyRules(rules: PropertyRule[] | undefined): PropertyRule[] {
  return (rules || [])
    .map((rule) => ({ key: (rule.key || "").trim(), value: rule.value || "" }))
    .filter((rule) => rule.key.length > 0);
}

function readProperty(frontmatter: Record<string, unknown>, key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(frontmatter, key)) return frontmatter[key];
  // Obsidian treats property names case-insensitively.
  const keyLower = key.toLowerCase();
  for (const candidate of Object.keys(frontmatter)) {
    if (candidate.toLowerCase() === keyLower) return frontmatter[candidate];
  }
  return undefined;
}

function scalarText(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return normalizeFilterText(String(value));
  }
  return null;
}

/**
 * Exact (normalized) value comparison; list properties match when any item
 * matches. Substring matching is deliberately avoided so "work" never
 * matches "homework".
 */
export function matchesPropertyRule(
  frontmatter: Record<string, unknown> | null | undefined,
  rule: PropertyRule
): boolean {
  if (!frontmatter) return false;
  const raw = readProperty(frontmatter, rule.key);
  const items = Array.isArray(raw) ? raw : [raw];
  const texts = items.map(scalarText).filter((text): text is string => Boolean(text));
  const wanted = normalizeFilterText(rule.value || "");
  if (!wanted) return texts.length > 0;
  return texts.includes(wanted);
}

/** True when the perspective has rules whose matches follow file edits. */
export function hasFileLevelRules(p: { fileKeywords?: string[]; propertyRules?: PropertyRule[] }): boolean {
  return (p.fileKeywords || []).some((kw) => kw.trim().length > 0)
    || normalizedPropertyRules(p.propertyRules).length > 0;
}

/**
 * Whether one file matches a perspective's file-level rules (file keyword on
 * the normalized name, or any property rule). Mirrors the per-file branch of
 * resolveDynamicFolders, so a cached match set can be checked incrementally.
 */
export function fileMatchesFileRules(
  normalizedName: string,
  frontmatter: Record<string, unknown> | null | undefined,
  p: { fileKeywords?: string[]; propertyRules?: PropertyRule[] }
): boolean {
  const fileKeywords = (p.fileKeywords || []).map((k) => normalizeFilterText(k)).filter(Boolean);
  if (fileKeywords.some((keyword) => normalizedName.includes(keyword))) return true;
  return normalizedPropertyRules(p.propertyRules).some((rule) => matchesPropertyRule(frontmatter, rule));
}

/**
 * Resolves the effective roots and counts for a dynamic perspective.
 * Folder keywords match folder names; file keywords and property rules match
 * individual files. All rules are OR-combined, and exclusions apply to both.
 */
export function resolveDynamicFolders(
  keywords: string[],
  excludedPaths: string[],
  entries: SearchEntry[],
  fileOptions: DynamicFileMatchOptions = {}
): DynamicPerspectiveResult {
  const matchedFolders: string[] = [];
  const matchedFiles: string[] = [];
  const normalizedKeywords = keywords.map(k => normalizeFilterText(k)).filter(Boolean);
  const normalizedFileKeywords = (fileOptions.fileKeywords || [])
    .map(k => normalizeFilterText(k))
    .filter(Boolean);
  const propertyRules = fileOptions.getFrontmatter
    ? normalizedPropertyRules(fileOptions.propertyRules)
    : [];

  if (normalizedKeywords.length === 0 && normalizedFileKeywords.length === 0 && propertyRules.length === 0) {
    return {
      matchedFolderPaths: [],
      matchedFilePaths: [],
      excludedFolderPaths: excludedPaths,
      effectiveMatchedRoots: [],
      includedCount: 0,
      excludedCount: 0
    };
  }

  // 1. Find all folders matching any folder keyword, and all files matching
  // any file keyword or property rule
  for (const entry of entries) {
    if (entry.type === "folder") {
      const matched = normalizedKeywords.some(keyword =>
        entry.normalizedName.includes(keyword)
      );
      if (matched) {
        matchedFolders.push(entry.path);
      }
      continue;
    }

    if (normalizedFileKeywords.some((keyword) => entry.normalizedName.includes(keyword))) {
      matchedFiles.push(entry.path);
      continue;
    }

    if (propertyRules.length > 0 && entry.pathLower.endsWith(".md")) {
      const frontmatter = fileOptions.getFrontmatter!(entry.path);
      if (propertyRules.some((rule) => matchesPropertyRule(frontmatter, rule))) {
        matchedFiles.push(entry.path);
      }
    }
  }

  // 2. Classify matches based on exclusion
  const includedMatched: string[] = [];
  const excludedPathsLower = new Set(excludedPaths.map((path) => path.toLowerCase()));
  let excludedCount = 0;

  for (const path of [...matchedFolders, ...matchedFiles]) {
    if (hasSelfOrAncestor(path.toLowerCase(), excludedPathsLower)) {
      excludedCount++;
    } else {
      includedMatched.push(path);
    }
  }

  // 3. Compress effective matched roots
  const includedPathsLower = new Set(includedMatched.map((path) => path.toLowerCase()));
  const effectiveMatchedRoots: string[] = [];

  for (const folder of includedMatched) {
    const folderLower = folder.toLowerCase();
    if (!hasAncestor(folderLower, includedPathsLower)) {
      effectiveMatchedRoots.push(folder);
    }
  }

  return {
    matchedFolderPaths: matchedFolders,
    matchedFilePaths: matchedFiles,
    excludedFolderPaths: excludedPaths,
    effectiveMatchedRoots,
    includedCount: includedMatched.length,
    excludedCount
  };
}

/**
 * Checks if a given path is visible within a dynamic folder perspective scope.
 */
export function isPathVisibleInDynamicPerspective(
  path: string | null | undefined,
  effectiveRootsLower: ReadonlySet<string>,
  effectiveAncestorsLower: ReadonlySet<string>,
  excludedPathsLower: ReadonlySet<string>
): boolean {
  const normPath = normalizeFolderPath(path);
  if (!normPath) {
    return true; // Root is always visible
  }

  const normPathLower = normPath.toLowerCase();

  // 1. Exclude check
  if (hasSelfOrAncestor(normPathLower, excludedPathsLower)) {
    return false;
  }

  // 2. A node is visible when it is a root/descendant, or a necessary
  // ancestor of at least one effective root. Both checks are bounded by path
  // depth rather than by the number of matched roots.
  return (
    effectiveAncestorsLower.has(normPathLower) ||
    hasSelfOrAncestor(normPathLower, effectiveRootsLower)
  );
}

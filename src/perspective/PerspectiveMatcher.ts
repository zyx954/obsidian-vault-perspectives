export function normalizeFolderPath(value: string | null | undefined): string | null {
  const normalized = String(value ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\.?\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');

  return normalized.length > 0 ? normalized : null;
}

/**
 * Checks if a given path is visible within selected file or folder paths.
 * A path is visible if:
 * 1. The view is the built-in "All files" view.
 * 2. It is root or empty.
 * 3. It matches one of the selected paths.
 * 4. It is a descendant of a selected folder path (e.g. path is "A/B/C" and selected is "A/B").
 * 5. It is an ancestor of a selected file or folder path (needed to render the hierarchy to that path).
 */
export function isPathVisible(
  path: string | null | undefined,
  selectedFolderPaths: string[],
  isGlobal: boolean
): boolean {
  if (isGlobal) {
    return true;
  }

  const normPath = normalizeFolderPath(path);
  if (!normPath) {
    return true; // Root is always visible
  }

  const normPathLower = normPath.toLowerCase();

  return selectedFolderPaths.some((selected) => {
    const normSelected = normalizeFolderPath(selected);
    if (!normSelected) {
      return false;
    }
    const normSelectedLower = normSelected.toLowerCase();

    return (
      normPathLower === normSelectedLower ||
      normPathLower.startsWith(normSelectedLower + "/") ||
      normSelectedLower.startsWith(normPathLower + "/")
    );
  });
}

/**
 * True when `path` is the active file or one of its ancestor folders.
 * Case-insensitive, matching isPathVisible().
 */
export function isOnActiveFileChain(
  path: string | null | undefined,
  activeFilePath: string | null | undefined
): boolean {
  const normPath = normalizeFolderPath(path);
  const normActive = normalizeFolderPath(activeFilePath);
  if (!normPath || !normActive) {
    return false;
  }
  const pathLower = normPath.toLowerCase();
  const activeLower = normActive.toLowerCase();
  return activeLower === pathLower || activeLower.startsWith(pathLower + "/");
}

/**
 * True when `path` should stay visible because `revealedPath` was just revealed
 * while hidden: the revealed path itself, its descendants, and its ancestors.
 * An empty revealed path never exempts anything.
 */
export function isRevealExempt(
  path: string | null | undefined,
  revealedPath: string | null | undefined
): boolean {
  if (!revealedPath) {
    return false;
  }
  return isPathVisible(path, [revealedPath], false);
}

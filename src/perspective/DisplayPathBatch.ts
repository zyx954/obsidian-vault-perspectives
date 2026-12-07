export interface DisplayPathBatchResult {
  addedPaths: string[];
  duplicatePaths: string[];
  invalidPaths: string[];
}

/** Parses one Vault-relative file or folder path per line. */
export function parseDisplayPathLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

import { App, TAbstractFile, TFolder } from "obsidian";
import { SearchEntry } from "./search.types";
import { normalizeFolderPath } from "../perspective/PerspectiveMatcher";

export function normalizeName(name: string): string {
  return name.normalize("NFKC").toLocaleLowerCase().trim();
}

export class VaultSearchIndex {
  private app: App;
  private entries: Map<string, SearchEntry> = new Map(); // path -> SearchEntry
  private isReady: boolean = false;
  private onReadyCallbacks: (() => void)[] = [];

  constructor(app: App) {
    this.app = app;
  }

  /**
   * Initializes the search index asynchronously to prevent freezing.
   */
  init() {
    this.app.workspace.onLayoutReady(() => {
      const schedule = typeof window.requestIdleCallback === "function"
        ? (cb: () => void) => window.requestIdleCallback(cb)
        : (cb: () => void) => window.setTimeout(cb, 100);

      schedule(() => {
        const files = this.app.vault.getAllLoadedFiles();
        for (const file of files) {
          this.indexFile(file);
        }
        this.isReady = true;
        for (const cb of this.onReadyCallbacks) {
          cb();
        }
        this.onReadyCallbacks = [];
      });
    });
  }

  onReady(callback: () => void) {
    if (this.isReady) {
      callback();
    } else {
      this.onReadyCallbacks.push(callback);
    }
  }

  getIsReady(): boolean {
    return this.isReady;
  }

  private indexFile(file: TAbstractFile) {
    if (file.path === "/" || !file.name) return; // Skip vault root itself
    const parentPath = file.parent ? file.parent.path : "";
    const type: "file" | "folder" = file instanceof TFolder ? "folder" : "file";
    const normPath = normalizeFolderPath(file.path) || "";
    
    this.entries.set(file.path, {
      path: file.path,
      pathLower: normPath.toLowerCase(),
      name: file.name,
      normalizedName: normalizeName(file.name),
      parentPath: parentPath === "/" ? "" : parentPath,
      type
    });
  }

  addFile(file: TAbstractFile) {
    this.indexFile(file);
  }

  removeFile(path: string) {
    this.entries.delete(path);
  }

  renameFile(oldPath: string, file: TAbstractFile) {
    this.entries.delete(oldPath);
    this.indexFile(file);
    
    // If it's a folder, update descendants in the index as well
    if (file instanceof TFolder) {
      const prefix = oldPath + "/";
      const newPrefix = file.path + "/";
      for (const [p, entry] of this.entries.entries()) {
        if (p.startsWith(prefix)) {
          this.entries.delete(p);
          const newPath = newPrefix + p.substring(prefix.length);
          const newParent = entry.parentPath.startsWith(prefix)
            ? newPrefix + entry.parentPath.substring(prefix.length)
            : entry.parentPath;
          const normNewPath = normalizeFolderPath(newPath) || "";
          
          this.entries.set(newPath, {
            ...entry,
            path: newPath,
            pathLower: normNewPath.toLowerCase(),
            parentPath: newParent === "/" ? "" : newParent
          });
        }
      }
    }
  }

  getAllEntries(): SearchEntry[] {
    return Array.from(this.entries.values());
  }

  clear() {
    this.entries.clear();
    this.isReady = false;
  }
}

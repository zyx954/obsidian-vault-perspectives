import { asyncHandler } from "../async-handler";
import { App, Modal, Setting } from "obsidian";
import { PerspectiveDefinition } from "../perspective/perspective.types";
import { PerspectiveStore } from "../perspective/PerspectiveStore";
import { resolveDynamicFolders, isPathExcluded } from "../perspective/DynamicFolderResolver";

export class DynamicMatchManagerModal extends Modal {
  private store: PerspectiveStore;
  private p: PerspectiveDefinition;
  private onSave: () => void;

  private searchQuery: string = "";
  private listEl!: HTMLElement;
  private limitWarningEl!: HTMLElement;

  constructor(app: App, store: PerspectiveStore, p: PerspectiveDefinition, onSave: () => void) {
    super(app);
    this.store = store;
    this.p = p;
    this.onSave = onSave;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();

    contentEl.createEl("h2", { text: `Manage matched folders: ${this.p.name}` });

    // Search bar setting
    new Setting(contentEl)
      .setName("Search folders")
      .setDesc("Filter matched folders by name or relative path.")
      .addText((text) => {
        text
          .setPlaceholder("Search folder name or path...")
          .onChange((val) => {
            this.searchQuery = val.toLowerCase().trim();
            this.renderList();
          });
      });

    this.limitWarningEl = contentEl.createDiv({
      cls: "vp-modal-limit-warning",
      attr: { style: "color: var(--text-warning); font-size: var(--font-size-small); margin: 8px 0; display: none;" }
    });

    this.listEl = contentEl.createDiv({
      cls: "vp-modal-folder-list",
      attr: { style: "max-height: 400px; overflow-y: auto; border: 1px solid var(--border-color); padding: 8px; border-radius: 4px;" }
    });

    this.renderList();
  }

  renderList() {
    this.listEl.empty();

    // Resolve current dynamic matching folders
    const entries = this.store.getSearchIndex()?.getAllEntries() || [];
    const keywords = this.p.folderKeywords || [];
    const exclusions = this.p.excludedFolderPaths || [];

    const { matchedFolderPaths } = resolveDynamicFolders(keywords, exclusions, entries);

    // Apply search filter if query is non-empty
    let filtered = matchedFolderPaths;
    if (this.searchQuery) {
      filtered = matchedFolderPaths.filter((path) => {
        const pathLower = path.toLowerCase();
        const parts = path.split("/");
        const folderName = parts[parts.length - 1].toLowerCase();
        return pathLower.includes(this.searchQuery) || folderName.includes(this.searchQuery);
      });
    }

    const MAX_RENDER = 100;
    if (filtered.length > MAX_RENDER) {
      this.limitWarningEl.setText(`Showing first ${MAX_RENDER} of ${filtered.length} matching folders. Keep typing to narrow down.`);
      this.limitWarningEl.show();
    } else {
      this.limitWarningEl.hide();
    }

    const toRender = filtered.slice(0, MAX_RENDER);

    if (toRender.length === 0) {
      this.listEl.createDiv({
        text: "No matched folders found.",
        attr: { style: "color: var(--text-muted); font-style: italic; text-align: center; padding: 12px;" }
      });
      return;
    }

    for (const path of toRender) {
      const itemEl = this.listEl.createDiv({
        attr: { style: "display: flex; align-items: center; justify-content: space-between; padding: 6px 8px; border-bottom: 1px solid var(--background-modifier-border-hover);" }
      });

      // Left: folder path representation
      itemEl.createSpan({ text: path, attr: { style: "font-size: var(--font-size-small); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 80%;" } });

      // Determine checkbox status: is checked if NOT excluded
      const isExcluded = isPathExcluded(path, exclusions);

      // Right: Checkbox
      const checkboxEl = itemEl.createEl("input", {
        type: "checkbox",
        attr: { style: "cursor: pointer;" }
      });
      checkboxEl.checked = !isExcluded;

      checkboxEl.addEventListener("change", asyncHandler(async () => {
        let currentExclusions = [...(this.p.excludedFolderPaths || [])];
        if (checkboxEl.checked) {
          // Remove from exclusions
          currentExclusions = currentExclusions.filter((p) => p !== path);
        } else {
          // Add to exclusions if not already there
          if (!currentExclusions.includes(path)) {
            currentExclusions.push(path);
          }
        }
        this.p.excludedFolderPaths = currentExclusions;
        this.store.markPerspectiveDirty(this.p.id);
        await this.store.saveSettingsCallback();
        this.onSave();
      }));
    }
  }

  onClose() {
    const { contentEl } = this;
    contentEl.empty();
  }
}

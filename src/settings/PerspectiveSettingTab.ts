import { asyncHandler } from "../async-handler";
import { App, PluginSettingTab, Setting, ButtonComponent, Notice } from "obsidian";
import { PerspectiveStore } from "../perspective/PerspectiveStore";
import { FolderPickerModal } from "./FolderPickerModal";
import { DynamicMatchManagerModal } from "./DynamicMatchManagerModal";
import { BatchDisplayPathsModal } from "./BatchDisplayPathsModal";
import { hasFileLevelRules } from "../perspective/DynamicFolderResolver";
import { PerspectiveDefinition } from "../perspective/perspective.types";
import { confirmDestructive } from "../confirm-destructive";
import VaultPerspectivesPlugin from "../main";

export class PerspectiveSettingTab extends PluginSettingTab {
  plugin: VaultPerspectivesPlugin;
  store: PerspectiveStore;

  constructor(app: App, plugin: VaultPerspectivesPlugin, store: PerspectiveStore) {
    super(app, plugin);
    this.plugin = plugin;
    this.store = store;
  }

  /**
   * Renders the settings pane.
   */
  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // 1. General configurations
    new Setting(containerEl)
      .setName("Notify when creating in a hidden location")
      .setDesc("Show a temporary notice when creating files/folders in hidden locations under the current perspective view.")
      .addToggle((toggle) => {
        toggle
          .setValue(this.store.settings.showHiddenCreationNotice)
          .onChange(async (val) => {
            this.store.settings.showHiddenCreationNotice = val;
            await this.plugin.saveSettings();
          });
      });

    // Refresh All Dynamic Perspectives setting button
    const hasDynamicPerspectives = this.store.settings.perspectives.some(
      (p) => p.sourceMode === "dynamic-folders" && !p.isGlobal
    );

    if (hasDynamicPerspectives) {
      new Setting(containerEl)
        .setName("Refresh all dynamic perspectives")
        .setDesc("Re-scan the folder index and regenerate cache for all dynamic perspectives.")
        .addButton((btn) => {
          btn
            .setButtonText("Refresh all")
            .onClick(async () => {
              btn.setDisabled(true);
              btn.setButtonText("Refreshing...");
              const res = await this.plugin.refreshService.refreshAllPerspectives();
              let succeeded = 0;
              let failed = 0;
              for (const r of Object.values(res.results)) {
                if (r.success) succeeded++;
                else failed++;
              }
              new Notice(`Refreshed dynamic perspectives: ${succeeded} succeeded, ${failed} failed.`);
              this.display();
            });
        });
    }

    // 2. Add New Perspective Section
    new Setting(containerEl).setName("Add new perspective").setHeading();
    let newName = "";
    new Setting(containerEl)
      .setName("New perspective name")
      .setDesc("Create a new custom perspective context.")
      .addText((text) => {
        text
          .setPlaceholder("e.g., Work, Personal")
          .onChange((val) => {
            newName = val;
          });
      })
      .addButton((btn) => {
        btn
          .setButtonText("Create")
          .setCta()
          .onClick(async () => {
            const trimmed = newName.trim();
            if (!trimmed) return;
            await this.store.addPerspective(trimmed);
            this.display(); // Refresh
            this.plugin.toolbar.updateChips();
          });
      });

    // 3. Manage Perspectives List
    new Setting(containerEl).setName("Manage perspectives").setHeading();

    const perspectives = this.store.settings.perspectives;
    for (let i = 0; i < perspectives.length; i++) {
      const p = perspectives[i];
      const pDiv = containerEl.createDiv({ cls: "vp-settings-perspective-box" });

      // Header setting row
      const headerSetting = new Setting(pDiv)
        .setName(p.name + (p.isGlobal ? " (built-in)" : ""))
        .setHeading();

      // Add Move Up and Move Down buttons for reordering perspectives
      headerSetting
        .addButton((btn) => {
          btn
            .setButtonText("▲")
            .setTooltip("Move up")
            .setDisabled(i === 0)
            .onClick(async () => {
              const moved = await this.store.movePerspective(p.id, "up");
              if (moved) {
                this.display();
                this.plugin.observer.scheduleSync();
              }
            });
        })
        .addButton((btn) => {
          btn
            .setButtonText("▼")
            .setTooltip("Move down")
            .setDisabled(i === perspectives.length - 1)
            .onClick(async () => {
              const moved = await this.store.movePerspective(p.id, "down");
              if (moved) {
                this.display();
                this.plugin.observer.scheduleSync();
              }
            });
        });

      if (!p.isGlobal) {
        headerSetting
          .addText((text) => {
            // Commit on blur / Enter instead of on every keystroke: the previous
            // onChange wiring wrote data.json and re-rendered all chips once per
            // character. Same "collect, then commit" shape as "Add keyword" below.
            let committedName = p.name;
            const commitRename = async () => {
              const trimmed = text.inputEl.value.trim();
              if (!trimmed || trimmed === committedName) {
                text.setValue(committedName);
                return;
              }
              committedName = trimmed;
              await this.store.renamePerspective(p.id, trimmed);
              headerSetting.setName(trimmed);
              this.plugin.toolbar.updateChips();
            };

            text.setValue(p.name).setPlaceholder("Rename view...");
            text.inputEl.addEventListener("blur", () => {
              void commitRename();
            });
            text.inputEl.addEventListener("keydown", (e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void commitRename();
              }
            });
          })
          .addButton((btn) => {
            btn
              .setButtonText("Delete")
              .setWarning()
              .onClick(async () => {
                const paths = p.selectedFolderPaths || [];
                const confirmed = await confirmDestructive(this.app, {
                  title: `Delete perspective "${p.name}"?`,
                  detail:
                    paths.length > 0
                      ? `This removes the perspective together with its ${paths.length} configured display path(s). The folders and files themselves are not deleted.`
                      : "This removes the perspective. The folders and files themselves are not deleted.",
                  confirmText: "Delete perspective",
                  items: paths,
                });
                if (!confirmed) return;

                await this.store.deletePerspective(p.id);
                this.display();
                this.plugin.toolbar.updateChips();
                this.plugin.observer.scheduleSync();
              });
          });
      }

      if (p.isGlobal) {
        const descDiv = pDiv.createDiv({ cls: "vp-settings-muted-desc" });
        descDiv.setText("Shows the entire vault without any filtering rules.");
        continue;
      }

      // View source mode switch
      const sourceModeSetting = new Setting(pDiv)
        .setName("View source")
        .setDesc("Choose whether to configure folders manually or match folder names, file names and note properties dynamically.");

      const sourceModeContainer = sourceModeSetting.controlEl;
      const manualBtn = sourceModeContainer.createEl("button", {
        text: "Manual folders",
        cls: p.sourceMode === "manual-folders" ? "mod-cta vp-settings-mode-btn" : "vp-settings-mode-btn",
        attr: { style: "margin-right: 6px;" }
      });
      manualBtn.addEventListener("click", asyncHandler(async () => {
        if (p.sourceMode !== "manual-folders") {
          p.sourceMode = "manual-folders";
          await this.plugin.saveSettings();
          this.store.recalculateActivePerspectiveRoots();
          this.display();
          this.plugin.observer.scheduleSync();
        }
      }));

      const dynamicBtn = sourceModeContainer.createEl("button", {
        text: "Dynamic folders",
        cls: p.sourceMode === "dynamic-folders" ? "mod-cta vp-settings-mode-btn" : "vp-settings-mode-btn"
      });
      dynamicBtn.addEventListener("click", asyncHandler(async () => {
        if (p.sourceMode !== "dynamic-folders") {
          p.sourceMode = "dynamic-folders";
          await this.plugin.saveSettings();
          this.store.recalculateActivePerspectiveRoots();
          this.display();
          this.plugin.observer.scheduleSync();
        }
      }));

      if (p.sourceMode === "manual-folders") {
        // Filtered directories listing
        const folderSection = pDiv.createDiv();
        folderSection.createDiv({
          cls: "vp-settings-subheading vp-settings-subheading-h5",
          text: "Files and folders to display in this perspective view:",
          attr: { role: "heading", "aria-level": "5", style: "margin-bottom: 8px; margin-top: 12px;" }
        });

        const pathListDiv = folderSection.createDiv({ cls: "vp-settings-path-list" });
        this.renderFolderPaths(p.id, p.selectedFolderPaths, pathListDiv);

        // Add folder actions
        new Setting(pDiv)
          .setName("Add display paths")
          .setDesc("Choose one folder or paste multiple vault-relative file or folder paths.")
          .addButton((btn) => {
            btn
              .setButtonText("Add folder...")
              .onClick(() => {
                new FolderPickerModal(this.app, asyncHandler(async (folder) => {
                  const updatedPaths = [...p.selectedFolderPaths];
                  if (!updatedPaths.includes(folder.path)) {
                    updatedPaths.push(folder.path);
                    await this.store.updateFolderPaths(p.id, updatedPaths);
                    this.renderFolderPaths(p.id, updatedPaths, pathListDiv);
                    this.plugin.observer.scheduleSync();
                  }
                })).open();
              });
          })
          .addButton((btn) => {
            btn
              .setButtonText("Add paths...")
              .setTooltip("Add multiple vault-relative file or folder paths")
              .onClick(() => {
                new BatchDisplayPathsModal(this.app, async (paths) => {
                  const result = await this.store.addExistingPaths(p.id, paths);
                  if (result.addedPaths.length > 0) {
                    this.renderFolderPaths(p.id, p.selectedFolderPaths, pathListDiv);
                    this.plugin.observer.scheduleSync();
                  }

                  const summary = [
                    `Added ${result.addedPaths.length}`,
                    `duplicates ${result.duplicatePaths.length}`,
                    `missing ${result.invalidPaths.length}`
                  ];
                  const invalidPreview = result.invalidPaths.length > 0
                    ? `: ${result.invalidPaths.slice(0, 3).join(", ")}${result.invalidPaths.length > 3 ? ", ..." : ""}`
                    : "";
                  new Notice(`${summary.join(" · ")}${invalidPreview}`);
                }).open();
              });
          });
      } else {
        const dynamicSection = pDiv.createDiv();
        dynamicSection.createDiv({
          cls: "vp-settings-subheading vp-settings-subheading-h5",
          text: "Folder name keywords",
          attr: { role: "heading", "aria-level": "5", style: "margin-bottom: 4px; margin-top: 12px;" }
        });

        dynamicSection.createDiv({
          text: "New folders matching these keywords will be included automatically. Unchecked folders are stored as explicit exclusions.",
          attr: { style: "color: var(--text-muted); font-size: var(--font-size-small); margin-bottom: 12px;" }
        });

        // Keywords list container
        const keywordInputSetting = new Setting(dynamicSection)
          .setName("Add keyword");

        let kwVal = "";
        keywordInputSetting.addText((txt) => {
          txt
            .setPlaceholder("e.g., Projects, Archive")
            .onChange((v) => { kwVal = v; });
        });

        keywordInputSetting.addButton((btn) => {
          btn
            .setButtonText("Add")
            .onClick(async () => {
              const trimmed = kwVal.trim();
              if (!trimmed) return;
              const currentKws = p.folderKeywords || [];
              if (!currentKws.includes(trimmed)) {
                currentKws.push(trimmed);
                p.folderKeywords = currentKws;
                this.store.markPerspectiveDirty(p.id);
                await this.plugin.saveSettings();
                this.display();
              }
            });
        });

        // Render keywords tags list
        const kwsListDiv = dynamicSection.createDiv({
          cls: "vp-settings-kws-list",
          attr: { style: "display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0;" }
        });

        const currentKws = p.folderKeywords || [];
        if (currentKws.length === 0) {
          kwsListDiv.createSpan({
            text: "No keywords configured. This dynamic view currently matches no folders.",
            attr: { style: "color: var(--text-muted); font-size: 11px; font-style: italic;" }
          });
        } else {
          for (const kw of currentKws) {
            const kwTag = kwsListDiv.createDiv({
              cls: "vp-settings-kw-tag",
              attr: { style: "display: flex; align-items: center; background-color: var(--background-secondary-alt); border: 1px solid var(--border-color); padding: 2px 8px; border-radius: 12px; font-size: 11px;" }
            });
            kwTag.createSpan({ text: kw, attr: { style: "margin-right: 6px;" } });

            const delIcon = kwTag.createSpan({
              text: "×",
              attr: { style: "cursor: pointer; font-weight: bold; color: var(--text-muted);" }
            });
            delIcon.addEventListener("click", asyncHandler(async () => {
              p.folderKeywords = (p.folderKeywords || []).filter(k => k !== kw);
              this.store.markPerspectiveDirty(p.id);
              await this.plugin.saveSettings();
              this.display();
            }));
          }
        }

        this.renderFileLevelRules(p, dynamicSection);

        // Render rule display
        new Setting(dynamicSection)
          .setName("Match rule")
          .setDesc("Any folder keyword, file name keyword or property rule (OR). File-level rules refresh automatically when notes change.");

        // Dynamic Refresh & Resolution Status Panel
        const refreshState = this.store.getRefreshState(p.id, this.plugin.refreshService);
        const refreshSection = dynamicSection.createDiv({
          attr: { style: "margin: 16px 0; padding: 12px; border: 1px solid var(--border-color); border-radius: var(--button-radius); background-color: var(--background-secondary-alt);" }
        });

        refreshSection.createDiv({
          cls: "vp-settings-subheading vp-settings-subheading-h6",
          text: "Dynamic resolution status",
          attr: { role: "heading", "aria-level": "6", style: "margin: 0 0 8px 0; font-size: var(--font-size-normal);" }
        });

        const infoDiv = refreshSection.createDiv({
          attr: { style: "font-size: var(--font-size-small); color: var(--text-muted); margin-bottom: 12px; line-height: 1.4;" }
        });

        if (refreshState.status === "not-resolved") {
          infoDiv.createDiv({ text: "Status: Not resolved yet" });
        } else {
          const dateStr = refreshState.lastResolvedAt
            ? new Date(refreshState.lastResolvedAt).toLocaleString()
            : "Unknown";
          infoDiv.createDiv({ text: `Last resolved: ${dateStr}` });

          let statusText = "";
          let styleColor = "var(--text-muted)";
          if (refreshState.status === "fresh") {
            statusText = "Fresh (Up to date)";
            styleColor = "var(--text-success)";
          } else if (refreshState.status === "dirty") {
            const count = refreshState.pendingFolderChangeCount;
            statusText = `Dirty (${count} folder changes detected)`;
            styleColor = "var(--text-warning)";
            if (refreshState.resolvedConfigVersion !== undefined && refreshState.configVersion > refreshState.resolvedConfigVersion) {
              statusText = "Rules changed — refresh required";
            }
          } else if (refreshState.status === "resolving") {
            statusText = "Resolving...";
            styleColor = "var(--text-accent)";
          } else if (refreshState.status === "error") {
            statusText = "Error (Last refresh failed)";
            styleColor = "var(--text-error)";
          }
          const statusEl = infoDiv.createDiv({ text: "Status: " });
          statusEl.createSpan({ text: statusText, attr: { style: `color: ${styleColor}; font-weight: bold;` } });
        }

        const btnContainer = refreshSection.createDiv({
          attr: { style: "display: flex; gap: 8px;" }
        });

        const refreshBtn = btnContainer.createEl("button", {
          text: refreshState.status === "not-resolved" ? "Generate dynamic view" : "Refresh now"
        });

        if (refreshState.status === "resolving") {
          refreshBtn.disabled = true;
        }

        refreshBtn.addEventListener("click", asyncHandler(async () => {
          refreshBtn.disabled = true;
          refreshBtn.setText("Refreshing...");
          const res = await this.plugin.refreshService.refreshPerspective(p.id);
          if (res.success) {
            new Notice(`Refreshed dynamic perspective successfully! matched ${res.matchedFolderCount} folders${res.matchedFileCount ? ` and ${res.matchedFileCount} files` : ""}.`);
          } else {
            new Notice(`Refresh failed: ${res.error}`);
          }
          this.display();
        }));

        // Matched stats from Cache
        const cache = p.resolutionCache;
        const statsDiv = dynamicSection.createDiv({
          attr: { style: "margin: 12px 0; font-size: var(--font-size-small); color: var(--text-muted);" }
        });
        statsDiv.createDiv({ text: `Effective matched roots count: ${cache ? cache.effectiveRoots.length : 0}` });

        // Action buttons setting
        const actionsSetting = new Setting(dynamicSection)
          .setName("Manage dynamic folders")
          .setDesc("Manage individual matching folders and exclusions.");

        actionsSetting.addButton((btn) => {
          btn
            .setButtonText("Manage matched folders")
            .onClick(() => {
              new DynamicMatchManagerModal(this.app, this.store, p, () => {
                this.display();
              }).open();
            });
        });

        actionsSetting.addButton((btn) => {
          btn
            .setButtonText("Reset exclusions")
            .onClick(async () => {
              const excluded = p.excludedFolderPaths || [];
              if (excluded.length === 0) {
                new Notice("This perspective has no exclusions to reset.");
                return;
              }

              const confirmed = await confirmDestructive(this.app, {
                title: `Reset exclusions for "${p.name}"?`,
                detail: `${excluded.length} excluded folder(s) will be cleared. They become eligible for this dynamic view again the next time it is resolved.`,
                confirmText: "Reset exclusions",
                items: excluded,
              });
              if (!confirmed) return;

              p.excludedFolderPaths = [];
              this.store.markPerspectiveDirty(p.id);
              await this.plugin.saveSettings();
              this.display();
            });
        });
      }
    }
  }

  private renderFolderPaths(perspectiveId: string, paths: string[], container: HTMLElement) {
    container.empty();
    if (paths.length === 0) {
      container.createSpan({
        text: "No file or folder paths configured. In this view, everything (except the Root) will be hidden.",
        attr: { style: "color: var(--text-muted); font-size: 11px; font-style: italic;" }
      });
      return;
    }

    for (const path of paths) {
      const isInvalid = this.store.isPathInvalid(path);
      const itemDiv = container.createDiv({ cls: "vp-settings-path-item" });
      if (isInvalid) {
        itemDiv.addClass("vp-settings-path-invalid");
      }

      // Display path name
      itemDiv.createSpan({ cls: "vp-settings-path-text", text: path });

      const rightControlsDiv = itemDiv.createDiv({ attr: { style: "display: flex; align-items: center;" } });

      // Warning prompt if the configured file or folder is missing
      if (isInvalid) {
        rightControlsDiv.createSpan({ cls: "vp-settings-path-warning", text: "⚠ Path does not exist" });
      }

      // Path delete action button
      const delBtn = new ButtonComponent(rightControlsDiv)
        .setButtonText("Remove")
        .onClick(async () => {
          const newPaths = paths.filter((p) => p !== path);
          await this.store.updateFolderPaths(perspectiveId, newPaths);
          this.renderFolderPaths(perspectiveId, newPaths, container);
          this.plugin.observer.scheduleSync();
        });

      delBtn.buttonEl.addClass("vp-settings-path-remove-btn");
    }
  }

  /**
   * File name keywords and property rules select individual files. Their
   * matches change with ordinary note edits, so every edit here re-resolves
   * the perspective immediately instead of waiting for a manual refresh.
   */
  private renderFileLevelRules(p: PerspectiveDefinition, container: HTMLElement) {
    const applyChange = async () => {
      this.store.markPerspectiveDirty(p.id);
      await this.plugin.saveSettings();
      if (hasFileLevelRules(p)) {
        const res = await this.plugin.refreshService.refreshPerspective(p.id);
        if (!res.success) new Notice(`Refresh failed: ${res.error}`);
      }
      this.display();
    };

    const renderTags = (labels: string[], emptyText: string, onRemove: (index: number) => Promise<void>) => {
      const listDiv = container.createDiv({
        attr: { style: "display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0;" }
      });
      if (labels.length === 0) {
        listDiv.createSpan({
          text: emptyText,
          attr: { style: "color: var(--text-muted); font-size: 11px; font-style: italic;" }
        });
        return;
      }
      labels.forEach((label, index) => {
        const tag = listDiv.createDiv({
          cls: "vp-settings-kw-tag",
          attr: { style: "display: flex; align-items: center; background-color: var(--background-secondary-alt); border: 1px solid var(--border-color); padding: 2px 8px; border-radius: 12px; font-size: 11px;" }
        });
        tag.createSpan({ text: label, attr: { style: "margin-right: 6px;" } });
        const delIcon = tag.createSpan({
          text: "×",
          attr: { style: "cursor: pointer; font-weight: bold; color: var(--text-muted);" }
        });
        delIcon.addEventListener("click", () => void onRemove(index));
      });
    };

    // File name keywords
    container.createDiv({
      cls: "vp-settings-subheading vp-settings-subheading-h5",
      text: "File name keywords",
      attr: { role: "heading", "aria-level": "5", style: "margin-bottom: 4px; margin-top: 12px;" }
    });
    container.createDiv({
      text: "Files whose names contain any keyword are shown individually, together with their parent folders.",
      attr: { style: "color: var(--text-muted); font-size: var(--font-size-small); margin-bottom: 12px;" }
    });

    let fileKwVal = "";
    new Setting(container)
      .setName("Add file keyword")
      .addText((txt) => {
        txt.setPlaceholder("e.g., Index, Overview").onChange((v) => { fileKwVal = v; });
      })
      .addButton((btn) => {
        btn.setButtonText("Add").onClick(async () => {
          const trimmed = fileKwVal.trim();
          const current = p.fileKeywords || [];
          if (!trimmed || current.includes(trimmed)) return;
          p.fileKeywords = [...current, trimmed];
          await applyChange();
        });
      });

    const fileKws = p.fileKeywords || [];
    renderTags(fileKws, "No file name keywords.", async (index) => {
      p.fileKeywords = fileKws.filter((_, i) => i !== index);
      await applyChange();
    });

    // Property rules
    container.createDiv({
      cls: "vp-settings-subheading vp-settings-subheading-h5",
      text: "Property rules",
      attr: { role: "heading", "aria-level": "5", style: "margin-bottom: 4px; margin-top: 12px;" }
    });
    container.createDiv({
      text: "Notes whose frontmatter property equals the value (or, for list properties, contains it) are shown individually. Leave the value empty to match any non-empty value. Matching ignores case and surrounding spaces.",
      attr: { style: "color: var(--text-muted); font-size: var(--font-size-small); margin-bottom: 12px;" }
    });

    let propKey = "";
    let propValue = "";
    new Setting(container)
      .setName("Add property rule")
      .addText((txt) => {
        txt.setPlaceholder("Property, e.g., status").onChange((v) => { propKey = v; });
      })
      .addText((txt) => {
        txt.setPlaceholder("Value, e.g., active").onChange((v) => { propValue = v; });
      })
      .addButton((btn) => {
        btn.setButtonText("Add").onClick(async () => {
          const key = propKey.trim();
          const value = propValue.trim();
          if (!key) return;
          const current = p.propertyRules || [];
          if (current.some((rule) => rule.key === key && rule.value === value)) return;
          p.propertyRules = [...current, { key, value }];
          await applyChange();
        });
      });

    const rules = p.propertyRules || [];
    renderTags(
      rules.map((rule) => (rule.value ? `${rule.key} = ${rule.value}` : `${rule.key} (any value)`)),
      "No property rules.",
      async (index) => {
        p.propertyRules = rules.filter((_, i) => i !== index);
        await applyChange();
      }
    );
  }
}

import { asyncHandler, type AppWithSetting } from "../async-handler";
import { PerspectiveStore } from "../perspective/PerspectiveStore";
import { FileExplorerAdapter } from "./FileExplorerAdapter";
import { App, setIcon } from "obsidian";
import VaultPerspectivesPlugin from "../main";

export class ExplorerToolbar {
  private store: PerspectiveStore;
  private app: App;
  private plugin: VaultPerspectivesPlugin;
  private mountedElements: Map<HTMLElement, HTMLElement> = new Map();

  constructor(plugin: VaultPerspectivesPlugin, store: PerspectiveStore) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.store = store;
  }

  /**
   * Mounts the perspective toolbar to all rendered file explorers.
   */
  mountAll() {
    const containers = FileExplorerAdapter.findExplorerContainers();

    for (const [container, toolbarEl] of this.mountedElements.entries()) {
      if (!container.isConnected || !toolbarEl.isConnected) {
        this.plugin.searchPanel.unmount(container);
        this.mountedElements.delete(container);
      }
    }

    for (const container of containers) {
      if (!this.mountedElements.has(container)) {
        this.mount(container);
      }
    }
  }

  /**
   * Unmounts and cleans up all toolbar elements.
   */
  unmountAll() {
    for (const [container, toolbarEl] of this.mountedElements.entries()) {
      this.plugin.searchPanel.unmount(container);
      if (toolbarEl.parentNode) {
        toolbarEl.parentNode.removeChild(toolbarEl);
      }
    }
    this.mountedElements.clear();
  }

  /**
   * Updates chips on all mounted toolbars to reflect settings changes.
   */
  updateChips() {
    for (const toolbarEl of this.mountedElements.values()) {
      const container = toolbarEl.querySelector('.vp-chips-container');
      if (container?.instanceOf(HTMLElement)) {
        this.populateChips(container);
      }
    }
  }

  private mount(container: HTMLElement) {
    const header = container.querySelector('.nav-header');
    if (!header) return;

    // Avoid double mounting
    if (header.querySelector('.vp-toolbar')) return;

    const toolbarEl = createDiv();
    toolbarEl.addClass('vp-toolbar');

    // Create chips container element
    const chipsContainer = createDiv();
    chipsContainer.addClass('vp-chips-container');

    this.populateChips(chipsContainer);
    toolbarEl.appendChild(chipsContainer);

    // Create gear settings button
    const settingsBtn = createEl('button');
    settingsBtn.addClass('vp-btn');
    settingsBtn.setAttribute("aria-label", "Manage perspectives");
    
    setIcon(settingsBtn, "settings");

    settingsBtn.addEventListener('click', () => {
      // Trigger opening the settings window for this plugin
      const setting = (this.app as unknown as AppWithSetting).setting;
      if (setting) {
        setting.open();
        setting.openTabById(this.plugin.manifest.id);
      }
    });

    toolbarEl.appendChild(settingsBtn);

    // Insert toolbar element below action buttons container
    const buttonsContainer = header.querySelector('.nav-buttons-container');
    if (buttonsContainer && buttonsContainer.nextSibling) {
      header.insertBefore(toolbarEl, buttonsContainer.nextSibling);
    } else {
      header.appendChild(toolbarEl);
    }

    this.mountedElements.set(container, toolbarEl);
    this.plugin.searchPanel.mount(container, toolbarEl);
  }

  private populateChips(container: HTMLElement) {
    container.empty();
    const perspectives = this.store.settings.perspectives;
    const activeId = this.store.settings.activePerspectiveId;

    for (const p of perspectives) {
      const chip = createDiv();
      chip.addClass('vp-chip');
      chip.setText(p.name);
      chip.setAttribute('data-id', p.id);

      if (p.id === activeId) {
        chip.addClass('is-active');
      }

      chip.addEventListener('click', asyncHandler(async () => {
        await this.store.setActivePerspective(p.id);
      }));

      container.appendChild(chip);
    }
  }
}

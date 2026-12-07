import { FuzzySuggestModal, TFolder, App } from "obsidian";

export class FolderPickerModal extends FuzzySuggestModal<TFolder> {
  private onChoose: (folder: TFolder) => void;

  constructor(app: App, onChoose: (folder: TFolder) => void) {
    super(app);
    this.onChoose = onChoose;
    this.setPlaceholder("Search and select a folder...");
  }

  /**
   * Returns list of all folders in the vault.
   */
  getItems(): TFolder[] {
    return this.app.vault.getAllFolders();
  }

  /**
   * Renders the item in the suggest list.
   */
  getItemText(item: TFolder): string {
    return item.path === "/" ? "/" : item.path;
  }

  /**
   * Callback when a folder is selected.
   */
  onChooseItem(item: TFolder, evt: MouseEvent | KeyboardEvent): void {
    this.onChoose(item);
  }
}

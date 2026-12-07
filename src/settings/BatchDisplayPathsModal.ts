import { App, ButtonComponent, Modal, Notice } from "obsidian";
import { parseDisplayPathLines } from "../perspective/DisplayPathBatch";

export class BatchDisplayPathsModal extends Modal {
  private readonly onSubmit: (paths: string[]) => Promise<void>;

  constructor(app: App, onSubmit: (paths: string[]) => Promise<void>) {
    super(app);
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Add paths");

    contentEl.createEl("p", {
      text: "Enter one vault-relative file or folder path per line. Markdown files may omit .md; missing paths are skipped.",
      cls: "setting-item-description"
    });

    const inputEl = contentEl.createEl("textarea", {
      cls: "vp-settings-batch-paths-input",
      attr: {
        rows: "10",
        placeholder: "Projects\nAreas/Work/Meeting notes\nInbox.md",
        "aria-label": "Vault-relative file or folder paths, one per line"
      }
    });

    const actionsEl = contentEl.createDiv({ cls: "vp-settings-batch-paths-actions" });
    new ButtonComponent(actionsEl)
      .setButtonText("Cancel")
      .onClick(() => this.close());

    const addButton = new ButtonComponent(actionsEl)
      .setButtonText("Add valid paths")
      .setCta()
      .onClick(async () => {
        const paths = parseDisplayPathLines(inputEl.value);
        if (paths.length === 0) {
          new Notice("Enter at least one file or folder path.");
          inputEl.focus();
          return;
        }

        addButton.setDisabled(true).setButtonText("Adding...");
        try {
          await this.onSubmit(paths);
          this.close();
        } catch (error) {
          console.error("[Vault Perspectives] Failed to add display paths", error);
          new Notice("Could not add paths. Check the developer console for details.");
        } finally {
          addButton.setDisabled(false).setButtonText("Add valid paths");
        }
      });

    window.setTimeout(() => inputEl.focus(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

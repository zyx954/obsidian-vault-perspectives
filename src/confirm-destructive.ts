/**
 * Confirmation dialog for destructive actions.
 *
 * Focus starts on Cancel; Esc, clicking the backdrop or closing the dialog
 * all resolve to false.
 */
import { App, Modal } from "obsidian";

export interface ConfirmDestructiveOptions {
	title: string;
	detail?: string;
	confirmText?: string;
	cancelText?: string;
	/** Items that will be affected, so the user sees the scope before confirming. */
	items?: string[];
	maxItems?: number;
}

class ConfirmDestructiveModal extends Modal {
	constructor(
		app: App,
		private readonly options: ConfirmDestructiveOptions,
		private readonly finish: (value: boolean) => void
	) {
		super(app);
	}

	onOpen(): void {
		const {
			title,
			detail,
			confirmText = "Confirm",
			cancelText = "Cancel",
			items,
			maxItems = 12,
		} = this.options;

		this.titleEl.setText(title);
		this.contentEl.empty();

		if (detail) {
			this.contentEl.createEl("p", { text: detail });
		}

		if (items && items.length > 0) {
			const shown = items.slice(0, maxItems);
			const list = this.contentEl.createEl("ul");
			for (const item of shown) {
				list.createEl("li", { text: item });
			}
			if (items.length > shown.length) {
				this.contentEl.createEl("p", {
					text: `…and ${items.length - shown.length} more (${items.length} in total)`,
				});
			}
		}

		const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
		const cancelBtn = buttons.createEl("button", { text: cancelText });
		cancelBtn.addEventListener("click", () => {
			this.finish(false);
			this.close();
		});

		const confirmBtn = buttons.createEl("button", { text: confirmText });
		confirmBtn.classList.add("mod-warning");
		confirmBtn.addEventListener("click", () => {
			this.finish(true);
			this.close();
		});

		window.setTimeout(() => cancelBtn.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
		this.finish(false);
	}
}

export function confirmDestructive(
	app: App,
	options: ConfirmDestructiveOptions
): Promise<boolean> {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (value: boolean) => {
			if (settled) return;
			settled = true;
			resolve(value);
		};
		new ConfirmDestructiveModal(app, options, finish).open();
	});
}

import { SuggestModal, App } from "obsidian";
import { PerspectiveDefinition } from "../perspective/perspective.types";
import { PerspectiveStore } from "../perspective/PerspectiveStore";

export class PerspectiveSwitcherModal extends SuggestModal<PerspectiveDefinition> {
  private store: PerspectiveStore;

  constructor(app: App, store: PerspectiveStore) {
    super(app);
    this.store = store;
    this.setPlaceholder("Select a perspective view...");
  }

  /**
   * Returns list of perspectives matching the query.
   */
  getSuggestions(query: string): PerspectiveDefinition[] {
    const perspectives = this.store.settings.perspectives;
    return perspectives.filter((p) =>
      p.name.toLowerCase().includes(query.toLowerCase())
    );
  }

  /**
   * Renders the suggestion list items.
   */
  renderSuggestion(item: PerspectiveDefinition, el: HTMLElement): void {
    el.setText(item.name + (item.isGlobal ? " (built-in)" : ""));
  }

  /**
   * Callback when a perspective is chosen.
   */
  async onChooseSuggestion(
    item: PerspectiveDefinition,
    evt: MouseEvent | KeyboardEvent
  ): Promise<void> {
    await this.store.setActivePerspective(item.id);
  }
}

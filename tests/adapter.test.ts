import assert from "assert";
import { performance } from "perf_hooks";

class MockClassList {
  private classes = new Set<string>();

  add(className: string) {
    this.classes.add(className);
  }

  remove(className: string) {
    this.classes.delete(className);
  }

  contains(className: string): boolean {
    return this.classes.has(className);
  }
}

class MockHTMLElement {
  closestResult: MockHTMLElement | null = null;
  isConnected = true;
  classList = new MockClassList();

  closest(): MockHTMLElement | null {
    return this.closestResult;
  }

  instanceOf(type: new () => unknown): boolean {
    return this instanceof type;
  }
}

(global as any).HTMLElement = MockHTMLElement;

const { FileExplorerAdapter } = require("../src/explorer/FileExplorerAdapter");

console.log("Running file explorer adapter tests...");

const uniqueNodeCount = 20_000;
const treeNodes = Array.from({ length: uniqueNodeCount }, () => new MockHTMLElement());
const pathElements: MockHTMLElement[] = [];

for (const node of treeNodes) {
  const first = new MockHTMLElement();
  const second = new MockHTMLElement();
  first.closestResult = node;
  second.closestResult = node;
  pathElements.push(first, second);
}

const container = {
  querySelectorAll: () => pathElements
} as any;

const startedAt = performance.now();
const result = FileExplorerAdapter.findRenderedNodes(container);
const elapsedMs = performance.now() - startedAt;

assert.strictEqual(result.length, uniqueNodeCount, "Tree nodes should be de-duplicated");
assert.ok(
  elapsedMs < 500,
  `40K data-path elements should be de-duplicated in linear time (actual: ${elapsedMs.toFixed(2)} ms)`
);

console.log(`- 40K data-path elements de-duplicated in ${elapsedMs.toFixed(2)} ms`);

const nativeItemA = new MockHTMLElement();
const nativeItemB = new MockHTMLElement();
let invalidateCalls = 0;
let computeCalls = 0;
let computeForce: boolean | undefined;
const scrollEl = { scrollTop: 480 };
const nativeView = {
  fileItems: {
    "Root/A.md": { el: nativeItemA },
    "Root/B.md": { el: nativeItemB }
  },
  tree: {
    infinityScroll: {
      scrollEl,
      invalidateAll: () => {
        invalidateCalls++;
      },
      compute: (force?: boolean) => {
        computeCalls++;
        computeForce = force;
      }
    }
  }
} as any;

const workspace = {
  getLeavesOfType: () => [{ view: nativeView }, { view: {} }]
};
const nativeViews = FileExplorerAdapter.findNativeExplorerViews(workspace);
assert.deepStrictEqual(
  nativeViews,
  [nativeView],
  "Only views with a complete fileItems and virtual-scroll model qualify"
);
assert.deepStrictEqual(
  FileExplorerAdapter.getNativeFileItems(nativeView).map((entry: any) => entry.path),
  ["Root/A.md", "Root/B.md"],
  "Filtering must cover detached native items, not only rendered DOM rows"
);

assert.strictEqual(FileExplorerAdapter.setNodeHidden(nativeItemA as any, true), true);
assert.strictEqual(FileExplorerAdapter.setNodeHidden(nativeItemA as any, true), false);
assert.strictEqual(FileExplorerAdapter.setNodeKeywordHidden(nativeItemB as any, true), true);
assert.strictEqual(FileExplorerAdapter.clearNativeHiddenStates(nativeView), true);
assert.strictEqual(nativeItemA.classList.contains("vp-hidden"), false);
assert.strictEqual(nativeItemB.classList.contains("vp-hidden-by-filter"), false);

assert.strictEqual(FileExplorerAdapter.reflowNativeExplorerView(nativeView, true), true);
assert.strictEqual(scrollEl.scrollTop, 0, "Scope changes should discard stale virtual scroll position");
assert.strictEqual(invalidateCalls, 1);
assert.strictEqual(computeCalls, 1);
assert.strictEqual(computeForce, true, "All virtualized rows should be measured eagerly");

// Stale-measurement detection: Obsidian's cached `info.hidden` must agree
// with the visibility we applied, otherwise a reflow is required.
const staleEl = new MockHTMLElement();
const hiddenRowMeasuredVisible = { el: staleEl, info: { hidden: false } } as any;
assert.strictEqual(
  FileExplorerAdapter.hasStaleMeasurement(hiddenRowMeasuredVisible, true),
  true,
  "A row we hide but Obsidian measured as visible occupies phantom height"
);
assert.strictEqual(
  FileExplorerAdapter.hasStaleMeasurement({ el: staleEl, info: { hidden: true } } as any, true),
  false,
  "Agreeing measurements need no reflow"
);
assert.strictEqual(
  FileExplorerAdapter.hasStaleMeasurement({ el: staleEl, info: { hidden: true } } as any, false),
  true,
  "A row we show but Obsidian measured as hidden is skipped entirely"
);
assert.strictEqual(
  FileExplorerAdapter.hasStaleMeasurement({ el: staleEl } as any, true),
  false,
  "Rows Obsidian never measured carry no stale geometry"
);
// A hidden row is detached from the DOM by the virtual scroll, so DOM
// connectivity must not gate staleness — that would skip every row that
// matters.
const detachedEl = new MockHTMLElement();
detachedEl.isConnected = false;
assert.strictEqual(
  FileExplorerAdapter.hasStaleMeasurement({ el: detachedEl, info: { hidden: false } } as any, true),
  true,
  "Detached hidden rows still carry the stale height that must be reflowed"
);
// CSS hiding does not flip Obsidian's cached info.hidden. A second sync must
// not treat that permanent mismatch as a reason to reflow again.
assert.strictEqual(FileExplorerAdapter.shouldReflow(false, false, false, true, false), true, "First stale reading still reflows once");
assert.strictEqual(FileExplorerAdapter.shouldReflow(false, false, false, true, true), false, "A stale reading that survived reflow must not reflow again");
assert.strictEqual(FileExplorerAdapter.shouldReflow(true, false, false, true, true), true, "A real visibility change still reflows");
assert.deepStrictEqual(
  FileExplorerAdapter.getRenderedFileItems(nativeView).map((entry: any) => entry.path),
  [],
  "Without a live explorer DOM, the rendered-only pass touches nothing"
);

console.log("✓ All file explorer adapter tests passed successfully!");

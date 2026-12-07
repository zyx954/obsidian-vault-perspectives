import assert from "assert";
import { isPathVisible, isOnActiveFileChain, isRevealExempt } from "../src/perspective/PerspectiveMatcher";

console.log("Running visibility matcher tests...");

try {
  // Test case 1: Global perspective bypasses all filters
  assert.strictEqual(isPathVisible("Secret/Folder", ["Work"], true), true, "Global view should allow everything");
  assert.strictEqual(isPathVisible("Work", [], true), true, "Global view should allow everything even with empty selections");
  assert.strictEqual(isPathVisible(null, [], true), true, "Global view should allow null paths");

  // Test case 2: Selected paths and descendants
  const selectedPaths = ["Work", "Areas/Clients"];
  
  // Ancestors should be visible so folder hierarchy is rendered
  assert.strictEqual(isPathVisible("Areas", selectedPaths, false), true, "Areas (ancestor) should be visible");
  
  // Exact matches should be visible
  assert.strictEqual(isPathVisible("Work", selectedPaths, false), true, "Work (exact) should be visible");
  assert.strictEqual(isPathVisible("Areas/Clients", selectedPaths, false), true, "Areas/Clients (exact) should be visible");

  // Descendants should be visible
  assert.strictEqual(isPathVisible("Work/Project A", selectedPaths, false), true, "Work/Project A (descendant) should be visible");
  assert.strictEqual(isPathVisible("Areas/Clients/Finances", selectedPaths, false), true, "Areas/Clients/Finances (descendant) should be visible");

  // Unrelated paths should be hidden
  assert.strictEqual(isPathVisible("Life", selectedPaths, false), false, "Life (unrelated root) should be hidden");
  assert.strictEqual(isPathVisible("Areas/Personal", selectedPaths, false), false, "Areas/Personal (unrelated sibling) should be hidden");
  assert.strictEqual(isPathVisible("WorkProjects", selectedPaths, false), false, "WorkProjects (prefix only but unrelated name) should be hidden");

  // Empty or root paths should be visible
  assert.strictEqual(isPathVisible("", selectedPaths, false), true, "Empty string (root) should be visible");
  assert.strictEqual(isPathVisible(null, selectedPaths, false), true, "Null path (root) should be visible");

  // Case insensitivity
  assert.strictEqual(isPathVisible("work/project a", selectedPaths, false), true, "Case-insensitive descendant match should succeed");
  assert.strictEqual(isPathVisible("areas", selectedPaths, false), true, "Case-insensitive ancestor match should succeed");

  // A selected single file keeps only that file and its ancestor folders visible.
  const selectedFile = ["Projects/Flow analysis/requirements.md"];
  assert.strictEqual(isPathVisible("Projects", selectedFile, false), true, "Selected file ancestor should be visible");
  assert.strictEqual(isPathVisible("Projects/Flow analysis", selectedFile, false), true, "Selected file parent should be visible");
  assert.strictEqual(isPathVisible("Projects/Flow analysis/requirements.md", selectedFile, false), true, "Selected file should be visible");
  assert.strictEqual(isPathVisible("Projects/Flow analysis/other.md", selectedFile, false), false, "Sibling file should stay hidden");

  // Active file chain: the file itself and all ancestor folders are exempt from filtering.
  const activeFile = "A/BC/note.md";
  assert.strictEqual(isOnActiveFileChain("A/BC/note.md", activeFile), true, "Active file itself should be on the chain");
  assert.strictEqual(isOnActiveFileChain("A/BC", activeFile), true, "Direct parent should be on the chain");
  assert.strictEqual(isOnActiveFileChain("A", activeFile), true, "Higher ancestor should be on the chain");
  assert.strictEqual(isOnActiveFileChain("a/bc", activeFile), true, "Chain match should be case-insensitive");
  assert.strictEqual(isOnActiveFileChain("A/B", activeFile), false, "A/B must not match A/BC (prefix trap)");
  assert.strictEqual(isOnActiveFileChain("Other/x.md", activeFile), false, "Unrelated path should not be on the chain");
  assert.strictEqual(isOnActiveFileChain("A/BC/note.md/child", activeFile), false, "Descendant of active file is not on the chain");
  assert.strictEqual(isOnActiveFileChain("A", null), false, "Null active file should yield false");
  assert.strictEqual(isOnActiveFileChain("A", undefined), false, "Undefined active file should yield false");

  // Reveal exemption: the revealed folder, its descendants, and its ancestors.
  const revealedFolder = "A/B";
  assert.strictEqual(isRevealExempt("A/B", revealedFolder), true, "Revealed folder itself should be exempt");
  assert.strictEqual(isRevealExempt("A/B/child", revealedFolder), true, "Descendant of revealed folder should be exempt");
  assert.strictEqual(isRevealExempt("A/B/child/note.md", revealedFolder), true, "Nested descendant should be exempt");
  assert.strictEqual(isRevealExempt("A", revealedFolder), true, "Ancestor of revealed folder should be exempt");
  assert.strictEqual(isRevealExempt("Other/x", revealedFolder), false, "Unrelated path should not be exempt");
  assert.strictEqual(isRevealExempt("A/B", null), false, "Null revealed path should yield false");
  assert.strictEqual(isRevealExempt("A/B", undefined), false, "Undefined revealed path should yield false");
  assert.strictEqual(isRevealExempt("A/BC", "A/B"), false, "A/BC must not be exempted by revealed A/B (prefix trap)");

  console.log("✓ All visibility matcher tests passed successfully!");
} catch (error) {
  console.error("✗ Test failed:");
  console.error(error);
  process.exit(1);
}

import assert from "node:assert/strict";
import { findFeatures } from "../../src/entrypoints/options/Options";
import { MODULE_IDS } from "../../src/core/settings-schema";

assert.deepEqual(findFeatures(" \t "), [...MODULE_IDS], "an empty search keeps every feature");
assert.ok(findFeatures("  ORIGINAL   POST  ").includes("original-post"), "search ignores case and repeated whitespace");
assert.ok(findFeatures("indents replies").includes("thread-view"), "descriptions are searchable");
assert.ok(findFeatures("Topic timeline").includes("original-post"), "where a feature appears is searchable");
assert.ok(findFeatures("local draft backup").includes("composer"), "individual composer choices are searchable");
assert.ok(findFeatures("automatic Luau").includes("composer"), "a nested option can be found by its title");
assert.ok(findFeatures("Performance").includes("warm-cache"), "group names are searchable");
assert.deepEqual(findFeatures("unfindable-feature-name"), [], "a search with no matches produces an empty state");
assert.ok(!findFeatures("original nonexistent").includes("original-post"), "every search word must match");

console.log("ALL PASS (9 feature-search checks)");

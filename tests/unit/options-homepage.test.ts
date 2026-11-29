import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { DEFAULT_SETTINGS, HOMEPAGES } from "../../src/core/settings-schema";
import { HOMEPAGE_INFO } from "../../src/core/homepage";

/** The Options page's Homepage section, with each change read back from storage. */

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);

const { window, document } = parseHTML("<!doctype html><html><body><div id=root></div></body></html>");
Object.assign(globalThis, { window, document, Event: window.Event });

let stored: Record<string, unknown> = {
  ...DEFAULT_SETTINGS,
  homepage: "hub",
  homeCategoryOrder: [36, 55],
  homeHiddenCategories: [12, 13],
};
const listeners: ((changes: Record<string, chrome.storage.StorageChange>, area: string) => void)[] = [];
(globalThis as Record<string, unknown>).chrome = {
  storage: {
    sync: {
      async get() {
        return { settings: structuredClone(stored) };
      },
      async set(value: { settings: Record<string, unknown> }) {
        stored = structuredClone(value.settings);
      },
    },
    local: { async get() { return {}; } },
    onChanged: {
      addListener: (fn: (typeof listeners)[number]) => listeners.push(fn),
      removeListener: () => {},
    },
  },
  runtime: { getManifest: () => ({ version: "test" }) },
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 120));
const { Options } = await import("../../src/entrypoints/options/Options");
const root = document.getElementById("root")!;
render(h(Options, null), root);
await settle();

const section = () => root.querySelector('section[aria-labelledby="homepage-heading"]');
const radios = () => [...root.querySelectorAll<HTMLInputElement>('input[type="radio"][name="homepage"]')];
/* linkedom inputs have no `checked` accessor, so preact renders it as the attribute.
 * The property is set only during the event, so it can't stand in for a re-render. */
const isOn = (input: HTMLInputElement) => input.hasAttribute("checked");
const change = (input: HTMLInputElement, checked: boolean) => {
  Object.defineProperty(input, "checked", { value: checked, configurable: true });
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
  delete (input as { checked?: boolean }).checked;
};
const buttonNamed = (text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);

console.log("── the section ───────────────────────────────────────────────────");
check(section() !== null, "a Homepage section, named by its heading");
eq(section()?.querySelector("h2")?.textContent, "Homepage", "headed Homepage");
eq(radios().length, HOMEPAGES.length, "one radio per layout");
eq(root.querySelector("fieldset.opt__fieldset > legend")?.textContent, "Layout", "grouped under a Layout legend");
for (const layout of HOMEPAGES) {
  const radio = radios().find((r) => r.value === layout);
  const name = document.getElementById(radio?.getAttribute("aria-labelledby") ?? "")?.textContent;
  const description = document.getElementById(radio?.getAttribute("aria-describedby") ?? "")?.textContent;
  eq(name, HOMEPAGE_INFO[layout].label, `${layout}: named by its label`);
  eq(description, HOMEPAGE_INFO[layout].note, `${layout}: described by its sentence`);
}
eq(radios().filter(isOn).map((r) => r.value).join(" "), "hub", "the stored layout is the one checked, and only it");

console.log("── the active layout's options ───────────────────────────────────");
const legends = () => [...(section()?.querySelectorAll(".mod__options > legend") ?? [])].map((l) => l.textContent);
eq(legends().join(" | "), "Hub sections", "only the active layout's options are shown");
const hubBoxes = () => [...(section()?.querySelectorAll<HTMLInputElement>('.mod__options input[type="checkbox"]') ?? [])];
eq(hubBoxes().length, 4, "one switch per Hub section");
change(hubBoxes()[2]!, false);
await settle();
eq((stored.homeHubSections as { id: string; visible: boolean }[]).find((s) => s.id === "trending")?.visible, false,
  "switching a section off saves it");
eq(hubBoxes().map(isOn).join(" "), "true true false true", "and the switch shows it");

change(radios().find((r) => r.value === "feed")!, true);
await settle();
eq(stored.homepage, "feed", "picking a layout saves it");
eq(radios().filter(isOn).map((r) => r.value).join(" "), "feed", "and moves the check to it");
eq(legends().join(" | "), "Feed options", "and shows that layout's options instead");
const excerpt = section()?.querySelector<HTMLInputElement>('.mod__options input[type="checkbox"]');
eq(excerpt && isOn(excerpt), true, "Feed excerpts start on");
change(excerpt!, false);
await settle();
eq(stored.homeFeedExcerpts, false, "switching excerpts off saves it");

change(radios().find((r) => r.value === "compact")!, true);
await settle();
eq(legends().join(" | "), "Compact options", "Compact shows its own switch");
change(section()!.querySelector<HTMLInputElement>('.mod__options input[type="checkbox"]')!, false);
await settle();
eq(stored.homeCompactSubcategories, false, "switching subcategories off saves it");

change(radios().find((r) => r.value === "classic")!, true);
await settle();
eq(legends().length, 0, "Classic has no options of its own");

console.log("── the category arrangement ──────────────────────────────────────");
check((section()?.textContent ?? "").includes("Customize on the homepage"), "says where the order is edited");
const reset = buttonNamed("Reset category order");
check(reset !== undefined && !reset.disabled, "Reset category order is offered while an order is saved");
reset!.dispatchEvent(new window.Event("click", { bubbles: true }));
await settle();
eq(JSON.stringify(stored.homeCategoryOrder), "[]", "and clears it");
eq(buttonNamed("Reset category order")?.disabled, true, "then has nothing left to reset");
check((section()?.textContent ?? "").includes("The forum's own order is in use."), "and the note says so");
eq(JSON.stringify(stored.homeHiddenCategories), "[12,13]", "resetting the order leaves hidden categories alone");
const showHidden = buttonNamed("Show 2 hidden categories");
check(showHidden !== undefined, "hidden categories get their own way back, with a count");
showHidden!.dispatchEvent(new window.Event("click", { bubbles: true }));
await settle();
eq(JSON.stringify(stored.homeHiddenCategories), "[]", "which shows them all again");
eq(buttonNamed("Show 2 hidden categories"), undefined, "and then goes away");

render(null, root);
console.log("");
if (fail > 0) {
  console.log(`FAILED: ${fail} of ${pass + fail} checks`);
  process.exit(1);
}
console.log(`ALL PASS (${pass}/${pass} checks)`);

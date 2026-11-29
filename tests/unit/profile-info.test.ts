import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import {
  heroChips,
  heroOnScreen,
  messageReason,
  messageUnavailable,
  renderChips,
  renderMessageState,
  stripFacts,
} from "../../src/discourse/modules/profile-info";

/** The profile's action column as Discourse renders it: section.controls > ul. */
function profile(rows: string | null) {
  const list = rows === null ? "" : `<ul>${rows}</ul>`;
  const { document, window } = parseHTML(
    `<!doctype html><html><body><div class="user-main"><section class="about"><div class="details">` +
      `<div class="primary"><section class="controls">${list}</section></div></div></section></div></body></html>`,
  );
  Object.assign(globalThis, { document, window });
  const item = () => document.querySelector<HTMLElement>(".dfp-pm-unavailable");
  return { document, window, item };
}

const OTHERS = `<li class="notify"><button class="btn">Normal</button></li><li class="follow"><button class="btn">Follow</button></li>`;
const NATIVE = `<li><button class="btn btn-icon-text btn-primary compose-pm">Message</button></li>`;
const viewer = { id: 1, can_send_private_messages: true };
const closed = { id: 7, can_send_private_message_to_user: false };

let checks = 0;
const check = (ok: boolean, name: string) => {
  assert.ok(ok, name);
  checks++;
  console.log(`  ok   ${name}`);
};

console.log("── messageUnavailable ────────────────────────────────────────────");
check(messageUnavailable(closed, viewer), "the server said no: the profile says so");
check(!messageUnavailable({ id: 7, can_send_private_message_to_user: true }, viewer), "the server said yes: Discourse's own button is there");
check(!messageUnavailable({ id: 7 }, viewer), "details not loaded: no refusal is shown for an answer nobody gave");
check(!messageUnavailable({ id: 1, can_send_private_message_to_user: false }, viewer), "a member's own profile gets nothing");
check(!messageUnavailable(closed, null), "signed out: nothing, as Discourse shows nothing");
check(!messageUnavailable(closed, {}), "a viewer without an id is not signed in");

console.log("── messageReason ─────────────────────────────────────────────────");
check(messageReason(viewer) === "You can’t message this member.", "every cause the page cannot see shares one sentence that blames nobody");
check(messageReason({ id: 1, can_send_private_messages: false }) === "Your account can’t send messages yet.", "an account that cannot message anyone is told that instead");

console.log("── heroOnScreen ──────────────────────────────────────────────────");
/** A RouteInfo chain, leaf first, as Ember's router exposes it. */
const route = (...names: string[]) =>
  names.reduceRight<{ name: string; parent: unknown } | null>((parent, name) => ({ name, parent }), null);
check(heroOnScreen(route("user.summary", "user", "application")), "a profile page sits under the user route");
check(heroOnScreen(route("userActivity.bookmarks", "userActivity", "user", "application")), "so does a nested activity page");
check(heroOnScreen(route("preferences.account", "preferences", "user", "application")), "preferences keep the hero though their name drops the prefix (measured chain)");
check(!heroOnScreen(route("users", "application")), "the member directory is not a profile, whatever its name starts with");
check(!heroOnScreen(route("discovery.latest", "discovery", "application")), "nor is a topic list");
check(!heroOnScreen(null) && !heroOnScreen(undefined), "no route yet: no hero");
const loop: { name: string; parent?: unknown } = { name: "odd" };
loop.parent = loop;
check(!heroOnScreen(loop), "a chain that never ends is given up on, not followed forever");

console.log("── renderMessageState ────────────────────────────────────────────");
const f = profile(OTHERS);
renderMessageState(closed, viewer);
const item = f.item()!;
const list = f.document.querySelector(".controls ul")!;
check(list.firstElementChild === item, "the button takes the first row, where Discourse puts Message");
check(list.children.length === 3, "the native rows are kept");
const button = item.querySelector("button")!;
check(button.className === "btn btn-icon-text btn-primary", "it wears the native button's classes");
check(!button.classList.contains("compose-pm"), "but not compose-pm, which marks a working button");
check(button.getAttribute("aria-disabled") === "true" && !button.hasAttribute("disabled"), "unavailable to assistive tech, still reachable by keyboard");
check(button.querySelector("use")?.getAttribute("href") === "#envelope", "the icon is the sprite's envelope");
check(button.querySelector(".d-button-label")?.textContent === "Message", "the label matches the native button");
const reason = f.document.getElementById(button.getAttribute("aria-describedby")!)!;
check(reason.textContent === "You can’t message this member." && button.title === reason.textContent, "title and description carry the reason");
check(reason.hidden === true, "the caption starts closed");
button.dispatchEvent(new f.window.Event("click", { bubbles: true }));
check(reason.hidden === false, "a press opens the caption, for input with no hover");
button.dispatchEvent(new f.window.Event("click", { bubbles: true }));
check(reason.hidden === true, "and a second press closes it");

let mutations: MutationRecord[] = [];
const meter = new f.window.MutationObserver((records) => mutations.push(...records));
meter.observe(f.document.documentElement, { subtree: true, childList: true, attributes: true });
for (let i = 0; i < 5; i++) renderMessageState(closed, viewer);
await Promise.resolve();
mutations.push(...meter.takeRecords());
check(mutations.length === 0 && f.item() === item, "a list that is already right is not written to");
meter.disconnect();

renderMessageState({ id: 8, can_send_private_message_to_user: false }, viewer);
check(f.document.querySelectorAll(".dfp-pm-unavailable").length === 1 && f.item()!.dataset.dfpUser === "8", "the next closed profile gets its own button, not the last one's");
renderMessageState({ id: 9, can_send_private_message_to_user: true }, viewer);
check(f.item() === null, "a profile that accepts messages loses the unavailable button");
renderMessageState(closed, viewer);
renderMessageState({ id: 1, can_send_private_message_to_user: false }, viewer);
check(f.item() === null, "arriving on one's own profile removes it too");
renderMessageState(closed, viewer);
renderMessageState(closed, null);
check(f.item() === null, "signing out removes it");
renderMessageState(closed, viewer);
renderMessageState(null, viewer);
check(f.item() === null, "leaving for a page with no profile clears what the last one drew");
renderMessageState(closed, viewer);
list.insertAdjacentHTML("afterbegin", NATIVE);
renderMessageState(closed, viewer);
check(f.item() === null, "Discourse's own button arriving later removes ours");
list.querySelector(".compose-pm")!.closest("li")!.remove();
renderMessageState(closed, viewer);
f.document.body.append(f.item()!);
renderMessageState(closed, viewer);
check(
  f.document.querySelectorAll(".dfp-pm-unavailable").length === 1 && f.item()!.parentElement === list,
  "a button stranded outside the list is rebuilt inside it, not counted as done",
);

const native = profile(NATIVE + OTHERS);
renderMessageState(closed, viewer);
check(native.item() === null, "Discourse's own Message button is never doubled");

const bare = profile(null);
renderMessageState(closed, viewer);
check(bare.item() === null, "no action list, nothing added and nothing thrown");

const refused = profile(OTHERS);
renderMessageState(closed, { id: 1, can_send_private_messages: false });
check(refused.item()!.querySelector(".dfp-pm-reason")!.textContent === "Your account can’t send messages yet.", "the viewer's own restriction is named as theirs");

console.log("── hero chips ────────────────────────────────────────────────────");
const NINE_YEARS = new Date(Date.now() - 9.2 * 365.25 * 86_400_000).toISOString();
const mod = { trust_level: 2, moderator: true, badge_count: 15, created_at: NINE_YEARS };
const texts = (shown: { trustLevel: boolean; joined: boolean }) => heroChips(mod, shown).map((c) => c.text);
check(
  texts({ trustLevel: false, joined: false }).join("|") === "Moderator|Member (TL2)|15 badges|Joined 9 years ago",
  "with no strip on screen every fact gets a chip, the role first",
);
check(
  texts({ trustLevel: true, joined: true }).join("|") === "Moderator|15 badges",
  "the strip's Trust Level and Joined cells are not said a second time",
);
check(texts({ trustLevel: true, joined: false }).includes("Joined 9 years ago"), "each fact is dropped only for its own cell");
check(heroChips({ badge_count: 0 }, { trustLevel: false, joined: false }).length === 0, "nothing to say, no chips");

/** The hero's names column and, optionally, Discourse's strip under it. */
function hero(strip: boolean) {
  const cells = strip
    ? `<div class="secondary"><dl><div><dt class="created-at">Joined</dt><dd class="created-at">Aug 21, 2017</dd></div>` +
      `<div><dt class="trust-level">Trust Level</dt><dd class="trust-level">Member</dd></div></dl></div>`
    : "";
  const { document, window } = parseHTML(
    `<!doctype html><html><body><div class="user-main"><section class="about"><div class="details">` +
      `<div class="primary"><div class="primary-textual"></div></div>${cells}</div></section></div></body></html>`,
  );
  Object.assign(globalThis, { document, window });
  return { document, window, row: () => document.querySelector<HTMLElement>(".dfp-profile-chips") };
}

const shown = hero(true);
check(stripFacts().trustLevel && stripFacts().joined, "the strip's cells are read off the page");
renderChips(mod);
check(
  Array.from(shown.row()!.querySelectorAll(".dfp-chip")).map((c) => c.textContent).join("|") === "Moderator|15 badges",
  "a hero with its strip shows only what the strip does not",
);
let chipMutations: MutationRecord[] = [];
const chipMeter = new shown.window.MutationObserver((records) => chipMutations.push(...records));
chipMeter.observe(shown.document.documentElement, { subtree: true, childList: true, attributes: true });
for (let i = 0; i < 5; i++) renderChips(mod);
await Promise.resolve();
chipMutations.push(...chipMeter.takeRecords());
check(chipMutations.length === 0, "a row that already says the right thing is not written to");
chipMeter.disconnect();
shown.document.querySelector(".secondary")!.remove();
renderChips(mod);
check(shown.row()!.querySelectorAll(".dfp-chip").length === 4, "the strip going away brings the two chips back");
check(shown.document.querySelectorAll(".dfp-profile-chips").length === 1, "one row, never two");

const collapsed = hero(false);
renderChips({ badge_count: 0 });
check(collapsed.row() === null, "no facts, no empty row");

console.log(`\nALL PASS (${checks}/${checks} checks)`);

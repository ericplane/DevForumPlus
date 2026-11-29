import {
  ACTIONS,
  CSS,
  GROUP,
  categoryColor,
  commandMatches,
  filters,
  isMembersOnly,
  memberRows,
  memberTerm,
  paletteEnabled,
  parseTitle,
  pushRecent,
  recentEnabled,
  remoteRows,
  removeRecent,
  rowIcon,
  sanitizeRecent,
  score,
  searchFeedback,
  searchRows,
  selectionAfterUpdate,
  topicFromPath,
} from "../../src/isolated/command-palette";
import { OLD_AFTER, YEAR, ageLabel, agoLabel } from "../../src/core/age";
import { DEFAULT_SETTINGS } from "../../src/core/settings-schema";

/** The palette's pure half: ranking, recent-list bookkeeping and the page parsers. */

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
};
const eq = (got: unknown, want: unknown, label: string) =>
  check(got === want, `${label}  →  ${JSON.stringify(got)}`);
const same = (got: unknown, want: unknown, label: string) =>
  check(JSON.stringify(got) === JSON.stringify(want), `${label}  →  ${JSON.stringify(got)}`);

console.log("── score: where the match lands, not how similar it is ───────────");
eq(score("Bug Reports", "bug"), 3, "prefix");
eq(score("Studio Bugs", "bug"), 2, "word start");
eq(score("Debugging", "bug"), 1, "inside a word");
eq(score("Scripting Support", "bug"), -1, "no match");
eq(score("Theme: dark", "dark"), 2, "after a colon-space, still a word start");
eq(score("Theme: dark", "theme"), 3, "the command's own prefix");
eq(score("anything", ""), 0, "empty needle is neutral");

console.log("\n── topicFromPath: the guarded topic shape ────────────────────────");
same(topicFromPath("/t/completing-the-dynamic-head-migration/4301387/3191"), { id: 4301387, slug: "completing-the-dynamic-head-migration" }, "slug + topic + post");
same(topicFromPath("/t/some-slug/4301387"), { id: 4301387, slug: "some-slug" }, "slug + topic");
same(topicFromPath("/t/4301387/12"), { id: 4301387, slug: "" }, "slug-less form does not read the id as a slug");
same(topicFromPath("/t/4301387"), { id: 4301387, slug: "" }, "slug-less topic");
eq(topicFromPath("/c/scripting/55"), null, "a category is not a topic");
eq(topicFromPath("/latest"), null, "a list is not a topic");
eq(topicFromPath("/t/"), null, "bare /t/");
eq(topicFromPath("/t/slug/0"), null, "topic 0 is not a topic");

console.log("\n── parseTitle: Discourse's document.title format ───────────────────");
const SITE = "Developer Forum | Roblox";
const CATS = ["Scripting Support", "Announcements", "Bug Reports"];
same(parseTitle("How do I use task.wait - Scripting Support - Developer Forum | Roblox", SITE, CATS),
  { title: "How do I use task.wait", cat: "Scripting Support" }, "title - category - site");
same(parseTitle("Completing the migration - Announcements - Developer Forum | Roblox", SITE, CATS),
  { title: "Completing the migration", cat: "Announcements" }, "another category");
same(parseTitle("(3) Completing the migration - Announcements - Developer Forum | Roblox", SITE, CATS),
  { title: "Completing the migration", cat: "Announcements" }, "an unread count in front is dropped");
same(parseTitle("Part A - Part B - Scripting Support - Developer Forum | Roblox", SITE, CATS),
  { title: "Part A - Part B", cat: "Scripting Support" }, "a dash inside the title survives");
same(parseTitle("Part A - Not A Category - Developer Forum | Roblox", SITE, CATS),
  { title: "Part A - Not A Category" }, "an unknown tail is title, not category");
same(parseTitle("Some topic - Scripting Support - Developer Forum | Roblox", null, CATS),
  { title: "Some topic", cat: "Scripting Support" }, "no og:site_name: the | shape is still recognised as the site");
same(parseTitle("Some topic - Scripting Support - Developer Forum | Roblox", SITE, []),
  { title: "Some topic - Scripting Support" }, "no categories loaded: nothing is guessed");
same(parseTitle("Developer Forum | Roblox", SITE, CATS), { title: "Developer Forum | Roblox" },
  "the site name alone is left alone");
same(parseTitle("", SITE, CATS), { title: "" }, "empty in, empty out");

console.log("\n── pushRecent / sanitizeRecent ────────────────────────────────────");
const e = (id: number, at = id) => ({ id, slug: `s${id}`, title: `T${id}`, at });
same(pushRecent([e(1), e(2)], e(3), 12).map((x) => x.id), [3, 1, 2], "newest first");
same(pushRecent([e(1), e(2), e(3)], e(2, 9), 12).map((x) => x.id), [2, 1, 3], "a revisit moves up, and is not duplicated");
same(pushRecent([e(1), e(2), e(3)], e(4), 3).map((x) => x.id), [4, 1, 2], "the cap drops the oldest");

same(sanitizeRecent(null), [], "not an array → nothing");
same(sanitizeRecent([e(1), { id: "2", slug: "x", title: "y", at: 1 }, { id: 3, title: "   ", at: 1 }, { id: 4, slug: "s", title: "ok", at: "now" }]).map((x) => x.id), [1],
  "rows missing or mistyping a field are dropped");
same(sanitizeRecent([e(1), e(1)]).map((x) => x.id), [1], "a duplicate id is dropped");
same(sanitizeRecent([{ id: 5, title: "  t  ", at: 1, cat: " Scripting Support " }]), [{ id: 5, slug: "", title: "t", at: 1, cat: "Scripting Support" }],
  "slug defaults, strings are trimmed, cat is kept");
same(sanitizeRecent([{ id: 6, slug: "s", title: "t", at: 1, cat: 42 }]), [{ id: 6, slug: "s", title: "t", at: 1 }], "a non-string cat is dropped, the row is not");
eq(sanitizeRecent([e(1), e(2), e(3)], 2).length, 2, "the cap applies on read too");
eq(sanitizeRecent([{ id: 7, slug: "s", title: "x".repeat(500), at: 1 }])[0]?.title.length, 200, "titles are cut at 200");

console.log("\n── removeRecent: a recent row's × ─────────────────────────────────");
const visited = [e(1), e(2), e(3)];
same(removeRecent(visited, 2).map((x) => x.id), [1, 3], "only that topic goes, the rest keep their order");
same(removeRecent(visited, 1).map((x) => x.id), [2, 3], "…the newest");
same(removeRecent(visited, 3).map((x) => x.id), [1, 2], "…the oldest");
same(removeRecent(visited, 9).map((x) => x.id), [1, 2, 3], "an id not in the list changes nothing");
same(removeRecent([e(4)], 4), [], "the last one leaves an empty list, not a missing one");
same(visited.map((x) => x.id), [1, 2, 3], "the list passed in is not mutated");
same(sanitizeRecent(JSON.parse(JSON.stringify(removeRecent(visited, 2)))).map((x) => x.id), [1, 3],
  "what is written reads back the same");

console.log("\n── commandMatches: a prefix or word start, from two characters ────");
check(commandMatches("Theme: dark", "dark"), "the value after the colon");
check(commandMatches("Theme: dark", "th"), "two characters of the label");
check(commandMatches("Toggle thread view", "thread"), "a later word");
check(!commandMatches("Theme: dark", "ark"), "inside a word is not a match");
check(!commandMatches("Theme: dark", "t"), "one character is not a query");
check(!commandMatches("Density: compact", "d"), "…for any command");
check(!commandMatches("Theme: dark", ""), "nor is nothing");
check(commandMatches("Clear recently visited", "clear"), "the clear command answers \"clear\"");
check(commandMatches("Clear recently visited", "recent"), "…and \"recent\"");

console.log("\n── the Creator Hub look: headings, labels, icons ──────────────────");
const sentenceCase = (s: string) => /^[A-Z0-9][^A-Z]*$/.test(s);
same(Object.values(GROUP), ["Recently visited", "Go to", "Categories", "Settings", "Members", "Topics", "More results"],
  "the group headings, in rank order");
check(Object.values(GROUP).every(sentenceCase), "every heading is sentence case");
check(filters().every((f) => sentenceCase(f.chip)), "every filter chip is sentence case");
// Only the first letter: "Posted since January" keeps its month's capital.
check(filters().every((f) => /^[A-Z]/.test(f.hint)), "…and its tooltip opens with a capital");
same(filters().map((f) => f.token.replace(/\d{4}/, "YYYY")),
  ["status:solved", "status:unsolved", "after:YYYY-01-01", "in:title", "in:posted", "min_posts:10"],
  "the tokens the chips add are unchanged");

eq(rowIcon({ kind: "recent" }), "clock", "a recently visited topic: a clock");
eq(rowIcon({ kind: "topic" }), "topic", "a topic: a speech bubble");
eq(rowIcon({ kind: "command" }), "sliders", "a setting: sliders");
const failedRows = searchRows("raycast", [], { rows: [], error: null }, { rows: [], error: "failed" }, () => {});
same(failedRows.map((row) => rowIcon(row)), ["search", "retry"], "See all results is a magnifier, Retry search its own arrow");
eq(rowIcon({ kind: "user" }), null, "a member brings an avatar instead");
eq(rowIcon({ kind: "category" }), null, "a category brings its colour instead");
same(ACTIONS.map((row) => rowIcon(row)), ["list", "unread", "trending", "user", "bookmark", "grid"],
  "Latest, Unread, Top, My posts, Bookmarks, Categories");
eq(new Set(ACTIONS.map((row) => rowIcon(row))).size, ACTIONS.length, "…no two Go to rows alike");

console.log("\n── categoryColor: site.json's colour, or the neutral dot ──────────");
eq(categoryColor("0088CC"), "#0088cc", "Discourse's bare six-digit hex");
eq(categoryColor("F1592A"), "#f1592a", "…lower-cased");
eq(categoryColor("fff"), "#fff", "three digits");
eq(categoryColor("#25AAE2"), "#25aae2", "a leading # is tolerated");
eq(categoryColor(" 0088CC "), "#0088cc", "surrounding space is not part of it");
for (const bad of ["", "red", "0088C", "0088CCX", "ffff", "0088CC80", "#", "rgb(0 0 0)", "url(//evil.example/x.png)", "0088CC;background:red"]) {
  eq(categoryColor(bad), undefined, `${JSON.stringify(bad)}: neutral`);
}
for (const bad of [undefined, null, 0x0088cc, {}, ["0088CC"]]) {
  eq(categoryColor(bad), undefined, `${JSON.stringify(bad) ?? "undefined"}: not a string, neutral`);
}

/* Comments are stripped, so prose about a removed pattern doesn't count. */
console.log("\n── the stylesheet: none of the generic patterns ────────────────────");
const sheet = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
check(!/text-transform/.test(sheet), "no text-transform: labels are written in sentence case");
check(!/letter-spacing/.test(sheet), "no letter-spacing");
check(!/monospace|--dfp-mono|\bkbd\b/.test(sheet), "no monospace and no key caps");
check(!/backdrop-filter/.test(sheet), "no frosted scrim");
check(!/gradient\(/.test(sheet), "no gradients");
check(!/!important/.test(sheet), "no !important (that lives in overrides/hard.css only)");
check(/font-family: var\(--dfp-font, BuilderSans, "Builder Sans", system-ui, sans-serif\)/.test(sheet),
  "Builder Sans first, the OS font only as a fallback");
check(/\.row\[data-active="1"\] \{\s*background: var\(--dfp-shift-200, color-mix\(in oklab, var\(--dfp-text/.test(sheet),
  "the highlighted row is the neutral shift wash");
check(!/\.row(?:\[[^\]]*\])?\s*\{[^}]*(?:border-radius|accent)/.test(sheet), "rows are full-bleed and never accent-tinted");
check(/\.chip\[aria-pressed="true"\] \{[^}]*--dfp-sub-emphasis-bg/.test(sheet), "a pressed chip is the inverted sub-emphasis control");
check(!/\.chip\s*\{[^}]*border:/.test(sheet), "chips are filled, not outlined");
check(/\.sw\s*\{[^}]*border-radius: 50%/.test(sheet), "a category is the forum's colour dot, not a square");

console.log("\n── paletteEnabled: off when the master switch or the flag says so ─");
eq(paletteEnabled(DEFAULT_SETTINGS), true, "defaults: on");
eq(paletteEnabled({ ...DEFAULT_SETTINGS, modules: { "command-palette": false } as never }), false, "flag false: off");
eq(paletteEnabled({ ...DEFAULT_SETTINGS, modules: { "command-palette": true } as never }), true, "flag true: on");
/* Master switch off drops data-dfp, which would leave the palette unstyled. */
eq(paletteEnabled({ ...DEFAULT_SETTINGS, enabled: false }), false, "master switch off: off");

console.log("\n── recentEnabled: the palette's flag, then its own ────────────────");
eq(recentEnabled(DEFAULT_SETTINGS), true, "defaults: on");
eq(recentEnabled({ ...DEFAULT_SETTINGS, modules: { "recent-topics": false } as never }), false, "its own flag false: off");
eq(recentEnabled({ ...DEFAULT_SETTINGS, modules: { "command-palette": false } as never }), false, "no palette, no list to show: off");
eq(recentEnabled({ ...DEFAULT_SETTINGS, enabled: false }), false, "master switch off: off");
eq(recentEnabled({ ...DEFAULT_SETTINGS, modules: { "command-palette": true, "recent-topics": true } as never }), true, "both true: on");

console.log("\n── age.ts: the shared wording ─────────────────────────────────────");
eq(ageLabel(OLD_AFTER), "2 years old", "exactly two years is old, in the stale notice's words");
eq(ageLabel(OLD_AFTER - 1), "", "a day short of it is not");
eq(ageLabel(5.9 * YEAR), "5 years old", "floors, never rounds up");
const DAY = 86_400_000;
eq(agoLabel(0), "just now", "0 ms");
eq(agoLabel(59_000), "just now", "under a minute");
eq(agoLabel(60_000), "1 minute ago", "one of a unit is singular");
eq(agoLabel(5 * 60_000), "5 minutes ago", "minutes");
eq(agoLabel(3 * 3_600_000), "3 hours ago", "hours");
eq(agoLabel(2 * DAY), "2 days ago", "days");
eq(agoLabel(15 * DAY), "2 weeks ago", "weeks");
eq(agoLabel(34 * DAY), "4 weeks ago", "four weeks and change is still weeks");
/* Recents are capped by count, not age, so labels must reach months. */
eq(agoLabel(35 * DAY), "1 month ago", "five weeks is a month");
eq(agoLabel(37 * 7 * DAY), "8 months ago", "months, not thirty-seven weeks");
eq(agoLabel(YEAR - 1), "11 months ago", "the last day of a year is still months");
eq(agoLabel(YEAR), "1 year ago", "a year");
eq(agoLabel(2.9 * YEAR), "2 years ago", "years floor too");
eq(agoLabel(Number.NaN), "just now", "a bad timestamp does not print NaN");

console.log("\n── full search remains reachable beside suggestions ──────────────");
const searchQuery = '  "path & raycast" status:solved #scripting-support after:2025-01-01  ';
const localResult = { kind: "category" as const, title: "Scripting Support", href: "/c/scripting-support/55" };
const topicResult = { kind: "topic" as const, title: "A matching topic", href: "/t/matching/42/19" };
const emptySearch = { rows: [], error: null };
let retries = 0;
const retrySearch = () => retries++;
const pendingRows = searchRows(searchQuery, [localResult], emptySearch, emptySearch, retrySearch);
const completeRows = searchRows(searchQuery, [localResult], emptySearch, { rows: [topicResult], error: null }, retrySearch);
same(completeRows.map((row) => row.title), ["Scripting Support", "A matching topic", "See all results"],
  "full search is present when both local and remote results exist");
eq(new URL(completeRows[2]!.href!, "https://devforum.roblox.com").searchParams.get("q"), searchQuery.trim(),
  "full search preserves quoted phrases, filters, ampersands and category tokens");
eq(pendingRows.at(-1)?.title, "See all results", "full search is available while the remote results are pending");
eq(searchRows("nothing matching", [], emptySearch, emptySearch, retrySearch)[0]?.title, "See all results", "zero matches still has an action");
eq(searchRows("ab", [], emptySearch, emptySearch, retrySearch)[0]?.title, "See all results", "short queries can use the full search page");
same(searchRows("  ", [localResult], emptySearch, emptySearch, retrySearch), [localResult], "empty input does not offer an empty search");
eq(selectionAfterUpdate(pendingRows.at(-1), completeRows), 2,
  "arrowing to full search while pending keeps that selection when topics arrive");
eq(selectionAfterUpdate(undefined, completeRows), 0, "without a deliberate selection, the first match stays the default");

console.log("\n── failed searches have feedback and recovery actions ─────────────");
const failures = ["offline", "failed", "rate-limited"] as const;
for (const error of failures) {
  const result = { rows: [], error };
  const actions = searchRows(searchQuery, [localResult], emptySearch, result, retrySearch);
  same(actions.map((row) => row.title), ["Scripting Support", "See all results", "Retry search"],
    `${error}: local navigation, full search and retry remain available`);
  actions.at(-1)?.run?.();
  check(searchFeedback(searchQuery, false, emptySearch, result) !== searchFeedback(searchQuery, false, emptySearch, emptySearch),
    `${error}: failure never reads as no topics found`);
  eq(searchFeedback(searchQuery, true, emptySearch, result), "Searching…", `${error}: retry pending state replaces the old error`);
}
eq(retries, 3, "each Retry option invokes the supplied retry action");
check(new Set(failures.map((error) => searchFeedback(searchQuery, false, emptySearch, { rows: [], error }))).size === 3,
  "offline, failure and rate limiting have distinct messages");
eq(selectionAfterUpdate({ kind: "search", title: "Retry search", run: retrySearch }, completeRows), 0,
  "when retry disappears, selection returns to a valid row");
eq(searchFeedback(searchQuery, false, emptySearch, { rows: [topicResult], error: null }), "", "successful matches clear the visible feedback");
check(searchFeedback("ab", false, emptySearch, emptySearch).includes("3 characters"), "short input explains the suggestion threshold");

console.log("\n── memberTerm: what may be sent to the member search ──────────────");
eq(memberTerm("builderman"), "builderman", "a single word is a possible username");
eq(memberTerm("  builderman  "), "builderman", "surrounding space is not part of it");
eq(memberTerm("status:solved builderman in:title"), "builderman", "filter tokens are stripped as localRows strips them");
eq(memberTerm("@MrCheeseGuest"), "MrCheeseGuest", "@name sends the name without the @");
eq(memberTerm("after:2026-01-01 @Mr_Cheese.Guest-2"), "Mr_Cheese.Guest-2", "@name beside a filter, with every legal punctuation mark");
eq(memberTerm("@"), null, "@ alone names nobody");
eq(memberTerm("a"), null, "one character never reaches the network");
eq(memberTerm("@a"), null, "…nor one character after the @");
eq(memberTerm("ab"), "ab", "two characters is the floor");
// A topic search must not cost a second request.
eq(memberTerm("data store"), null, "two words are a topic search, not a username");
eq(memberTerm("@data store"), null, "…even after an @");
eq(memberTerm("bob!"), null, "a character outside Discourse's username alphabet");
eq(memberTerm("../x"), null, "a path is not a username");
eq(memberTerm("<img>"), null, "markup is not a username");
eq(memberTerm('"builderman"'), null, "a quoted phrase is a topic search");
eq(memberTerm("x".repeat(60)), "x".repeat(60), "60 characters is the ceiling");
eq(memberTerm("x".repeat(61)), null, "61 is over it");
eq(memberTerm(""), null, "nothing typed");
eq(memberTerm("status:solved"), null, "filters alone leave no word");

console.log("\n── isMembersOnly: the @ mode ─────────────────────────────────────");
eq(isMembersOnly("@builderman"), true, "@name");
eq(isMembersOnly("@"), true, "a bare @ is already the mode, so the hint can say what to type");
eq(isMembersOnly("  status:solved @builderman"), true, "the @ leads once filters are stripped");
eq(isMembersOnly("builderman"), false, "a plain word searches topics too");
eq(isMembersOnly("ask @builderman"), false, "an @ later in the query is ordinary text");
eq(isMembersOnly(""), false, "nothing typed");
eq(isMembersOnly("@builderman status:solved"), true, "…and with the filter behind it");
// `@name word` is Discourse's posted-by filter, so it stays a topic search.
eq(isMembersOnly("@sam datastore"), false, "@name and another word is a topic search");
eq(isMembersOnly("in:title @sam datastore"), false, "…with a filter in front too");
eq(isMembersOnly("@sam in:title datastore"), false, "…or between the two");
eq(isMembersOnly("@bob!"), false, "a character no username has leaves the mode");
eq(isMembersOnly(`@${"x".repeat(60)}`), true, "60 characters is still a username");
eq(isMembersOnly(`@${"x".repeat(61)}`), false, "61 is not, so it is a topic search");
/* With nothing to send, members-only mode may only be the "keep typing" state. */
for (const q of ["@", "@a", "@ab", "@sam datastore", "@bob!", "@../x", "@<img>", `@${"x".repeat(61)}`, "@sam @bob", "@@sam"]) {
  check(!isMembersOnly(q) || memberTerm(q) !== null || q.length < 3,
    `${JSON.stringify(q.slice(0, 16))}: members-only without a term only below two characters`);
}

console.log("\n── members sit between local rows and topics ─────────────────────");
const memberA = { kind: "user" as const, title: "MrCheeseGuest", sub: "Bananawar", href: "/u/MrCheeseGuest" };
const memberB = { kind: "user" as const, title: "mrcheese", href: "/u/mrcheese" };
const someMembers = { rows: [memberA, memberB], error: null };
const someTopics = { rows: [topicResult], error: null };
const failedSearch = { rows: [], error: "failed" as const };
const mixedRows = searchRows("mrcheese", [localResult], someMembers, someTopics, retrySearch);
same(mixedRows.map((row) => row.kind), ["category", "user", "user", "topic", "search"],
  "local groups, then Members, then Topics, then the full-search row");
same(mixedRows.map((row) => row.title), ["Scripting Support", "MrCheeseGuest", "mrcheese", "A matching topic", "See all results"],
  "member order is the server's");
const membersFirst = searchRows("mrcheese", [localResult], someMembers, emptySearch, retrySearch);
eq(selectionAfterUpdate(membersFirst[2], mixedRows), 2, "a selected member stays selected when topics land after it");
eq(selectionAfterUpdate(membersFirst.at(-1), mixedRows), 4, "…and so does the full-search row below them");
same(searchRows("mrcheese", [], failedSearch, someTopics, retrySearch).map((row) => row.title), ["A matching topic", "See all results"],
  "a member failure beside good topics offers no retry");
same(searchRows("mrcheese", [], someMembers, failedSearch, retrySearch).map((row) => row.title),
  ["MrCheeseGuest", "mrcheese", "See all results", "Retry search"], "a topic failure still does, with the members kept");
same(searchRows("  ", [localResult], someMembers, someTopics, retrySearch).map((row) => row.kind), ["category", "user", "user", "topic"],
  "empty input still adds no search actions");

const onlyRows = searchRows("@mrcheese", [localResult], someMembers, someTopics, retrySearch);
same(onlyRows.map((row) => row.title), ["Scripting Support", "MrCheeseGuest", "mrcheese"],
  "@ mode: no topic rows and no full-search row, even if a topic answer is passed in");
same(searchRows("status:solved @mrcheese", [], someMembers, someTopics, retrySearch).map((row) => row.kind), ["user", "user"],
  "@ mode holds with a filter in front");
same(searchRows("@zz", [], emptySearch, emptySearch, retrySearch), [], "@ mode with nobody found offers nothing extra");
const onlyFailed = searchRows("@mrcheese", [], failedSearch, emptySearch, retrySearch);
same(onlyFailed.map((row) => row.title), ["Retry search"], "@ mode: a member failure is the failure, and it can be retried");
onlyFailed[0]?.run?.();
eq(retries, 4, "the retry row runs the supplied action");
same(searchRows("@mrcheese", [], someMembers, failedSearch, retrySearch).map((row) => row.kind), ["user", "user"],
  "@ mode: a stale topic failure adds no retry");

const postedBy = searchRows("@sam datastore", [], emptySearch, someTopics, retrySearch);
same(postedBy.map((row) => row.title), ["A matching topic", "See all results"], "@name plus a word lists topics and the full search");
eq(new URL(postedBy[1]!.href!, "https://devforum.roblox.com").searchParams.get("q"), "@sam datastore",
  "…which carries the posted-by filter as typed");
same(searchRows("@bob!", [], emptySearch, emptySearch, retrySearch).map((row) => row.title), ["See all results"],
  "an @ word no username can be still has an action");
same(searchRows("@sam datastore", [], emptySearch, failedSearch, retrySearch).map((row) => row.title), ["See all results", "Retry search"],
  "…and its topic failure can be retried");

console.log("\n── the default Enter target is never a member outside @ mode ─────");
const fullSearch = { kind: "search" as const, title: "See all results", sub: "mrcheese", href: "/search?q=mrcheese" };
const wordPending = searchRows("mrcheese", [], emptySearch, emptySearch, retrySearch);
const wordMembers = searchRows("mrcheese", [], someMembers, emptySearch, retrySearch);
const wordTopics = searchRows("mrcheese", [], emptySearch, someTopics, retrySearch);
const wordBoth = searchRows("mrcheese", [], someMembers, someTopics, retrySearch);
same(wordBoth.map((row) => row.kind), ["user", "user", "topic", "search"], "no local match: Members lead the list");
eq(selectionAfterUpdate(undefined, wordPending), 0, "before any answer, Enter is the full search");
same(wordMembers[selectionAfterUpdate(undefined, wordMembers)], fullSearch, "members land first: Enter is still the full search, below them");
same(wordBoth[selectionAfterUpdate(undefined, wordBoth)], topicResult, "…then topics land: Enter is the first topic");
same(wordTopics[selectionAfterUpdate(undefined, wordTopics)], topicResult, "topics land first: Enter is the first topic");
same(wordBoth[selectionAfterUpdate(undefined, wordBoth)], topicResult, "…then members land above it: the highlight stays on that topic");
eq(selectionAfterUpdate(undefined, mixedRows), 0, "a local match above the members is still the default");
eq(selectionAfterUpdate(memberA, wordBoth), 0, "a member the reader moved to is kept");
eq(selectionAfterUpdate({ kind: "search", title: "Retry search", run: retrySearch }, wordBoth), 2,
  "a selection that vanished falls back to the default, not to a member");
eq(selectionAfterUpdate(undefined, [memberA, memberB]), 0, "nothing but members: the first row");
eq(selectionAfterUpdate(undefined, []), 0, "an empty list has no row to skip to");
const onlyMembers = searchRows("@mrcheese", [], someMembers, emptySearch, retrySearch);
eq(selectionAfterUpdate(undefined, onlyMembers, true), 0, "@ mode: the first member is the default");
eq(selectionAfterUpdate(undefined, onlyRows, true), 0, "@ mode: a local match above them still leads");
eq(selectionAfterUpdate(memberB, onlyMembers, true), 1, "@ mode: a deliberate selection is kept");
eq(selectionAfterUpdate(topicResult, onlyMembers, true), 0, "@ mode: a vanished selection returns to the first row");

console.log("\n── member feedback: loud in @ mode, silent beside topics ─────────");
const MEMBER_HINT = "Type at least 2 characters to find a member.";
eq(searchFeedback("@", false, emptySearch, emptySearch), MEMBER_HINT, "@ alone says what to type");
eq(searchFeedback("@a", false, emptySearch, emptySearch), MEMBER_HINT, "one character is below the minimum");
eq(searchFeedback("in:title @a", false, emptySearch, emptySearch), MEMBER_HINT, "filters do not count toward it");
eq(searchFeedback("@ab", true, emptySearch, emptySearch), "Searching…", "two characters are searched");
eq(searchFeedback("@ab", false, emptySearch, emptySearch), "No members found.", "a successful empty answer says so");
for (const q of ["@ab cd", "@bob!", `@${"x".repeat(61)}`]) {
  const label = JSON.stringify(q.slice(0, 16));
  check(searchFeedback(q, false, emptySearch, emptySearch).startsWith("No topics found"),
    `${label}: nothing found is reported as the topic search it was`);
  eq(searchFeedback(q, true, emptySearch, emptySearch), "Searching…", `${label}: …and is pending while that search runs`);
  eq(searchFeedback(q, false, emptySearch, failedSearch), searchFeedback(searchQuery, false, emptySearch, failedSearch),
    `${label}: …and reports its failure`);
}
eq(searchFeedback("@ab", false, someMembers, emptySearch), "", "matches clear the feedback");
eq(searchFeedback("@ab", false, someMembers, failedSearch), "", "@ mode never reports on the topic search it did not make");
for (const error of failures) {
  eq(searchFeedback("@ab", false, { rows: [], error }, emptySearch), searchFeedback(searchQuery, false, emptySearch, { rows: [], error }),
    `${error}: @ mode reuses the topic search's failure wording`);
}
eq(searchFeedback("mrcheese", false, someMembers, emptySearch), "", "members found: \"No topics found\" is not shown above them");
check(searchFeedback("mrcheese", false, emptySearch, emptySearch).startsWith("No topics found"), "nobody and nothing found still says so");
eq(searchFeedback("mrcheese", false, failedSearch, someTopics), "", "a member failure beside topics is silent");
check(searchFeedback("mrcheese", false, failedSearch, emptySearch).startsWith("No topics found"),
  "…and does not replace the topic search's own outcome");
eq(searchFeedback("mrcheese", false, someMembers, failedSearch), searchFeedback(searchQuery, false, emptySearch, failedSearch),
  "a topic failure is still reported when members were found");
check(searchFeedback("mr", false, someMembers, emptySearch).includes("3 characters"),
  "two characters find members but still explain why there are no topics");

console.log("\n── search responses: matched replies and honest failure states ────");
const originalFetch = globalThis.fetch;
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
try {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  let fetchedUrl = "";
  let requestCount = 0;
  globalThis.fetch = async (url) => {
    fetchedUrl = String(url);
    requestCount++;
    return new Response(JSON.stringify({
      topics: Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, title: `Topic ${i}`, slug: `topic-${i}`, category_id: 55 })),
      posts: [
        { topic_id: 101, post_number: 7, blurb: "Second topic match" },
        { topic_id: 100, post_number: 3191, blurb: "First topic match" },
        { topic_id: 100, post_number: 99, blurb: "Another match in the first topic" },
        { topic_id: 103, post_number: 0 },
        { topic_id: 104, post_number: 2.5 },
      ],
    }));
  };
  const result = await remoteRows(searchQuery, [{ id: 55, name: "Scripting Support" }]);
  eq(result.error, null, "valid search response succeeds");
  eq(result.rows.length, 8, "the suggestion list remains bounded");
  same(result.rows.slice(0, 3).map((row) => row.href), ["/t/topic-0/100/3191", "/t/topic-1/101/7", "/t/topic-2/102"],
    "matched posts join by topic id, retain result order and fall back when no post exists");
  eq(result.rows[0]?.sub, "First topic match", "the blurb and link refer to the same first matched post");
  eq(result.rows[0]?.meta, "Scripting Support", "category metadata is retained");
  same(result.rows.slice(3, 5).map((row) => row.href), ["/t/topic-3/103", "/t/topic-4/104"],
    "invalid post numbers never become deep links");
  eq(new URL(fetchedUrl, "https://devforum.roblox.com").searchParams.get("q"), searchQuery.trim(),
    "suggestions and full search receive the same complete query");

  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  eq((await remoteRows("raycast", [])).error, "offline", "offline state has its own outcome");
  eq(requestCount, 1, "offline search does not send a doomed request");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  same(await remoteRows("ab", []), emptySearch, "short query does not issue a network request");
  eq(requestCount, 1, "short input preserved the request count");

  globalThis.fetch = async () => new Response("", { status: 429 });
  eq((await remoteRows("raycast", [])).error, "rate-limited", "HTTP 429 is rate limiting");
  globalThis.fetch = async () => new Response("", { status: 503 });
  eq((await remoteRows("raycast", [])).error, "failed", "server failure is not zero matches");
  globalThis.fetch = async () => { throw new TypeError("network failed"); };
  eq((await remoteRows("raycast", [])).error, "failed", "network failure remains retryable when the browser reports online");
  globalThis.fetch = async () => new Response("not JSON");
  eq((await remoteRows("raycast", [])).error, "failed", "unreadable JSON is a failure");
  globalThis.fetch = async () => new Response(JSON.stringify({ errors: ["search unavailable"] }));
  eq((await remoteRows("raycast", [])).error, "failed", "an unexpected response is a failure");
  globalThis.fetch = async () => new Response(JSON.stringify({ topics: [], posts: {} }));
  eq((await remoteRows("raycast", [])).error, "failed", "malformed post results are a failure");
  globalThis.fetch = async () => new Response(JSON.stringify({ topics: [], posts: [] }));
  same(await remoteRows("raycast", []), emptySearch, "a valid empty response is the actual no-results case");
} finally {
  globalThis.fetch = originalFetch;
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
  else Reflect.deleteProperty(globalThis, "navigator");
}

console.log("\n── member search: the request, and nothing trusted in the answer ──");
const ORIGIN = "https://devforum.roblox.com";
const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
try {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  // avatarUrl resolves site-relative templates against this.
  Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: ORIGIN } });
  let fetchedUrl = "";
  let fetchedInit: RequestInit | undefined;
  let requestCount = 0;
  const answer = (users: unknown) => {
    globalThis.fetch = async (url, init) => {
      fetchedUrl = String(url);
      fetchedInit = init;
      requestCount++;
      return new Response(JSON.stringify({ users }));
    };
  };

  /* The first entry is a real forum shape; the rest must not become a link or image. */
  answer([
    { id: 1, username: "MrCheeseGuest", name: "Bananawar", avatar_template: "/user_avatar/devforum.roblox.com/mrcheeseguest/{size}/1234567_2.png" },
    { id: 2, username: "mrcheese", name: "MrCheese", avatar_template: "https://cdn.example.com/avatars/mrcheese/{size}.png" },
    { id: 3, username: "../x", name: "x", avatar_template: "/a/{size}.png" },
    { id: 4, username: "<img>", name: "y" },
    { id: 5, username: "mrcheese_2", name: "  ", avatar_template: "//evil.example/{size}.png" },
    { id: 6, username: "mrcheese.3", name: 42, avatar_template: "javascript:alert(1)" },
    { id: 7, username: "mrcheese-4", name: "n".repeat(100), avatar_template: "http://insecure.example/{size}.png" },
    { id: 8, username: "mrcheese5", avatar_template: "/\\evil.example/{size}.png" },
    { id: 9, username: "mrcheese6", avatar_template: "/letter_avatar_proxy/v4/letter/m/abc123/{size}.png" },
    { id: 10, username: "mrcheese7", avatar_template: 7 },
    /* The URL parser drops the tab, leaving "//evil.example/…". */
    { id: 13, username: "mrcheese9", avatar_template: "/\t/evil.example/{size}.png" },
    { id: 11, username: 12 },
    { id: 12, username: "m" },
    null,
    "mrcheese8",
  ]);
  const found = await memberRows("mr.cheese", 20);
  const sent = new URL(fetchedUrl, ORIGIN);
  eq(sent.pathname, "/u/search/users.json", "the dedicated member endpoint, site-relative");
  eq(sent.origin, ORIGIN, "…on the forum's own origin");
  same([...sent.searchParams.entries()], [["term", "mr.cheese"], ["include_groups", "false"], ["limit", "20"]],
    "term, no groups, and the requested limit");
  const sentHeaders = new Headers(fetchedInit?.headers);
  eq(sentHeaders.get("Accept"), "application/json", "asks for JSON");
  eq(sentHeaders.get("X-Requested-With"), "XMLHttpRequest", "marked as an XHR, as Discourse's own client marks it");
  eq(fetchedInit?.credentials, "same-origin", "the session rides along on the forum's origin only");
  eq(fetchedInit?.method ?? "GET", "GET", "a read");

  eq(found.error, null, "a valid response succeeds");
  same(found.rows.map((row) => row.title),
    ["MrCheeseGuest", "mrcheese", "mrcheese_2", "mrcheese.3", "mrcheese-4", "mrcheese5", "mrcheese6", "mrcheese7", "mrcheese9"],
    "hostile, mistyped, too-short and non-object entries are dropped; the rest keep the server's order");
  check(found.rows.every((row) => row.kind === "user"), "every row is a member row");
  same(found.rows.slice(0, 2).map((row) => row.href), ["/u/MrCheeseGuest", "/u/mrcheese"], "the profile path, username as sent");
  check(found.rows.every((row) => /^\/u\/[A-Za-z0-9_.-]+$/.test(row.href ?? "")), "no link carries anything but a username");
  eq(found.rows[0]?.sub, "Bananawar", "a display name that differs is the sub text");
  eq(found.rows[1]?.sub, undefined, "a name equal to the username but for case is not repeated");
  eq(found.rows[2]?.sub, undefined, "a blank name is no name");
  eq(found.rows[3]?.sub, undefined, "a non-string name is ignored, the row is not");
  eq(found.rows[4]?.sub?.length, 60, "names are cut at 60");
  eq(found.rows[0]?.avatar, `${ORIGIN}/user_avatar/devforum.roblox.com/mrcheeseguest/48/1234567_2.png`,
    "a site-relative template is sized and resolved against the origin");
  eq(found.rows[1]?.avatar, "https://cdn.example.com/avatars/mrcheese/48.png", "an absolute https template is sized and kept");
  eq(found.rows[2]?.avatar, undefined, "protocol-relative is another host: no avatar");
  eq(found.rows[3]?.avatar, undefined, "javascript: is not an image: no avatar");
  eq(found.rows[4]?.avatar, undefined, "plain http is refused: no avatar");
  eq(found.rows[5]?.avatar, undefined, "a backslash after the slash parses as another host: no avatar");
  eq(found.rows[6]?.avatar, `${ORIGIN}/letter_avatar_proxy/v4/letter/m/abc123/48.png`, "a letter avatar is a site-relative path like any other");
  eq(found.rows[7]?.avatar, undefined, "a non-string template: no avatar");
  /* `new URL(template, origin)` would resolve this one to https://evil.example/48.png. */
  eq(new URL(found.rows[8]?.avatar ?? "https://missing.invalid").origin, ORIGIN,
    "a tab after the first slash stays a path on the forum's origin");
  check(found.rows.every((row) => row.avatar === undefined || new URL(row.avatar).protocol === "https:"),
    "every avatar that survives is an absolute https URL");
  same(found.rows.filter((row) => row.avatar && new URL(row.avatar).origin !== ORIGIN).map((row) => row.title), ["mrcheese"],
    "only the absolute https template points off the forum");

  answer(Array.from({ length: 10 }, (_, i) => ({ id: i, username: `member${i}` })));
  eq((await memberRows("member", 4)).rows.length, 4, "a server that ignores the limit cannot lengthen the group");
  eq(new URL(fetchedUrl, ORIGIN).searchParams.get("limit"), "4", "the limit asked for is the limit sent");
  answer([]);
  same(await memberRows("zz", 4), emptySearch, "a valid empty answer is nobody found, not a failure");

  const before = requestCount;
  same(await memberRows("a", 4), emptySearch, "one character sends nothing");
  same(await memberRows("data store", 4), emptySearch, "a term outside the username alphabet sends nothing");
  same(await memberRows("../x", 4), emptySearch, "…whatever it is");
  eq(requestCount, before, "none of those reached the network");

  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
  eq((await memberRows("mrch", 4)).error, "offline", "offline has its own outcome");
  eq(requestCount, before, "offline sends no doomed request");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });

  globalThis.fetch = async () => new Response("", { status: 429 });
  eq((await memberRows("mrch", 4)).error, "rate-limited", "HTTP 429 is rate limiting");
  globalThis.fetch = async () => new Response("", { status: 503 });
  eq((await memberRows("mrch", 4)).error, "failed", "a server failure is not nobody found");
  globalThis.fetch = async () => { throw new TypeError("network failed"); };
  eq((await memberRows("mrch", 4)).error, "failed", "a network rejection while online is a failure");
  globalThis.fetch = async () => {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
    throw new TypeError("network failed");
  };
  eq((await memberRows("mrch", 4)).error, "offline", "a rejection because the connection dropped mid-request is offline");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  globalThis.fetch = async () => new Response("not JSON");
  eq((await memberRows("mrch", 4)).error, "failed", "unreadable JSON is a failure");
  globalThis.fetch = async () => new Response("null");
  eq((await memberRows("mrch", 4)).error, "failed", "a JSON null is a failure");
  globalThis.fetch = async () => new Response(JSON.stringify({ errors: ["not allowed"] }));
  eq((await memberRows("mrch", 4)).error, "failed", "a payload without users is a failure");
  globalThis.fetch = async () => new Response(JSON.stringify({ users: { 0: { username: "mrcheese" } } }));
  eq((await memberRows("mrch", 4)).error, "failed", "users that is not an array is a failure");
} finally {
  globalThis.fetch = originalFetch;
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
  else Reflect.deleteProperty(globalThis, "navigator");
  if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
  else Reflect.deleteProperty(globalThis, "location");
}

console.log("");
if (fail > 0) {
  console.log(`FAILED: ${fail} of ${pass + fail} checks`);
  process.exit(1);
}
console.log(`ALL PASS (${pass}/${pass} checks)`);

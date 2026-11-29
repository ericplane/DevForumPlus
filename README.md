# DevForum Plus

A browser extension for [devforum.roblox.com](https://devforum.roblox.com) — Luau-aware code
intelligence, faster navigation, and a full restyle. Chrome, Brave, Edge and Firefox 128+.

Every feature below can be turned off individually, and the redesign can be switched off while
keeping the features.

---

## Features

### Code

**Luau code intelligence.** The forum highlights Luau using highlight.js's _Lua_ grammar. Type
annotations, `::` casts, `continue`, generics, compound assignment and string interpolation all
render wrong. DFP re-highlights with a tokenizer written for Luau.

It also marks **deprecated APIs** — the ones that make old answers actively harmful. A 2019 reply
recommending `wait()` and `BodyVelocity` still ranks on Google and still reads as authoritative.
Hovering a mark tells you what to use instead, sourced from Roblox's own API dump.

Hover any class, method, property or enum for its signature, parameters and a link to Creator
Docs. All of it is bundled at build time — no request leaves your browser when you hover.

**Code block controls** add a language label, a soft-wrap toggle, copy-without-comments, and
collapse for long blocks.

Very large blocks keep the forum's existing highlighting while nearby smaller blocks still get
Luau intelligence. Analysis skips blocks over 60,000 characters or 1,200 lines. The Luau performance
guard measures work within a busy second, so simply reading a long topic does not accumulate a pause.

### Finding things

**⌘K / Ctrl+K** opens a palette: search topics, jump to any category, and apply Discourse's search
filters as one-click chips instead of remembering `status:solved` and `min_posts:10`.
Results open the matching reply, and **See all results** carries your query and filters into
the full search page. Offline and failed searches explain what happened and offer a retry.
A single word also finds members — avatar, username, display name — listed above the topics.
Enter still opens the top topic; arrow up to a member to open the profile. Start with `@` to
search members only, where Enter opens the first one.

**Search results** get age marks. Anything two years or older is flagged, because search is the one
place you meet an old answer with no warning at all — on a sample query, 32 of 50 results were 2+
years old. Solved threads get a legible tick; stock renders it in the same grey as the lock icon.
The full search page separates dates, authors and reply numbers from excerpts, offers quick native
filters, and lets you preview the exact matching reply without losing your results. Previews load
only when opened, include a forum link, and offer retry if loading fails.

**Hover prefetch** fetches a topic while you hover its link, so opening it is instant, and replays
the real request in the background so your read state still records. A warm cache keeps
recently-read bodies on disk.

### Homepage

The forum's front page is one 2,481px table: every category with its subcategories, counts and
featured topics. Pick a different front page under Homepage in settings, from the toolbar popup,
from **Customize** on the homepage itself, or by typing "homepage" in the palette:

- **Classic** — the forum's own categories page, with featured topics beside each category. The default.
- **Compact** — the same categories as calm cards: name, a two-line description, the subcategories
  as small chips and one line of activity ("152 topics this week", with your unread and new counts
  at its end). No featured-topics column.
- **Feed** — one readable column of the latest topics, grouped by day, with category filter chips
  and two-line excerpts.
- **Hub** — a landing page in the Creator Hub's shape: announcements, the topics you have unread,
  this week's trending and every category to browse.

In every layout you can reorder the categories and hide the ones you never visit; hidden categories
leave the homepage only, never their own pages. Feed remembers its last filter and can drop the
excerpts, Compact can drop the subcategories, and Hub's sections can be reordered or hidden. These
roam with your browser profile like every other setting.

### Reading

- A single **Topic tools** menu groups thread view, quiet replies, pinning and the original-post shortcut.
  **Key replies** links to the accepted solution and staff posts discovered so far, with an explicit
  partial-coverage note in long topics. The menu also fits beside the progress control on narrow screens.
- **Bookmark collections** let you create, rename and filter local collections on your own bookmark
  page, file a bookmark in several collections, and preview its saved reply. A post's bookmark menu
  also lists your collections, so a bookmark can be filed or created right where it is made.
  Collection browsing can continue into older bookmark pages. Your native bookmarks and reminders
  keep working as usual.
- Notification titles show two lines and expand on keyboard focus. Menu tabs have visible labels
  and unread counts; native notification ordering is preserved.
- Topic lists mark solved, busy, closed and long-dormant threads
- Replies over two years old that recommend replaced APIs carry a quiet caution
- Thread view indents replies by depth, keeping chronological order so permalinks still work
- Quiet replies folds runs of "thanks", "+1" and "bump" into one line you can expand — never the
  opening post, an accepted answer, a reply someone answered, or anything with code
- Pin the opening post keeps it in a column beside the replies, scrolling on its own — off by
  default, on windows 1280px and wider
- **Original post** jumps to the opening post and changes to **Back #…** to return to the reply
  you were reading. Works from deep links and narrow windows, even when the opening post is not loaded.
- Gated categories say so before you write the post, not at submit time
- Group chips — every group a member belongs to, with flair — on profiles, user cards and bylines
- Long "liked this" lists fold to twelve faces behind a `+N others` toggle
- Asset previews turn `rbxassetid://` references and catalog links into real links, with a
  thumbnail fetched only when you hover one
- Topic previews: hovering a link to another thread shows its title, whether it was solved and how
  old it is, from the same request DFP already makes to open a topic
- Creator Docs links get the hover card that API names in code already have. Reference pages
  (classes, datatypes, enums, libraries, globals) come from the bundled index with no request; a
  guide or tutorial page's title is read once, on hover, through the service worker — see Scope
- Chart theming repaints Discourse's own charts to match the theme
- Profile layout rebuilds the profile hero, stats and activity pages, and shows Message as unavailable, with the reason, on profiles you cannot message

### Writing

- Similar topics surface as you type a title, so duplicates get caught. The forum now shows its own
  list for this (since its move to Discourse 2026.7.4); DevForum Plus draws its list only when the
  forum does not
- A local draft vault survives a closed tab or a crash
- A Luau code-block button that tags the fence correctly (markdown editor; the rich-text editor has
  its own code blocks)
- Automatic Luau paste fencing
- Paste as written: markdown, and anything copied from a code editor, goes in exactly as it was
  copied. Since its move to Discourse 2026.7.4 the forum converts such a paste and puts a backslash
  before every `*`, `[` and `#` in it; rich text copied from a page is still converted, as before
  (markdown editor only)
- Duplicate suggestions, local draft backup, automatic fencing, paste as written and toolbar
  helpers each have their own switch under Writing in settings.

### Design

Six themes — `dark`, `dim`, `black` (OLED), `light`, `roblox`, `off` — times three densities times
three corner radii, plus `auto` to follow your system theme. `roblox` matches the Creator Hub: it keeps
every DevForum Plus layout and takes the colours, type, corners and shadows of Roblox's Foundation
design system as create.roblox.com renders them. Features are grouped and searchable in settings.
If a feature exceeds its work budget on three visits, settings explains the performance pause,
shows the last recorded time, duration and extension version, and offers **Try again** for that
feature. Reload forum tabs after retrying. Older pause records explicitly show that these details
were not recorded.
Every colour derives from one OKLCH ramp (`roblox` pins Foundation's measured values over it), and
**every contrast and separation pair is asserted at build time**, pinned ones included — over a
thousand at the last generation; the exact count is written into the header of
[`tokens.generated.css`](src/styles/tokens.generated.css) each time it is built. A regression fails
the build rather than shipping.

---

## Install

Requires **Node ≥ 20.11** (`import.meta.dirname`; 20.9 fails with a confusing `paths[0]` error).
A `.nvmrc` is checked in.

```bash
nvm use && npm install && npm run build
```

Then load it:

### From a release

Download `DevForumPlus-Chrome.zip` or `DevForumPlus-Firefox.zip` from the
[latest release](../../releases/latest) and extract it. The asset names never change, so
**updating is: extract over the same folder, then press reload in the browser.** Keep the folder
path stable — Chrome derives the extension id from it, and a new folder is a new extension, which
resets settings, drafts and the topic cache.

### From source

**Chromium** — open `chrome://extensions` (or `brave://extensions`), enable **Developer mode**,
**Load unpacked**, select `.output/chrome-mv3`.

**Firefox** — run `npx wxt build -b firefox`, open `about:debugging` → **This Firefox** →
**Load Temporary Add-on…**, select `.output/firefox-mv3/manifest.json`. Firefox 128 is the floor:
`world: "MAIN"` content scripts landed there, and without one the extension cannot reach
Discourse's module loader at all. Firefox also treats host permissions as opt-in, so grant access
to devforum.roblox.com when prompted or nothing runs (create.roblox.com is asked for too; it only
feeds the Creator Docs hover cards, and everything else works without it).

Then open <https://devforum.roblox.com>.

The toolbar popup reports which boot rung engaged — the first thing to check if something looks off.

| Command           | What it does                                                     |
| ----------------- | ---------------------------------------------------------------- |
| `npm run build`   | Tokens → style checks → both targets to `.output/` → gzip budgets |
| `npm run dev`     | WXT dev server with hot reload                                   |
| `npm run check`   | Typecheck, style guardrails, unit tests                          |
| `npm run tokens`  | Regenerate colours; **fails the build** on a contrast regression |
| `npm run harness` | Build `.output/harness.html`, the visual regression page         |

---

## How it works

**It integrates with Discourse rather than scraping it.** DevForum runs Discourse `2026.7.4`
(it was `3.5.0.beta3-dev` until late 2026) and exposes `withPluginApi`, so DFP registers like a
theme component — value transformers, Glimmer outlets, `decorateCookedElement`. The forum updates
without notice, and an update can move markup, payloads and the boot sequence at once: the 2026
move renamed core's initializers, turned `accepted_answer` into a list and redrew the category
title, the solved panel and the code block. `tests/unit/boot.test.ts` holds the boot against that
bundle's shape; the popup's rung is the first thing to read after the forum changes.

**The site's CSP (`script-src 'nonce-…' 'strict-dynamic'`) forces two content scripts.** An
isolated script cannot inject one into this page, so `main-world.content.ts` reaches Discourse's
module loader with no `chrome.*` access, and `isolated.content.ts` owns `chrome.*` and stamps
`<html>` before first paint. They talk over a `MessageChannel`; the isolated side treats the main
world as untrusted. There is no `style-src`, which is why the visual layer survives even if the JS
integration breaks.

**Boot self-heals** across three rungs — trapping `window.define` and filing an instance
initializer before the app boots, polling for the plugin API after it, and finally CSS-only. A
watchdog verifies rung 1 actually ran rather than assuming it did. On rung 1 the modules install
inside that initializer, with settings asked for at `document_start`, so the first list rendered
already carries its solved, stale and busy marks.

**Failures are contained.** Every module install is wrapped and budgeted; one that runs over budget
three routes running disables itself and says so in the popup. Nothing throws into Discourse.

The highest-leverage file is [`base.css`](src/styles/base.css), which retargets Discourse's own
custom properties at DFP tokens — one assignment restyles hundreds of rules across stylesheets we
never wrote a selector for. DFP's CSS is deliberately **unlayered**: Discourse's is too, and an
`@layer` always loses to unlayered rules regardless of specificity. `npm run check:styles` enforces
that, quarantines `!important`, and caps it.

---

## Scope

No forum action is ever automated — no auto-like, reply, flag or vote, not behind a flag. Nothing
is scraped into an external index. No analytics, no telemetry. Consent and age-verification scripts
are never blocked, even optionally.

The palette's recent-topics list keeps the last twelve topics this browser opened, in
`chrome.storage.local` on this device only, never sent anywhere,
and cleared the moment the `recent-topics` module — or the palette, or DevForum Plus itself — is
switched off.

The palette makes three kinds of forum request, all to the forum itself with your own session:
`/site.json` once for the category list, `/search.json` for topic suggestions, and
`/u/search/users.json` for members — the lookup the forum's own `@mention` box uses, needed
because `/search.json` returns no members for a username. The member request is sent only when
the query — search filters and any other word containing a colon aside — is a single word of two
or more username characters, or `@name`; two or more plain words never trigger it.
Avatars load from the forum, or over https from wherever the forum says they are hosted, without
a referrer.

The Original post shortcut remembers one topic/reply return point in the current tab's session
storage after you use it. Returning to the reply or leaving the topic clears it. The optional
warm cache keeps up to twenty topic responses in the forum's local IndexedDB and only reuses
responses less than ninety seconds old. Its switch disables both disk reads and writes; filtered
topic requests bypass the cache.

Bookmark collection names and memberships stay in extension-local storage, separated by forum
account. They do not sync between browsers. Disabling collections removes the controls but retains
your labels; deleting a collection does not delete any native bookmarks. The extension reads the
signed-in session and bookmark pages only while this feature is enabled, on your own bookmark page
and when you open a post's bookmark menu, where it looks up that bookmark to show its collections.
Reply previews use the forum's own read-only post endpoint and rebuild a limited set of safe content
elements. Embedded media does not load in previews; images are offered as links.

Performance recovery stores counts and the last slow-run timestamp, duration, extension version
and measurement window locally. It stores no post content or topic address. Retrying one feature
clears only that feature's performance record; resetting all strikes clears all performance records.

`host_permissions` is two origins, and the second is narrow. `https://devforum.roblox.com/*` is
where everything runs. `https://create.roblox.com/*` exists for one feature: a Creator Docs link in a
post gets a hover card naming the page, and that page sends no CORS headers, so only the service
worker can read it. The worker fetches nothing but `/docs/…` paths on that origin — the path is
checked against a fixed pattern and the URL rebuilt from a hardcoded origin, so a crafted link in
someone's post cannot point it anywhere else — with `credentials: "omit"`, and only when you hover
the link. No `tabs`, `cookies`, `webRequest`, or `<all_urls>`.

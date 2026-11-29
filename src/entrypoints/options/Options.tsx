import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import { getSettings, resetSettings, setSettings, type SettingsPatch } from "../../core/settings";
import {
  DEFAULT_OFF,
  COMPOSER_FEATURES,
  DENSITIES,
  FONT_SCALE_LABELS,
  FONT_SCALES,
  HOMEPAGES,
  MODULE_IDS,
  MOTIONS,
  RADII,
  THEMES,
  WIDTH_NOTE,
  WIDTHS,
  fontScaleLabel,
  isModuleEnabled,
  type DfpSettings,
  type ComposerFeature,
  type ModuleId,
} from "../../core/settings-schema";
import { clearStrikes, readStrikes, readStrikeDetails, type StrikeDetails } from "../../core/bridge/isolated";
import { HOMEPAGE_INFO, HUB_SECTION_LABEL, setHubSectionVisible } from "../../core/homepage";
import { Segmented } from "../shared/Segmented";

// The full settings page. Module state goes through isModuleEnabled, as in the registry.

interface ModuleInfo {
  title: string;
  blurb: string;
  /** Where the feature shows up. */
  where: string;
}

const MODULES: Record<ModuleId, ModuleInfo> = {
  "topic-list-signals": {
    title: "Topic list signals",
    blurb: "Marks solved, busy, closed and long-dormant topics in any list.",
    where: "Topic lists",
  },
  "topic-excerpts": {
    title: "Row excerpts",
    blurb:
      "Shows the first two lines of every topic under its title in any list. The server " +
      "already sends them; this only asks Discourse to render them. Two extra lines per row, " +
      "so it is off until you want it.",
    where: "Topic lists",
  },
  "chart-theme": {
    title: "Chart theming",
    blurb: "Repaints Discourse's own charts to match the rest of the theme.",
    where: "Profiles, admin pages",
  },
  "profile-info": {
    title: "Profile layout",
    blurb: "Rebuilds the profile hero, stats and activity pages, and shows when you can’t message a member, and why.",
    where: "/u/… pages",
  },
  prefetch: {
    title: "Hover prefetch",
    blurb:
      "Fetches a topic while you hover its link, so opening it is instant. " +
      "Replays the real request in the background so your read state still records.",
    where: "Topic lists",
  },
  "warm-cache": {
    title: "Warm cache",
    blurb: "Keeps recently-read topic bodies on disk so a revisit paints immediately.",
    where: "Topics",
  },
  "code-intel": {
    title: "Luau code intelligence",
    blurb:
      "Re-highlights Luau properly, marks deprecated APIs with their replacements, " +
      "and links names to Creator Docs. The forum highlights Luau with the Lua grammar.",
    where: "Any post with code",
  },
  "code-chrome": {
    title: "Code block controls",
    blurb: "Language label, soft-wrap toggle, copy-without-comments, and collapse for long blocks.",
    where: "Any post with code",
  },
  "stale-answer": {
    title: "Stale answer warning",
    blurb:
      "Flags replies over two years old that recommend APIs which have since been replaced. " +
      "Never shown on the opening post.",
    where: "Old topics",
  },
  "category-gate": {
    title: "Category gate notice",
    blurb: "Says you cannot start a topic in a group-restricted category before you write one.",
    where: "Bug Reports, some others",
  },
  "profile-groups": {
    title: "Group chips on profiles",
    blurb:
      "Shows every group a member belongs to, with its flair icon. Discourse lists two and an ellipsis.",
    where: "/u/… pages",
  },
  "card-groups": {
    title: "Group chips on user cards",
    blurb:
      "Adds the same chips to the card behind an avatar, which otherwise shows no groups at all. " +
      "Anything past six folds behind a “+N more”.",
    where: "User card popover",
  },
  "search-signals": {
    title: "Age marks in search results",
    blurb:
      "Flags results two years or older, where the advice is most likely to have been replaced. " +
      "Search is the one place you meet an old answer without any warning.",
    where: "/search",
  },
  "search-results": {
    title: "Search reply previews",
    blurb: "Adds clear result details, convenient filters, and an expandable preview of the matching reply.",
    where: "/search",
  },
  "bookmark-collections": {
    title: "Bookmark collections",
    blurb: "Organizes your existing forum bookmarks into personal collections with saved-reply previews, and files a post from its bookmark menu. Collection labels stay in this browser.",
    where: "Your bookmarks and the post bookmark menu",
  },
  facepile: {
    title: "Fold long like lists",
    blurb:
      "Shows twelve faces and a “+N others” toggle when you expand who liked a post, instead of dropping all of them into the page. " +
      "Nobody is hidden — one click brings the rest back.",
    where: "Topics",
  },
  "post-groups": {
    title: "Group chip in post bylines",
    blurb:
      "Names the flair group next to the poster instead of leaving it as an unlabelled badge on the avatar. " +
      "One group only — a post carries no more than that, and fetching the rest would cost a request per author.",
    where: "Topics",
  },
  "thread-view": {
    title: "Thread view",
    blurb:
      "Adds a toggle that indents replies by depth so a long argument is followable. " +
      "Keeps chronological order, so permalinks and find-in-page still work.",
    where: "Topic timeline",
  },
  "quiet-replies": {
    title: "Quiet replies",
    blurb:
      "Adds a toggle that folds runs of replies carrying no information — \"thanks\", \"+1\", \"bump\" — " +
      "into one line you can expand. Never folds the opening post, an accepted answer, a reply " +
      "someone answered, or anything containing code.",
    where: "Topic timeline",
  },
  "timeline-marks": {
    title: "Timeline marks and key replies",
    blurb:
      "Marks the accepted answer and staff replies found so far on the topic timeline, " +
      "and lists them under Key replies in the Topic tools menu. Each link jumps to its post; " +
      "long topics show when coverage is partial.",
    where: "Topics",
  },
  "post-numbers": {
    title: "Post numbers in bylines",
    blurb:
      "Shows each post's number (#42) before its date, inside the permalink, so a reference " +
      "like \"see #42\" can be matched while scrolling.",
    where: "Topics",
  },
  "asset-preview": {
    title: "Asset previews",
    blurb:
      "Turns rbxassetid:// references and Roblox catalog, game, group and profile links into " +
      "real links, with a card on hover: the asset's picture, name and kind, or a group's or " +
      "user's icon, name and size. Everything is fetched only when you point at one, from page " +
      "context, with no cookies attached.",
    where: "Any post referencing an asset",
  },
  "topic-preview": {
    title: "Topic previews",
    blurb:
      "Hovering a link to another thread shows its category, title, whether it was solved, and " +
      "how old it is — so a six-year-old answer is obvious before you click. Uses the same " +
      "request DFP already makes to open a topic, plus one category-table request per visit, " +
      "and never contacts anything but the forum.",
    where: "Any post linking a thread",
  },
  "docs-links": {
    title: "Creator Docs links",
    blurb:
      "Gives a Creator Docs link in a post the same hover card the API names inside code " +
      "blocks already get. Reference pages come from the docs index that ships with the " +
      "extension; other docs pages are looked up on hover.",
    where: "Any post linking the docs",
  },
  "op-pin": {
    title: "Pin the opening post",
    blurb:
      "Adds a toggle that keeps the opening post in a column beside the replies, " +
      "scrolling on its own. Off by default; windows 1280px and wider, on topics with a few replies.",
    where: "Topic timeline",
  },
  "original-post": {
    title: "Original post shortcut",
    blurb: "Jump to the opening post and return to the reply you were reading.",
    where: "Topic timeline",
  },
  composer: {
    title: "Composer tools",
    blurb:
      "Choose which writing helpers you want below. Turning this off pauses all four, " +
      "and keeps your individual choices for next time.",
    where: "Composer",
  },
  "command-palette": {
    title: "Command palette",
    blurb:
      "Ctrl+K / ⌘K (or the button beside the header search icon) opens instant search over " +
      "topics, members and categories (start with @ for members only), filter chips for " +
      "Discourse's search syntax, and DevForum Plus " +
      "commands — theme, density, width, thread view, settings. Selections route in-app rather " +
      "than reloading the page. While the composer's editor has focus the chord yields to " +
      "Discourse's own insert-link shortcut; the header button still opens the palette.",
    where: "Everywhere — Ctrl+K / ⌘K, or the button beside the header search icon",
  },
  "recent-topics": {
    title: "Recent topics in the palette",
    blurb:
      "Remembers the last twelve topics this browser opened and lists them when the palette " +
      "opens, before you type. Stored on this device only, never sent anywhere; switching this " +
      "off clears the list.",
    where: "Ctrl+K palette, before typing",
  },
  "home-categories": {
    title: "Homepage category order",
    blurb:
      "Lists the homepage's categories in your order and leaves out the ones you hid, on the Classic " +
      "and Compact layouts. Arrange them from Customize on the homepage; Feed and Hub follow the same " +
      "order on their own.",
    where: "Homepage and /categories",
  },
};

const FEATURE_GROUPS = ["Reading", "Writing", "Code", "Search", "Appearance", "Performance"] as const;
type FeatureGroup = (typeof FEATURE_GROUPS)[number];
const MODULE_GROUP: Record<ModuleId, FeatureGroup> = {
  "topic-list-signals": "Reading",
  "topic-excerpts": "Reading",
  "chart-theme": "Appearance",
  "profile-info": "Appearance",
  prefetch: "Performance",
  "warm-cache": "Performance",
  "code-intel": "Code",
  "code-chrome": "Code",
  "stale-answer": "Code",
  "category-gate": "Writing",
  "thread-view": "Reading",
  "op-pin": "Reading",
  "original-post": "Reading",
  "quiet-replies": "Reading",
  "timeline-marks": "Reading",
  "post-numbers": "Reading",
  "asset-preview": "Reading",
  "topic-preview": "Reading",
  "docs-links": "Code",
  "profile-groups": "Appearance",
  "card-groups": "Appearance",
  "post-groups": "Appearance",
  facepile: "Reading",
  "search-signals": "Search",
  "search-results": "Search",
  "bookmark-collections": "Reading",
  composer: "Writing",
  "command-palette": "Search",
  "recent-topics": "Search",
  "home-categories": "Reading",
};

const COMPOSER_OPTIONS: Record<ComposerFeature, { title: string; blurb: string }> = {
  duplicateSuggestions: {
    title: "Duplicate suggestions",
    blurb: "Suggests existing topics as you type a new topic title, whenever the forum is not already showing its own list.",
  },
  localDraftBackup: {
    title: "Local draft backup",
    blurb: "Keeps unsent drafts on this device and offers to restore them. Turning this off keeps existing backups.",
  },
  autoFenceLuau: {
    title: "Automatic Luau paste formatting",
    blurb: "Wraps pasted Luau in a code block, with an undo action.",
  },
  pasteAsWritten: {
    title: "Paste as written",
    blurb: "Pastes markdown, and anything copied from a code editor, exactly as it was copied. Without this the forum puts a backslash before every symbol.",
  },
  toolbarHelpers: {
    title: "Toolbar helpers",
    blurb: "Adds an Insert Luau button to the toolbar, next to the code button.",
  },
};

/** A homepage option, labelled by its title alone and described by its sentence. */
function HomeOption(props: {
  id: string;
  title: string;
  blurb?: string;
  checked: boolean;
  onToggle: (on: boolean) => void;
}): JSX.Element {
  return (
    <label class="mod__row">
      <input
        type="checkbox"
        checked={props.checked}
        aria-labelledby={`home-${props.id}`}
        aria-describedby={props.blurb ? `home-description-${props.id}` : undefined}
        onChange={(event) => props.onToggle(event.currentTarget.checked)}
      />
      <span class="mod__text">
        <span class="mod__title" id={`home-${props.id}`}>{props.title}</span>
        {props.blurb && <span class="mod__blurb" id={`home-description-${props.id}`}>{props.blurb}</span>}
      </span>
    </label>
  );
}

/** Match every search word across names, descriptions and where a feature appears. */
export function findFeatures(query: string): ModuleId[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return MODULE_IDS.filter((id) => {
    const info = MODULES[id];
    const extras = id === "composer"
      ? Object.values(COMPOSER_OPTIONS).map((option) => `${option.title} ${option.blurb}`).join(" ")
      : "";
    const text = `${info.title} ${info.blurb} ${info.where} ${MODULE_GROUP[id]} ${extras}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function Options(): JSX.Element {
  const [settings, setLocal] = useState<DfpSettings | null>(null);
  const [strikes, setStrikeState] = useState<Partial<Record<ModuleId, number>>>({});
  const [strikeDetails, setStrikeDetails] = useState<StrikeDetails>({});
  const [retrying, setRetrying] = useState<ModuleId | "all" | null>(null);
  const [query, setQuery] = useState("");
  const [feedback, setFeedback] = useState("");
  const [saveError, setSaveError] = useState(false);
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const pendingSaves = useRef(0);

  useEffect(() => {
    void getSettings().then(setLocal);
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void Promise.all([readStrikes(), readStrikeDetails()]).then(([counts, details]) => {
        if (current !== generation) return;
        setStrikeState(counts);
        setStrikeDetails(details);
      });
    };
    refresh();
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && (changes.moduleStrikes || changes.moduleStrikeDetails)) refresh();
    };
    chrome.storage.onChanged.addListener(changed);
    return () => { generation++; chrome.storage.onChanged.removeListener(changed); };
  }, []);

  const retryFeature = async (id?: ModuleId) => {
    setRetrying(id ?? "all");
    setSaveError(false);
    try {
      await clearStrikes(id);
      const [counts, details] = await Promise.all([readStrikes(), readStrikeDetails()]);
      setStrikeState(counts);
      setStrikeDetails(details);
      setReloadNeeded(true);
      setFeedback("Performance pause cleared. Reload your forum tabs to try again.");
    } catch {
      setSaveError(true);
      setFeedback("Could not clear the performance pause. Try again.");
    } finally { setRetrying(null); }
  };

  const save = async (write: () => Promise<DfpSettings>, needsReload: boolean) => {
    pendingSaves.current++;
    setSaveError(false);
    setFeedback("Saving…");
    try {
      const next = await write();
      setLocal(next);
      setSaveError(false);
      if (needsReload) setReloadNeeded(true);
      setFeedback("Saved.");
    } catch {
      setSaveError(true);
      setFeedback("Could not save. Try changing the setting again.");
    } finally {
      pendingSaves.current--;
      if (pendingSaves.current > 0) setFeedback("Saving…");
    }
  };

  const update = (patch: SettingsPatch) => {
    const needsReload = Object.keys(patch.modules ?? {}).some((id) => id !== "composer");
    return save(() => setSettings(patch), needsReload);
  };

  const toggleModule = (id: ModuleId, on: boolean) => {
    if (!settings) return;
    void update({ modules: { [id]: on } });
  };

  if (!settings) {
    return (
      <main class="opt">
        <div class="skeleton-page" aria-busy="true" aria-label="Loading settings" />
      </main>
    );
  }

  const disabledCount = MODULE_IDS.filter((id) => !isModuleEnabled(settings, id)).length;
  const pausedCount = MODULE_IDS.filter((id) => isModuleEnabled(settings, id) && (strikes[id] ?? 0) >= 3).length;
  const visibleFeatures = findFeatures(query);

  return (
    <main class="opt">
      <header class="opt__head">
        <h1>DevForum Plus</h1>
        <p class="opt__sub">
          Make the forum work the way you do. Appearance, homepage and composer choices apply at once.
          Reload your forum tab after changing other features.
        </p>
      </header>

      <section class="opt__section">
        <h2>Appearance</h2>
        <p class="opt__note">
          Applies immediately in any open forum tab.
        </p>
        <div class="opt__controls">
          <Segmented
            label="Theme"
            options={THEMES}
            value={settings.theme}
            onPick={(theme) => void update({ theme })}
          />
          <Segmented
            label="Density"
            options={DENSITIES}
            value={settings.density}
            onPick={(density) => void update({ density })}
          />
          <Segmented
            label="Corners"
            options={RADII}
            value={settings.radius}
            onPick={(radius) => void update({ radius })}
          />
          <Segmented
            label="Width"
            options={WIDTHS}
            value={settings.width}
            onPick={(width) => void update({ width })}
            describe={(width) => WIDTH_NOTE[width]}
          />
          <Segmented
            label="Motion"
            options={MOTIONS}
            value={settings.motion}
            onPick={(motion) => void update({ motion })}
          />
          <Segmented
            label="Text size"
            options={FONT_SCALE_LABELS}
            value={fontScaleLabel(settings.fontScale)}
            onPick={(label) => void update({ fontScale: FONT_SCALES[label] })}
            describe={(label) => `${Math.round(FONT_SCALES[label] * 100)}%`}
          />
        </div>
      </section>

      <section class="opt__section" aria-labelledby="homepage-heading">
        <h2 id="homepage-heading">Homepage</h2>
        <p class="opt__note">
          What devforum.roblox.com shows at its front page. Applies immediately in any open forum tab.
        </p>
        {/* Radios with a sentence each, since a bare "hub" says nothing. */}
        <fieldset class="opt__fieldset">
          <legend>Layout</legend>
          <ul class="mods">
            {HOMEPAGES.map((layout) => {
              const info = HOMEPAGE_INFO[layout];
              const active = settings.homepage === layout;
              return (
                <li class="mod" key={layout}>
                  <label class="mod__row">
                    <input
                      type="radio"
                      name="homepage"
                      value={layout}
                      checked={active}
                      aria-labelledby={`homepage-${layout}`}
                      aria-describedby={`homepage-description-${layout}`}
                      onChange={() => void update({ homepage: layout })}
                    />
                    <span class="mod__text">
                      <span class="mod__title" id={`homepage-${layout}`}>{info.label}</span>
                      <span class="mod__blurb" id={`homepage-description-${layout}`}>{info.note}</span>
                    </span>
                  </label>
                  {active && layout === "compact" && (
                    <fieldset class="mod__options">
                      <legend>Compact options</legend>
                      <HomeOption
                        id="compact-subcategories"
                        title="Show subcategories"
                        blurb="One line of links under each category's description."
                        checked={settings.homeCompactSubcategories}
                        onToggle={(on) => void update({ homeCompactSubcategories: on })}
                      />
                    </fieldset>
                  )}
                  {active && layout === "feed" && (
                    <fieldset class="mod__options">
                      <legend>Feed options</legend>
                      <HomeOption
                        id="feed-excerpts"
                        title="Show excerpts"
                        blurb="The first two lines of each topic under its title."
                        checked={settings.homeFeedExcerpts}
                        onToggle={(on) => void update({ homeFeedExcerpts: on })}
                      />
                      <p class="opt__note">The category you filter by is remembered for your next visit.</p>
                    </fieldset>
                  )}
                  {active && layout === "hub" && (
                    <fieldset class="mod__options">
                      <legend>Hub sections</legend>
                      {settings.homeHubSections.map((section) => (
                        <HomeOption
                          key={section.id}
                          id={`hub-${section.id}`}
                          title={HUB_SECTION_LABEL[section.id]}
                          checked={section.visible}
                          onToggle={(on) =>
                            void update({
                              homeHubSections: setHubSectionVisible(settings.homeHubSections, section.id, on),
                            })
                          }
                        />
                      ))}
                      <p class="opt__note">Reorder the sections from Customize on the homepage.</p>
                    </fieldset>
                  )}
                </li>
              );
            })}
          </ul>
        </fieldset>
        <h3 class="opt__subhead">Categories</h3>
        <p class="opt__note">
          Reorder and hide categories from Customize on the homepage. Your order applies to every layout.
          {settings.homeCategoryOrder.length === 0 && " The forum's own order is in use."}
        </p>
        <div class="opt__actions">
          <button
            class="opt__btn"
            disabled={settings.homeCategoryOrder.length === 0}
            onClick={() => void update({ homeCategoryOrder: [] })}
          >
            Reset category order
          </button>
          {settings.homeHiddenCategories.length > 0 && (
            <button class="opt__btn" onClick={() => void update({ homeHiddenCategories: [] })}>
              {settings.homeHiddenCategories.length === 1
                ? "Show 1 hidden category"
                : `Show ${settings.homeHiddenCategories.length} hidden categories`}
            </button>
          )}
        </div>
      </section>

      <section class="opt__section">
        <h2>Features</h2>
        <p class="opt__note">
          {disabledCount === 0
            ? `All ${MODULE_IDS.length} features are enabled.`
            : `${disabledCount} of ${MODULE_IDS.length} off.`}
          {pausedCount > 0 && ` ${pausedCount} paused for performance.`}
        </p>
        <div class="opt__search">
          <label for="feature-search">Find a feature</label>
          <input
            id="feature-search"
            type="search"
            value={query}
            placeholder="Search names and descriptions"
            onInput={(event) => setQuery(event.currentTarget.value)}
            aria-describedby="feature-search-results"
          />
          <p id="feature-search-results" class="opt__note" role="status">
            {query.trim() ? `${visibleFeatures.length} matching ${visibleFeatures.length === 1 ? "feature" : "features"}.` : "Browse by what you want to do."}
          </p>
        </div>

        {FEATURE_GROUPS.map((group) => {
          const ids = visibleFeatures.filter((id) => MODULE_GROUP[id] === group);
          if (!ids.length) return null;
          return (
            <section class="opt__feature-group" key={group} aria-labelledby={`group-${group.toLowerCase()}`}>
              <h3 id={`group-${group.toLowerCase()}`}>{group}</h3>
              <ul class="mods">
                {ids.map((id) => {
                  const info = MODULES[id];
                  const on = isModuleEnabled(settings, id);
                  const struck = strikes[id] ?? 0;
                  return (
                    <li class="mod" key={id}>
                      <label class="mod__row">
                        <input
                          type="checkbox"
                          checked={on}
                          aria-labelledby={`feature-${id}`}
                          aria-describedby={`description-${id}`}
                          onChange={(e) =>
                            toggleModule(id, (e.currentTarget as HTMLInputElement).checked)
                          }
                        />
                        <span class="mod__text">
                          <span class="mod__title">
                            <span id={`feature-${id}`}>{info.title}</span>
                            <span class="mod__where">{info.where}</span>
                            {DEFAULT_OFF.has(id) && (
                              <span class="mod__where">off by default</span>
                            )}
                            {struck > 0 && (
                              <span class="mod__strike" title={`${struck} slow routes recorded`}>
                                {struck >= 3 ? "paused for performance" : `${struck}/3 slow`}
                              </span>
                            )}
                          </span>
                          <span class="mod__blurb" id={`description-${id}`}>{info.blurb}</span>
                        </span>
                      </label>
                      {struck > 0 && (
                        <div class="mod__recovery">
                          <p>{struck >= 3
                            ? `Paused after repeated slow work to keep the forum responsive. ${on ? "Your enabled preference is saved." : "Turn this feature on after clearing the pause."}`
                            : "This feature exceeded its processing limit. A clean visit clears the warning."}</p>
                          <p class="opt__note">{strikeDetails[id]
                            ? `Last recorded ${new Date(strikeDetails[id]!.at).toLocaleString()} · v${strikeDetails[id]!.version} · ${Math.round(strikeDetails[id]!.ms)} ms${strikeDetails[id]!.windowMs ? ` within ${strikeDetails[id]!.windowMs! / 1000} second(s)` : " during one visit"}.`
                            : "An earlier version saved this warning without a date or measurement."}</p>
                          <button class="opt__btn" disabled={retrying !== null}
                            aria-label={`${struck >= 3 ? "Try again" : "Clear warning"}: ${info.title}`}
                            onClick={() => void retryFeature(id)}>
                            {retrying === id ? "Clearing…" : struck >= 3 ? "Try again" : "Clear warning"}
                          </button>
                          <span class="opt__note"> Reload your forum tabs after retrying.</span>
                        </div>
                      )}
                      {id === "composer" && (
                        <fieldset class="mod__options" disabled={!on}>
                          <legend>Composer choices</legend>
                          <p class="opt__note">{on ? "Changes apply immediately." : "Turn on Composer tools to change these choices."}</p>
                          {COMPOSER_FEATURES.map((feature) => (
                            <label class="mod__row" key={feature}>
                              <input
                                type="checkbox"
                                checked={settings.composer[feature]}
                                aria-labelledby={`composer-${feature}`}
                                aria-describedby={`composer-description-${feature}`}
                                onChange={(event) => void update({ composer: { [feature]: event.currentTarget.checked } })}
                              />
                              <span class="mod__text">
                                <span class="mod__title" id={`composer-${feature}`}>{COMPOSER_OPTIONS[feature].title}</span>
                                <span class="mod__blurb" id={`composer-description-${feature}`}>{COMPOSER_OPTIONS[feature].blurb}</span>
                              </span>
                            </label>
                          ))}
                        </fieldset>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {visibleFeatures.length === 0 && (
          <div class="opt__empty">
            <p>No features match “{query.trim()}”. Try a shorter search.</p>
            <button class="opt__btn" onClick={() => setQuery("")}>Clear search</button>
          </div>
        )}

        {Object.values(strikes).some((n) => (n ?? 0) > 0) && (
          <button
            class="opt__btn"
            disabled={retrying !== null}
            onClick={() => void retryFeature()}
          >
            Reset performance strikes
          </button>
        )}
      </section>

      <section class="opt__section">
        <h2>Reset</h2>
        <p class="opt__note">
          Puts every setting back to its default, including the theme and the feature list.
        </p>
        <button
          class="opt__btn opt__btn--danger"
          onClick={() => {
            void save(resetSettings, true);
          }}
        >
          Reset all settings
        </button>
        <p class="opt__note">
          How DFP attached on the current page, and how long each feature is taking, is in
          the toolbar popup.
        </p>
      </section>
      <div class="opt__feedback" data-visible={feedback ? "1" : "0"} data-error={saveError ? "1" : "0"} role="status" aria-live="polite" aria-atomic="true">
        {feedback}
        {reloadNeeded && !saveError && feedback === "Saved." && " Reload your forum tab to apply feature changes."}
      </div>
    </main>
  );
}

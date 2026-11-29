import {
  DEFAULT_SETTINGS,
  TRIM_RULESETS,
  normalizeSettings,
  type DfpSettings,
} from "../core/settings-schema";
import { createStrikeWriter } from "../core/strike-writer";

// The service worker: strike writes, default settings, network trimming and docs metadata.

/** Turns on the trimming rulesets the settings enable; none by default. */
async function syncTrimRulesets(settings: DfpSettings): Promise<void> {
  try {
    const enable: string[] = [];
    const disable: string[] = [];
    for (const id of TRIM_RULESETS) {
      (settings.trimNetwork[id] === true ? enable : disable).push(id);
    }
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: enable,
      disableRulesetIds: disable,
    });
  } catch {
    // Older Chromium or a bad ruleset: trimming just stays off.
  }
}


// Creator Docs metadata, fetched here since create.roblox.com sends no CORS headers.
// The path comes from a forum post, so only this shape is fetched, on a fixed origin.
const DOCS_PATH = /^\/(?:[a-z]{2}-[a-z]{2}\/)?docs\/[\w/-]{1,200}$/;

/** Lives as long as the worker, which restarts often. */
const docsMeta = new Map<string, { title: string; description: string } | null>();

async function fetchDocsMeta(path: string) {
  if (!DOCS_PATH.test(path)) return null;
  const hit = docsMeta.get(path);
  if (hit !== undefined) return hit;

  let meta: { title: string; description: string } | null = null;
  try {
    const res = await fetch(`https://create.roblox.com${path}`, { credentials: "omit" });
    if (res.ok) {
      // Workers have no DOMParser, so the meta tags are read with regex.
      const html = (await res.text()).slice(0, 60_000);
      const pick = (prop: string) =>
        new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']`, "i")
          .exec(html)?.[1] ??
        new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, "i")
          .exec(html)?.[1] ??
        "";
      const title = pick("og:title") || /<title[^>]*>([^<]{1,300})</i.exec(html)?.[1] || "";
      const description = pick("og:description") || pick("description");
      if (title) {
        meta = { title: cleanTitle(decodeEntities(title)), description: decodeEntities(description) };
      }
    }
  } catch {
    // Offline, blocked or changed markup: no card.
  }

  if (docsMeta.size > 64) docsMeta.delete(docsMeta.keys().next().value as string);
  docsMeta.set(path, meta);
  return meta;
}

/** Drops the " | Documentation - Roblox Creator Hub" suffix from docs titles. */
function cleanTitle(t: string): string {
  return t.replace(/\s*[|–-]\s*(Documentation\s*[|–-]\s*)?Roblox Creator Hub\s*$/i, "").trim() || t;
}

/** The five XML entities, which is all a meta attribute can legally carry. */
function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

export default defineBackground(() => {
  const writeStrikes = createStrikeWriter(chrome.storage.local, () => chrome.runtime.getManifest().version);

  // Returning true keeps the channel open for the async reply.
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg?.type === "dfp:strikes") {
      if (sender.id !== chrome.runtime.id) {
        respond({ ok: false, error: "Unrecognized performance update sender." });
        return undefined;
      }
      void writeStrikes(msg).then(respond);
      return true;
    }
    if (!msg || msg.type !== "dfp:docs-page" || typeof msg.path !== "string") return undefined;
    void fetchDocsMeta(msg.path).then(respond);
    return true;
  });

  // Run on every worker start, since access is per session; `?.` as Firefox lacks it.
  chrome.storage.session
    .setAccessLevel?.({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" })
    ?.catch(() => {
      // Older Chromium, or already set. Diagnostics degrade to unavailable.
    });

  void chrome.storage.sync.get("settings").then((stored) =>
    syncTrimRulesets(normalizeSettings(stored["settings"])),
  );

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync" || !changes["settings"]) return;
    void syncTrimRulesets(normalizeSettings(changes["settings"].newValue));
  });

  // Content scripts can't call openOptionsPage, so the onboarding card asks by message.
  chrome.runtime.onMessage.addListener((msg: unknown) => {
    if (
      typeof msg === "object" &&
      msg !== null &&
      (msg as { t?: unknown }).t === "dfp:open-options"
    ) {
      void chrome.runtime.openOptionsPage().catch(() => {});
    }
    // No async reply, so don't hold the channel open.
    return false;
  });

  chrome.runtime.onInstalled.addListener(async (details) => {
    const stored = await chrome.storage.sync.get("settings");
    if (stored["settings"] === undefined) {
      await chrome.storage.sync.set({ settings: DEFAULT_SETTINGS });
    } else {
      // Re-normalize on update so a schema change can't strand old settings.
      await chrome.storage.sync.set({
        settings: normalizeSettings(stored["settings"]),
      });
    }

    if (details.reason === "install") {
      // Strike counters are meaningless across a fresh install.
      await writeStrikes({ type: "dfp:strikes", action: "clear" });
    }
  });
});

import { useEffect, useState } from "preact/hooks";
import type { JSX } from "preact";
import { getSettings, resetSettings, setSettings } from "../../core/settings";
import {
  DENSITIES,
  FONT_SCALE_LABELS,
  FONT_SCALES,
  HOMEPAGES,
  MOTIONS,
  RADII,
  THEMES,
  WIDTH_NOTE,
  WIDTHS,
  fontScaleLabel,
  type DfpSettings,
} from "../../core/settings-schema";
import { clearStrikes, readDiagnostics } from "../../core/bridge/isolated";
import { HOMEPAGE_INFO } from "../../core/homepage";
import type { BootRung, Diagnostics } from "../../core/bridge/protocol";
import type { ModuleStatus } from "../../core/registry";
import { Segmented } from "../shared/Segmented";

/** A stopped module's status, in a word a user would understand. */
const STATUS_LABEL: Record<Exclude<ModuleStatus, "installed">, string> = {
  "disabled-by-user": "off",
  "auto-disabled": "paused",
  failed: "failed",
  unavailable: "unavailable",
};

/** Each boot path, in plain words. */
const RUNG_INFO: Record<BootRung, { label: string; tone: string; note: string }> = {
  "pre-boot": {
    label: "Full",
    tone: "good",
    note: "Hooked in before the forum rendered. Everything is active from the first frame.",
  },
  "post-boot": {
    label: "Recovered",
    tone: "warn",
    note: "The early hook did not fire, so DFP attached after the page loaded. Features work from the first navigation; the very first list you saw was unmodified.",
  },
  "css-only": {
    label: "Styles only",
    tone: "bad",
    note: "Could not reach Discourse's plugin API — likely a forum update. The redesign still works; interactive features are off.",
  },
};

/** Already in host_permissions; requesting it matters where site access is opt-in. */
const FORUM_ORIGINS = ["https://devforum.roblox.com/*"];

/** Whether DFP may run on the forum; "unknown" when the permissions API fails. */
type HostAccess = "granted" | "missing" | "unknown";

async function hostAccess(): Promise<HostAccess> {
  try {
    return (await chrome.permissions.contains({ origins: FORUM_ORIGINS })) ? "granted" : "missing";
  } catch {
    return "unknown";
  }
}

/** Firefox's manifest has no DNR permission, so the namespace is missing there. */
const canTrimNetwork = typeof chrome.declarativeNetRequest !== "undefined";

export function Popup(): JSX.Element {
  const [settings, setLocal] = useState<DfpSettings | null>(null);
  const [diag, setDiag] = useState<Diagnostics | null>(null);
  const [host, setHost] = useState<HostAccess>("unknown");
  const version = chrome.runtime.getManifest().version;

  useEffect(() => {
    void getSettings().then(setLocal);
    void readDiagnostics().then(setDiag);
    void hostAccess().then(setHost);
  }, []);

  const grantAccess = async () => {
    // Call straight from the click: an await first would spend the user gesture.
    try {
      await chrome.permissions.request({ origins: FORUM_ORIGINS });
    } catch {
      // Declined or blocked; the re-check below says which.
    }
    setHost(await hostAccess());
  };

  const update = async (patch: Partial<DfpSettings>) => {
    // Optimistic, since a storage round trip makes the controls feel broken.
    setLocal((s) => (s ? { ...s, ...patch } : s));
    setLocal(await setSettings(patch));
  };

  if (!settings) return <div class="app" />;

  const rung = diag ? RUNG_INFO[diag.rung] : null;

  return (
    <div class="app">
      <header class="head">
        <span class="title">DevForum Plus</span>
        <span class="version">v{version}</span>
      </header>

      <div class="master">
        <label for="dfp-enabled">Enabled</label>
        <input
          id="dfp-enabled"
          class="switch"
          type="checkbox"
          checked={settings.enabled}
          onChange={(e) => void update({ enabled: e.currentTarget.checked })}
        />
      </div>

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
      <Segmented
        label="Homepage"
        options={HOMEPAGES}
        value={settings.homepage}
        onPick={(homepage) => void update({ homepage })}
        describe={(homepage) => HOMEPAGE_INFO[homepage].note}
      />

      {canTrimNetwork && (
        <div class="master">
          <label for="dfp-trim-footer">
            Trim Roblox footer script
            <span class="hint">Blocks a decorative bundle. Never touches consent or age checks.</span>
          </label>
          <input
            id="dfp-trim-footer"
            class="switch"
            type="checkbox"
            checked={settings.trimNetwork["lite-footer"] === true}
            onChange={(e) =>
              void update({
                trimNetwork: {
                  ...settings.trimNetwork,
                  "lite-footer": e.currentTarget.checked,
                },
              })
            }
          />
        </div>
      )}

      <section class="diag">
        <div class="diag-row">
          <span class="label">Integration</span>
          <span class={`pill ${rung ? rung.tone : host === "missing" ? "bad" : "idle"}`}>
            {rung ? rung.label : host === "missing" ? "Not allowed" : "No data"}
          </span>
        </div>

        {rung ? (
          <p class="note">{rung.note}</p>
        ) : host === "missing" ? (
          <>
            <p class="note">
              This browser has not let DFP run on devforum.roblox.com yet, so
              nothing loads there. Grant access, then reload any open forum tab.
            </p>
            <button class="btn" onClick={() => void grantAccess()}>
              Grant access
            </button>
          </>
        ) : (
          <p class="note">
            Open a devforum.roblox.com tab and reopen this popup to see how DFP
            attached.
          </p>
        )}

        {diag && (
          <>
            <dl class="diag-row">
              <dt>Plugin API</dt>
              {/* Newer forum builds export no version, so only css-only means unavailable. */}
              <dd class="mono">
                {diag.pluginApiVersion ?? (diag.rung === "css-only" ? "unavailable" : "connected")}
              </dd>
            </dl>
            <dl class="diag-row">
              <dt>Boot time</dt>
              <dd>{diag.bootMs.toFixed(0)} ms</dd>
            </dl>

            {diag.modules.length > 0 && (
              <ul class="modules">
                {/* Work against budget, the same number the registry strikes on. */}
                {diag.modules.map((m) => (
                  <li key={m.id}>
                    <span class="mono">{m.id}</span>
                    <span
                      class={`pill ${
                        m.status === "installed"
                          ? (m.budgetWorkMs ?? m.workMs) > m.budgetMs
                            ? "bad"
                            : m.strikes > 0
                              ? "warn"
                              : "good"
                          : m.status === "failed" || m.status === "auto-disabled"
                            ? "bad"
                            : "idle"
                      }`}
                      title={
                        m.status === "installed" && m.strikes > 0
                          ? `${m.strikes}/3 slow routes running; disables itself at 3`
                          : undefined
                      }
                    >
                      {m.status === "installed"
                        ? `${(m.budgetWorkMs ?? m.workMs).toFixed(0)} / ${m.budgetMs} ms${m.budgetWindowMs ? ` · peak ${m.budgetWindowMs / 1000}s` : ""}`
                        : STATUS_LABEL[m.status]}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {diag.notes.length > 0 && (
              <p class="note mono">{diag.notes.join(" · ")}</p>
            )}
          </>
        )}
      </section>

      <footer class="foot">
        <button
          class="btn btn--row"
          onClick={() => {
            void chrome.runtime.openOptionsPage().catch(() => {});
          }}
        >
          All settings
        </button>
        <button
          class="btn"
          onClick={() => {
            void clearStrikes().then(() => setDiag(null));
          }}
        >
          Re-enable modules
        </button>
        <button
          class="btn"
          onClick={() => {
            void resetSettings().then(setLocal);
          }}
        >
          Reset
        </button>
      </footer>
    </div>
  );
}

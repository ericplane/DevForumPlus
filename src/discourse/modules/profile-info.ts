import type { DfpModule } from "../../core/registry";
import { resolveContainer } from "../container";
import { onDomChange } from "../dom-watch";
import type { PluginApi } from "../types";

// Profile chips for staff role, trust level, badges and account age, plus a disabled
// Message button with the reason when Discourse shows none.

const CHIPS_CLASS = "dfp-profile-chips";

/** Trust level names as this forum defines them. */
const TRUST_LEVELS: Record<number, string> = {
  0: "New user",
  1: "Basic",
  2: "Member",
  3: "Regular",
  4: "Leader",
};

const PM_CLASS = "dfp-pm-unavailable";
const PM_REASON_ID = "dfp-pm-reason";

interface ProfileUser {
  id?: number;
  username?: string;
  trust_level?: number;
  created_at?: string;
  admin?: boolean;
  moderator?: boolean;
  badge_count?: number;
  /** The server's answer to "may the viewer message this member". */
  can_send_private_message_to_user?: boolean;
}

/** The signed-in member, as far as this module needs them. */
interface Viewer {
  id?: number;
  /** False while the account may not send messages to anyone at all. */
  can_send_private_messages?: boolean;
}

function chip(text: string, variant?: string, title?: string): HTMLElement {
  const el = document.createElement("span");
  el.className = variant ? `dfp-chip dfp-chip--${variant}` : "dfp-chip";
  if (title) el.title = title;
  const dot = document.createElement("span");
  dot.className = "dfp-chip__dot";
  el.append(dot, document.createTextNode(text));
  return el;
}

/** "Joined 8 years ago"; the exact date goes in the chip's title. */
function accountAge(createdAt: string): string | null {
  const then = Date.parse(createdAt);
  if (Number.isNaN(then)) return null;
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days < 0) return null;
  if (days === 0) return "Joined today";
  if (days < 31) return `Joined ${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30.44);
  if (months < 24) return `Joined ${months} month${months === 1 ? "" : "s"} ago`;
  return `Joined ${Math.floor(days / 365.25)} years ago`;
}

/** One chip, before it is a node. */
export interface ChipSpec {
  text: string;
  variant?: string;
  title?: string;
}

/** Which facts Discourse's stats strip is already showing. */
export interface StripFacts {
  trustLevel: boolean;
  joined: boolean;
}

/** Read from the page, since the strip isn't always rendered with the hero. */
export function stripFacts(root: ParentNode = document): StripFacts {
  const strip = root.querySelector(".user-main .secondary");
  return {
    trustLevel: strip?.querySelector("dd.trust-level") != null,
    joined: strip?.querySelector("dd.created-at") != null,
  };
}

/** The chips for this member, leaving out any fact the strip already states. */
export function heroChips(user: ProfileUser, shown: StripFacts): ChipSpec[] {
  const chips: ChipSpec[] = [];

  if (user.admin || user.moderator) {
    chips.push({ text: user.admin ? "Admin" : "Moderator", variant: "staff" });
  }

  if (typeof user.trust_level === "number" && !shown.trustLevel) {
    const tl = `TL${user.trust_level}`;
    const name = TRUST_LEVELS[user.trust_level];
    chips.push({ text: name ? `${name} (${tl})` : tl, variant: "tl", title: "Discourse trust level" });
  }

  if (typeof user.badge_count === "number" && user.badge_count > 0) {
    chips.push({ text: `${user.badge_count} badges` });
  }

  if (user.created_at && !shown.joined) {
    const age = accountAge(user.created_at);
    if (age) chips.push({ text: age, title: new Date(user.created_at).toLocaleDateString() });
  }

  return chips;
}

/** Draws the chip row; runs per DOM batch, so an unchanged row is left alone. */
export function renderChips(user: ProfileUser): void {
  const names = document.querySelector(".user-main .primary-textual");
  if (!names) return;

  const specs = heroChips(user, stripFacts());
  const key = specs.map((c) => `${c.variant ?? ""}:${c.text}:${c.title ?? ""}`).join("|");
  const existing = names.querySelector<HTMLElement>(`.${CHIPS_CLASS}`);
  if (existing ? existing.dataset.dfpChips === key : specs.length === 0) return;
  existing?.remove();
  if (specs.length === 0) return;

  const row = document.createElement("div");
  row.className = CHIPS_CLASS;
  row.dataset.dfpChips = key;
  row.append(...specs.map((c) => chip(c.text, c.variant, c.title)));
  names.append(row);
}

/** Only an explicit false counts: undefined means the profile's details haven't loaded. */
export function messageUnavailable(user: ProfileUser, viewer: Viewer | null | undefined): boolean {
  if (typeof viewer?.id !== "number" || user.id === viewer.id) return false;
  return user.can_send_private_message_to_user === false;
}

/** One flag covers several causes, so the fallback names the outcome, not a cause. */
export function messageReason(viewer: Viewer | null | undefined): string {
  return viewer?.can_send_private_messages === false
    ? "Your account can’t send messages yet."
    : "You can’t message this member.";
}

/** The slice of Ember's RouteInfo this module reads. */
interface RouteInfo {
  name?: string;
  parent?: RouteInfo | null;
}

/** Whether the `user` route is an ancestor, since `preferences.*` routes sit inside it. */
export function heroOnScreen(route: RouteInfo | null | undefined): boolean {
  for (let hops = 0; route && hops < 12; route = route.parent, hops++) {
    if (route.name === "user") return true;
  }
  return false;
}

/** The envelope Discourse's own Message button uses, from the page's sprite. */
function envelope(): SVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(NS, "svg");
  icon.setAttribute("class", "fa d-icon d-icon-envelope svg-icon svg-string");
  icon.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(NS, "use");
  use.setAttribute("href", "#envelope");
  icon.append(use);
  return icon;
}

/** Where Discourse's Message button goes; `aria-disabled` so a tap can still show why. */
export function renderMessageState(user: ProfileUser | null, viewer: Viewer | null | undefined): void {
  const list = document.querySelector(".user-main .controls ul");
  const existing = document.querySelector<HTMLElement>(`.${PM_CLASS}`);
  if (!user || !list || !messageUnavailable(user, viewer) || list.querySelector(".compose-pm")) {
    existing?.remove();
    return;
  }
  const owner = String(user.id);
  if (existing?.parentElement === list && existing.dataset.dfpUser === owner) return;
  existing?.remove();

  const reason = document.createElement("span");
  reason.className = "dfp-pm-reason";
  reason.id = PM_REASON_ID;
  reason.hidden = true;
  reason.textContent = messageReason(viewer);

  const label = document.createElement("span");
  label.className = "d-button-label";
  label.textContent = "Message";

  const button = document.createElement("button");
  button.type = "button";
  // No `compose-pm`: that class marks Discourse's working button.
  button.className = "btn btn-icon-text btn-primary";
  button.title = reason.textContent;
  button.setAttribute("aria-disabled", "true");
  button.setAttribute("aria-describedby", PM_REASON_ID);
  button.append(envelope(), label);
  button.addEventListener("click", () => {
    reason.hidden = !reason.hidden;
  });

  const item = document.createElement("li");
  item.className = PM_CLASS;
  item.dataset.dfpUser = owner;
  item.append(button, reason);
  list.prepend(item);
}

export function profileInfo(api: PluginApi): DfpModule {
  return {
    id: "profile-info",
    budgetMs: 150,

    isAvailable() {
      return resolveContainer(api) !== null;
    },

    install() {
      const container = resolveContainer(api);
      if (!container) return;

      /** The profile being shown, or null where no hero is on screen. */
      const profile = (): ProfileUser | null => {
        const router = container.lookup("service:router") as
          | { currentRoute?: RouteInfo | null }
          | undefined;
        if (!heroOnScreen(router?.currentRoute)) return null;
        const controller = container.lookup("controller:user") as
          | { model?: ProfileUser }
          | undefined;
        return controller?.model ?? null;
      };
      const viewer = () => container.lookup("service:current-user") as Viewer | null | undefined;

      api.onPageChange(() => {
        const user = profile();
        if (!user) return;

        // The hero renders after the route settles.
        requestAnimationFrame(() => {
          try {
            renderChips(user);
            renderMessageState(user, viewer());
          } catch {
            /* never let profile decoration break the page */
          }
        });
      });

      // Ember re-renders the hero without a page change, e.g. moving between profiles.
      // A null profile still runs, so nothing drawn for the last member outlives its route.
      onDomChange(() => {
        const user = profile();
        renderMessageState(user, viewer());
        if (user) renderChips(user);
      });
    },
  };
}

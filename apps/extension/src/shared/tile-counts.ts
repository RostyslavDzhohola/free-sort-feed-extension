import { parseCount } from "./parse-count";

type Field = "views" | "likes" | "comments";
type Counter = { value: number | null; estimated: boolean };

export function tileCount(text?: string | null): Counter {
  const raw = text?.trim() ?? "";
  // Keep grouping spaces until validated. Never extract just the first group.
  const value = /^(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+(?:[.,]\d+)*)(?:[ \u00a0\u202f]?[KMB])?$/i.test(raw)
    ? parseCount(raw) : NaN;
  return { value: Number.isSafeInteger(value) ? value : null, estimated: Number.isSafeInteger(value) && /[KMB]$/i.test(raw) };
}

function viewsOn(link: Element): Counter {
  for (const el of [link, ...link.querySelectorAll("[aria-label]")]) {
    if (el !== link && link.contains(el.closest("ul"))) continue;
    const label = el.getAttribute("aria-label") ?? "";
    const match = label.match(/(?:^|[^\d.,\s])\s*([\d., \u00a0\u202f]+[KMB]?)\s*(?:views?|plays?)\b/i);
    if (match) {
      const count = tileCount(match[1]);
      if (count.value !== null) return count;
    }
  }
  // Restrict text to the view marker's container. The entire tile can also
  // contain dates, captions or the hover counts, which aren't play counts.
  for (const marker of link.querySelectorAll("svg")) {
    if (link.contains(marker.closest("ul"))) continue;
    const label = marker.getAttribute("aria-label") || marker.parentElement?.getAttribute("aria-label") || "";
    if (label && !/view|play|watch|video|reel/i.test(label)) continue;
    if (!label && !marker.querySelector("polygon")) continue;
    let parent = marker.parentElement;
    for (let depth = 0; parent && depth < 2; depth++, parent = parent.parentElement) {
      if (parent.querySelector("ul")) break;
      const count = tileCount(parent.textContent);
      if (count.value !== null) return count;
      if (parent === link) break;
    }
  }
  const candidates = Array.from(link.querySelectorAll("span"))
    .filter(el => {
      if (link.contains(el.closest("ul")) || el.children.length) return false;
      const label = el.closest("[aria-label]")?.getAttribute("aria-label") ?? "";
      return !/\b(likes?|comments?|shares?|saves?)\b/i.test(label);
    })
    .map(el => tileCount(el.textContent)).filter(c => c.value !== null);
  return candidates.length === 1 ? candidates[0]! : tileCount();
}

type Role = "likes" | "comments";
export interface OverlayItem { role?: Role; icon?: string; text: string }

function describe(item: Element, readIcon: boolean): OverlayItem {
  const nodes = [item, ...item.querySelectorAll("*")];
  const raw = item.textContent?.trim() ?? "";
  const labels = [raw, ...nodes.map(el => el.getAttribute("aria-label") || el.getAttribute("title") || "")].join(" ");
  const role = /\bcomments?\b/i.test(labels) ? "comments" : /\b(likes?|heart)\b/i.test(labels) ? "likes" : undefined;
  let icon: string | undefined;
  for (const el of readIcon ? nodes : []) {
    const style = getComputedStyle(el);
    if (style.backgroundImage !== "none" && style.backgroundImage.includes("url(")) {
      icon = style.backgroundImage + "|" + style.backgroundPosition + "|" + style.backgroundSize;
      break;
    }
  }
  const text = raw.replace(/^(?:likes?|comments?)\s*:?\s*|\s*(?:likes?|comments?)$/gi, "");
  return { role, icon, text };
}

// In an unlabeled two-counter overlay Instagram puts the heart first. Learn
// both sprite signatures from this grid before reading any single counters.
// A missing heart leaves just the comment bubble, even when its count is zero.
export function overlayReader(groups: OverlayItem[][]) {
  const roles = new Map<string, Role | null>();
  function remember(icon: string | undefined, role: Role) {
    if (icon) roles.set(icon, roles.has(icon) && roles.get(icon) !== role ? null : role);
  }
  // An explicit label on either member identifies its peer as well. Prefer
  // those observations over layout order when interpreting unlabelled rows.
  function pairedRole(group: OverlayItem[], i: number): Role | undefined {
    if (group.length !== 2) return undefined;
    const peer = group[1 - i]?.role;
    return peer ? (peer === "likes" ? "comments" : "likes") : undefined;
  }
  for (const group of groups) {
    for (const [i, item] of group.entries()) {
      const role = item.role ?? pairedRole(group, i);
      if (role) remember(item.icon, role);
    }
  }
  const labelled = new Set(roles.keys());
  for (const group of groups) {
    if (group.length !== 2 || group.some(item => item.role || (item.icon && labelled.has(item.icon)))) continue;
    remember(group[0]?.icon, "likes");
    remember(group[1]?.icon, "comments");
  }
  return (group: OverlayItem[]) => {
    const counts = { likes: tileCount(), comments: tileCount() };
    const used = new Set<Role>();
    for (const [i, item] of group.entries()) {
      let role = item.role ?? pairedRole(group, i) ?? (item.icon ? roles.get(item.icon) : undefined);
      if (role === undefined && group.length === 2 && !group.some(it => it.role)) role = i === 0 ? "likes" : "comments";
      if (!role) continue;
      counts[role] = used.has(role) ? tileCount() : tileCount(item.text);
      used.add(role);
    }
    return counts;
  };
}

export function instagramCounts(links: Element[]) {
  const items = links.map(link => Array.from(link.querySelectorAll("ul li")));
  // Reading computed styles can trigger layout, so skip it on a grid of paired counters.
  const needIcons = items.some(group => group.length === 1);
  const groups = items.map(group => group.map(item => describe(item, needIcons)));
  const read = overlayReader(groups);
  return links.map((link, i) => {
    const counts = { views: viewsOn(link), ...read(groups[i]!) };
    const estimated = (Object.keys(counts) as Field[]).filter(key => counts[key].estimated);
    return { views: counts.views.value, likes: counts.likes.value, comments: counts.comments.value, estimated };
  });
}

// The five annotations on the demo panel, shown on hover/focus. They describe the 1.3 side panel
// (v1.3.1, the store version); copy rules are in DESIGN-SPEC §2.
import { site } from "../../config/site";
import type { PanelHint } from "./types";

export const panelHints: PanelHint[] = [
  {
    zone: 1,
    title: "The profile and its bar",
    body: "The panel reads the profile's follower count and states the exact view count a Reel needs. In 5× Outliers that's five times the followers. Min Views and All work without a follower count.",
  },
  {
    zone: 2,
    title: "Scan limit",
    body: "Choose how far it scrolls, from a quick look at recent Reels to <i>All</i>. The replay ends at the limit or the last captured Reel. Stop ranks what’s loaded. A new limit applies to the next scan, after Reset.",
  },
  {
    zone: 3,
    title: "Show and Sort by",
    body: "All removes the view threshold. Minimum likes and comments still apply. This snapshot only has views, so any positive minimum excludes every Reel. Press Clear to bring them back.",
  },
  {
    zone: 4,
    title: "Results",
    body: "The summary shows why the scan stopped. The ≈ symbol marks a rounded count. The page shows the same list as a grid of cards. In the extension, each row can also be saved to your Library.",
  },
  {
    zone: 5,
    title: "Export & copy",
    body: "CSV flags estimated counts. Copy puts the ranked report on your clipboard."
      + (site.release13 ? " Prompt adds a research question to paste into your chosen tool." : ""),
  },
];

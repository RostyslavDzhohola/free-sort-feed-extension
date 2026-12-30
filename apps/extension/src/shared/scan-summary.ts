import type { OutliersState, ViewSettings } from "../types/state";

export function engagementMinimum(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function filterLabel(base: string, view: Pick<ViewSettings, "minLikes" | "minComments">): string {
  const parts = [base];
  if (view.minLikes) parts.push(view.minLikes.toLocaleString("en-US") + "+ likes");
  if (view.minComments) parts.push(view.minComments.toLocaleString("en-US") + "+ comments");
  return parts.join(" · ");
}

export function scanSummary(state: OutliersState): string {
  if (state.status !== "done") return "";
  const count = state.scannedCount;
  const loaded = count + (state.scanLimit ? " of " + state.scanLimit : "") + " loaded.";
  const messages = {
    limit: "Scan limit reached.",
    stopped: "Stopped manually. " + loaded,
    stalled: loaded + " No more videos loaded.",
    safety: "Scroll limit reached. " + loaded,
    site: "The site couldn’t load more videos. " + loaded,
  };
  const parts = state.stopReason ? [messages[state.stopReason]] : [];
  if (state.readableViews != null && state.readableViews < count) {
    parts.push("Views readable for " + state.readableViews + " of " + count + ".");
  }
  if (state.missingEngagement) parts.push(state.missingEngagement + " skipped for missing engagement counts.");
  if (state.outliers.some(entry => entry.estimated?.length)) parts.push("≈ Rounded by the site.");
  return parts.join(" ");
}

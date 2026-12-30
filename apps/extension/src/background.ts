// Background service worker — opens the side panel for the tab whose toolbar icon was clicked,
// and closes it on the next click.
// The panel belongs to that tab: Chrome hides it on other tabs and shows it again on return.
import { startHotReload } from "./hot-reload";
import { CLOSE_PANEL_MESSAGE, panelPortTabId } from "./shared/panel-port";
import { START_FEED_BRIDGE } from "./shared/feed-protocol";
import { FEED_OVERLAY_KEY, SCAN_SNAPSHOT_PREFIX, keepScan } from "./shared/storage-keys";
import type { OutliersMessage } from "./types/state";

declare const __OUTLIERS_WATCH__: boolean;

// Remove both persistent follower caches left by earlier unpacked overlay builds.
chrome.runtime.onInstalled.addListener(function () {
  void chrome.storage.local.remove(["outliers_follower_cache", "outliers_follower_cache_v2"]);
});

// Icon clicks reach onClicked below instead of opening one panel for the whole window.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(function (err) {
  console.warn("[outliers] could not set the side panel behavior:", err);
});

// Open panels by tab. Each panel connects on load and reconnects when this worker restarts
// (connectToBackground in sidepanel.ts), so the map is current by the time the icon is clicked.
const openPanels = new Map<number, chrome.runtime.Port>();

chrome.runtime.onConnect.addListener(function (port) {
  const tabId = panelPortTabId(port.name);
  if (tabId == null || !port.sender?.url?.startsWith(chrome.runtime.getURL("sidepanel.html"))) return;
  openPanels.set(tabId, port);
  port.onDisconnect.addListener(function () {
    if (openPanels.get(tabId) === port) openPanels.delete(tabId);
  });
});

function closePanel(tabId: number, port: chrome.runtime.Port): void {
  const askPanel = function (): void {
    try {
      port.postMessage({ type: CLOSE_PANEL_MESSAGE });
    } catch {
      // The panel went away in the meantime.
    }
  };
  // sidePanel.close() is Chrome 141+; older Chrome gets the panel to close itself.
  if (typeof chrome.sidePanel.close !== "function") {
    askPanel();
    return;
  }
  chrome.sidePanel.close({ tabId }).catch(function (err) {
    console.warn("[outliers] could not close the side panel:", err);
    askPanel();
  });
}

chrome.action.onClicked.addListener(function (tab) {
  if (tab.id == null) return;
  // A second click on the icon closes this tab's panel, like a toggle.
  const panel = openPanels.get(tab.id);
  if (panel) {
    closePanel(tab.id, panel);
    return;
  }
  // Not awaited: open() must run inside the click's user gesture, and Chrome applies the two in order.
  chrome.sidePanel.setOptions({ tabId: tab.id, path: "sidepanel.html?tab=" + tab.id, enabled: true }).catch(function (err) {
    console.warn("[outliers] could not set up the side panel:", err);
  });
  chrome.sidePanel.open({ tabId: tab.id }).catch(function (err) {
    console.warn("[outliers] could not open the side panel:", err);
  });
});

// The page-world listener can see Instagram data. Install it only for an opted-in
// top-level Instagram document, never the next page if the tab navigated meanwhile.
chrome.runtime.onMessage.addListener(function (message, sender, respond) {
  if (message?.type !== START_FEED_BRIDGE) return;
  const tabId = sender.tab?.id;
  const documentId = sender.documentId;
  if (tabId == null || !documentId || sender.frameId !== 0 || !sender.url?.startsWith("https://www.instagram.com/")) return;
  chrome.storage.local.get(FEED_OVERLAY_KEY).then(async function (stored) {
    if (stored[FEED_OVERLAY_KEY] !== true) return false;
    await chrome.scripting.executeScript({
      target: { tabId, documentIds: [documentId] },
      world: "MAIN",
      files: ["feed-bridge.js"],
    });
    return true;
  }).then(respond, () => respond(false));
  return true;
});

// A scan that just finished on a tab, kept there for when the tab comes back to the profile.
chrome.runtime.onMessage.addListener(function (msg: OutliersMessage, sender): undefined {
  if (msg?.type !== "outliers:keep-scan") return undefined;
  const tabId = sender.tab?.id;
  const kept = msg.snapshot;
  if (tabId == null || !kept?.handle || !Array.isArray(kept.videos) || kept.videos.length === 0) return undefined;
  keepScan(tabId, kept).catch(function () {
    // Non-fatal: the scan just isn't kept.
  });
  return undefined;
});

// Scans kept for a tab (see keepScanSnapshot in sidepanel.ts) go when the tab closes.
chrome.tabs.onRemoved.addListener(function (tabId) {
  const prefix = SCAN_SNAPSHOT_PREFIX + tabId + ":";
  chrome.storage.session.get().then(function (all) {
    const keys = Object.keys(all).filter(function (key) {
      return key.startsWith(prefix);
    });
    if (keys.length > 0) return chrome.storage.session.remove(keys);
    return undefined;
  }).catch(function () {
    // Non-fatal: session storage clears when the browser closes anyway.
  });
});

if (__OUTLIERS_WATCH__) {
  startHotReload();
}

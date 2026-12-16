// Copy for AI, ported from apps/extension/src/shared/agent-brief.ts (1.3). test/agent-brief.test.mjs compares the two.
import type { Platform } from "./types";

export interface AgentBriefInput {
  platform?: Platform | null;
  /** Without the @; null when the profile isn't known. */
  handle: string | null;
  followers: number | null;
  /** Videos in the list (the current Show and Sort by). */
  shownCount: number;
  scannedCount: number;
  /** The plain-text list: a header line naming the view, then each video's line and URL. */
  report: string;
}

function noun(platform: Platform | null | undefined, count: number): string {
  if (platform === "tiktok") return count === 1 ? "video" : "videos";
  return count === 1 ? "Reel" : "Reels";
}

function listScope(input: AgentBriefInput): string {
  const scanned = Math.max(input.scannedCount, input.shownCount);
  if (scanned === 1) return "the 1 " + noun(input.platform, 1) + " I scanned";
  if (input.shownCount === scanned) return "all " + scanned.toLocaleString("en-US") + " " + noun(input.platform, scanned) + " I scanned";
  return input.shownCount.toLocaleString("en-US") + " of the " + scanned.toLocaleString("en-US") + " " + noun(input.platform, scanned) + " I scanned";
}

/**
 * The Copy for AI text: a brief an AI agent (or a person) can act on, then the ranked list.
 * It asks for the best video and the format that wins, so pasting it into a chat is the whole step.
 */
export function buildAgentBrief(input: AgentBriefInput): string {
  const platform = input.platform === "tiktok" ? "TikTok" : "Instagram";
  const whose = input.handle ? "@" + input.handle + "'s " + platform : (platform === "TikTok" ? "a TikTok" : "an Instagram") + " profile's";
  const lines: string[] = [];
  lines.push(
    "I'm researching " + whose + " " + noun(input.platform, 2)
      + " to learn what makes them break out. Below " + (input.shownCount === 1 ? "is " : "are ") + listScope(input)
      + " with the Outliers extension, ranked, each with its numbers and link."
  );
  if (input.followers && input.followers > 0) {
    lines.push("The account has " + input.followers.toLocaleString("en-US") + " followers; \"×\" is views divided by followers.");
  }
  lines.push("");
  lines.push("Please:");
  if (input.shownCount === 1) {
    lines.push("1. Watch the video from its link. If you can't open it, work from the numbers and ask me for its caption or transcript.");
    lines.push("2. Tell me what makes it work.");
    lines.push("3. Name its format: the hook, length, topic, structure, on-screen text and editing. One video can't show a pattern, so tell me what to compare it with.");
  } else {
    lines.push("1. Watch each video from its link. If you can't open the links, work from the numbers and ask me for the captions or transcripts of the top ones.");
    lines.push("2. Tell me which video is the best and why.");
    lines.push("3. Name the format that wins: the hook, length, topic, structure, on-screen text and editing the top videos share.");
  }
  lines.push("4. Suggest 3 ideas for my next videos in that format.");
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push(input.report);
  return lines.join("\n");
}

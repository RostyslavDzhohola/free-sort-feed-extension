// The Prompt button, ported from apps/extension/src/shared/agent-prompt.ts (1.3). test/agent-prompt.test.mjs compares the two.
import type { Platform } from "./types";

export interface AgentPromptInput {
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

function count(n: number): string {
  return n.toLocaleString("en-US");
}

/**
 * The Prompt button's text: a ready-made prompt for any AI agent (ChatGPT, Claude, Gemini…), with the
 * ranked list inside. Role, context, task and answer format, so pasting it is the whole step.
 */
export function buildAgentPrompt(input: AgentPromptInput): string {
  const platform = input.platform === "tiktok" ? "TikTok" : "Instagram";
  const profile = input.handle ? "@" + input.handle + " on " + platform : (platform === "TikTok" ? "a TikTok" : "an Instagram") + " profile";
  const shown = input.shownCount;
  const scanned = Math.max(input.scannedCount, shown);
  const single = shown === 1;
  const lines: string[] = [];

  lines.push("You are a short-form video strategist. Study the " + noun(input.platform, shown)
    + " below from " + profile + " and tell me what makes " + (single ? "it" : "them") + " break out, so I can make more like "
    + (single ? "it" : "them") + ".");
  lines.push("");
  lines.push("## Context");
  lines.push("- Profile: " + profile + (input.followers && input.followers > 0 ? ", " + count(input.followers) + " followers" : ""));
  lines.push("- List: " + count(shown) + " of the " + count(scanned) + " " + noun(input.platform, scanned)
    + " I scanned with the Outliers Chrome extension, ranked");
  lines.push("- Each entry: rank | " + (input.followers && input.followers > 0 ? "metrics | × (views ÷ followers)" : "metrics") + ", then the video's link");
  lines.push("");
  lines.push("## Task");
  if (single) {
    lines.push("1. Open the link and watch the video. If you can't open links, say so, work from the numbers, and ask me for its caption or transcript.");
    lines.push("2. Explain what makes it work.");
    lines.push("3. Break down its format: the hook (first 3 seconds), length, topic, structure, on-screen text and editing. One video can't show a pattern, so tell me what to compare it with.");
  } else {
    lines.push("1. Open each link and watch the video. If you can't open links, say so, work from the numbers, and ask me for the captions or transcripts of the top 5.");
    lines.push("2. Pick the single best video and explain why it beat the rest.");
    lines.push("3. Find the winning format: the hook (first 3 seconds), length, topic, structure, on-screen text and editing the top videos share.");
  }
  lines.push("4. Give me 3 ideas for my next videos in that format, each with its opening line.");
  lines.push("");
  lines.push("Answer under these headings: " + (single ? "Why it works" : "Best video") + ", " + (single ? "Format" : "Winning format") + ", Next 3 videos.");
  lines.push("");
  lines.push("## Videos");
  lines.push(input.report);
  return lines.join("\n");
}

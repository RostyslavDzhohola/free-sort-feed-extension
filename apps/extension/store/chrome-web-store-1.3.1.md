# Chrome Web Store: Outliers 1.3.1

Replaces the live 1.2.2. The earlier 1.3.0 package was never submitted. No new API or host permissions. The overlay script loads on www.instagram.com. The background worker injects the page reader only after the user enables Instagram stats in the side panel.

## What's new

- Optional Instagram stats scroll with each video. On wider screens, the stats sit to the right so they leave the video clear.
- Clearer scan results, saved filters, minimum likes and comments, and estimates marked in CSV.
- Prompt copies the current list with a ready-to-paste research question. Copy still works on its own.

## Store listing

Keep the existing name, summary, category, screenshots and their order, promotional tiles and video.

**Description**

> Find breakout videos on Instagram and TikTok. Outliers compares views with follower counts so you can spot a video that reached at least 5× the creator's audience.
>
> Open a profile and click Run. Outliers scrolls the grid and shows you the videos it can read. Sort by views, likes, comments, engagement or views per follower. On TikTok you can also sort by shares, saves, date and duration. TikTok access is optional.
>
> In 1.3, the panel remembers your filters and sort order. Set minimum likes and comments, see why a scan stopped and distinguish missing counts from a search with no matches. CSV exports mark estimates.
>
> Turn on Stats on Instagram videos to see follower counts, views and views per follower as you browse your feed and Reels. Outliers highlights videos that reach the 5× threshold. Counts can be rounded. If rounding could change the verdict, Outliers leaves it blank. The stats scroll with each video and appear to its right when there’s room. This is off by default. When enabled, Outliers automatically reads visible video details and creator handles, even with the panel closed. For missing counts it sends video IDs or creator handles to Instagram using your current session. The tab can reuse follower counts for up to 24 hours. Reloading the page, closing the tab or turning stats off clears the video IDs, handles and lookup results from memory.
>
> Save videos to your Library, export a CSV, share a Story card or copy the ranked list. Prompt copies a research question with the profile, numbers and video links to your clipboard. You choose where to paste it. Outliers doesn't connect to an AI service.
>
> No Outliers account, analytics or tracking. Your scans are processed in the browser and never sent to the developer.
>
> Free and open source at https://github.com/RostyslavDzhohola/free-sort-feed-extension

## Privacy practices

**Single purpose**

> Help creators find unusually successful short videos by comparing video metrics on Instagram and TikTok profiles and, when enabled, in the Instagram feed and Reels.

**Permission justifications**

| Permission | Justification |
|---|---|
| sidePanel | Shows scan controls, rankings, exports, the Library and the switch for optional Instagram video stats. |
| scripting | Runs the profile scanner in the selected tab to read metrics, scroll the grid and display sorted results. After the user enables Instagram video stats, scripting also loads the packaged reader into the requesting Instagram document so the overlay can access visible video metrics. Turning stats off disconnects the reader. |
| storage | Keeps the Library, review reminders, and preferences on this device. For optional Instagram stats, only the switch setting and retry time persist. Finished scans include the stop reason and stay in memory for the tab until Reset, tab close or browser exit. Scan and Library records flag estimated counts. |
| Host permissions | Instagram access lets Outliers read profile metrics and display ranked results. When the user turns on video stats, Outliers also checks visible Instagram videos automatically and requests missing views from Instagram by video ID using the existing session. It can reuse a follower count in the response if the video and creator match. Otherwise, it may request the creator’s Instagram profile by handle to read the follower count. Instagram CDN access loads covers for Story cards. Optional TikTok access lets users scan and sort TikTok profiles after they grant permission. |

**Data usage**

- Website content. Profile and video links, cover images, counts, dates and durations support rankings. With optional Instagram video stats on, Outliers also reads visible videos and requests missing counts from Instagram using video IDs and creator handles. Video view lookups, including missing results, can stay in tab memory until reload, tab close or switch-off. The extension processes results locally. Chrome session storage keeps up to 12 finished scans. Local extension storage keeps the Library, review reminders, stats switch and retry time. The extension’s localStorage keeps the scan limit, Show selection, sort field and direction, and minimum views, likes and comments. Prompt writes to the clipboard on request.
- Personally identifiable information. Creator usernames identify the profile being researched. When Instagram video stats are enabled, the extension can send creator usernames to Instagram using the current browser session to obtain follower counts. The current tab can reuse follower counts for up to 24 hours and remember missing follower counts for up to one hour. Reloading, closing the tab or turning stats off clears them. The developer receives no usernames or scan data.
- Remote code remains No. Keep the Limited Use certifications and https://outliers-extension.vercel.app/privacy/.

## Dashboard changes needed

- Store listing — replace the description with the text above.
- Privacy practices — update single purpose, sidePanel, scripting, storage and host justifications. Declare Website content and Personally identifiable information as above. Check the privacy policy URL, remaining answers and certifications against the final package.
- Save both tabs and verify persisted values, screenshots and warnings before submitting via the API.

## Website impact

Deploy the updated privacy policy before submission with `RELEASE_1_3` off.

Only after the store confirms 1.3.1 is live, update the website and demo together following `packages/core/README.md` and `apps/website/README.md`.

- Set `STORE_RELEASE` to `v1.3.1`, port the relevant scan, filter and export changes to core and bring the demo panel and its hints in line with the live extension.
- Enable `RELEASE_1_3` for the Prompt feature. Update Features, FAQ and support copy. Explain that All still applies minimum likes and comments, that site errors, stalls or safety limits can interrupt scans, and how to enable optional Instagram stats. Check these claims against the live extension.
- Run `pnpm test`, deploy production and verify the new copy and demo on the live site.

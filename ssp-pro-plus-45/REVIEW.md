# SSP PRO Plus · 45 s vertical commercial — review notes

Render: `renders/ssp-pro-plus-45s-1080x1920.mp4` (1080×1920, 30 fps, 45.0 s, H.264 + AAC). Not committed; re-render with `npm run render` after `scripts/fetch_media.sh`.

## Edit as built (approved plan, CTA "Start Creating Now")

| Time | Narration | Picture |
|---|---|---|
| 0.0–3.0 | s1 "What do you share…" | Local Market Insider · Lincoln reel, 0–3 s · copy "What will you share this week?" |
| 3.0–6.0 | | Why List With Me, 13.5–16.5 s (agent at desk) |
| 6.0–12.3 | s2 "With Local Market Insider…" | LMI reel 22.3–28.6 s: **95% sold-to-original-list stat**, MetroList notice visible |
| 12.3–14.0 | | LMI reel 50.2–51.9 s: agent takeaway "The leverage you have is real but narrow" |
| 14.0–18.2 | s3 "Create branding reels…" | Meet Your Agent: How I Work, 13.9–18.1 s |
| 18.2–21.6 | | Why List With Me, 23.5–26.9 s |
| 21.6–24.6 | s4 "When you have a property…" | 123 Demo St original photos (porch, kitchen) · chip "Listing photos" |
| 24.6–27.6 | | Open House listing reel from those photos, 3.9–6.9 s (after its dated title card) · chip "Listing Reel" |
| 27.6–30.6 | | PRO Plus Video, 201 Bent Tree Ct, 1.6–4.6 s (exterior, ends long before the address card) · chip "PRO Plus Video" |
| 30.6–36.8 | s5 "And when a room…" | 201 Bent Tree primary suite, same angle, stacked: **Original** / **Virtually Staged** (wipe at 31.5, both on screen 5.3 s) |
| 36.8–41.7 | s6 "SSP PRO Plus…" | Flashback: stat → agent → listing reel → staged room (with "Virtually Staged" chip) |
| 41.7–45.0 | (voice ends 44.87) | End card fully in by 42.0: logo, "SSP PRO Plus", "Marketing for agents, brokers, and teams", **Start Creating Now**, smartstagepro.com |

Brand: smartstagepro.com header logo, ink #1a1714, gold #b8975a / #d4b87a, Cormorant Garamond + DM Sans, hero CTA styling.

## Creative calls
- Source reels play as phone cards on the brand ink ground; storyboard copy and narration captions live in a top band (y 300–568), inside every platform's safe area, clear of the bottom and right edges.
- Close line starts at 36.9 (storyboard 38.0) because the read is 7.97 s; earlier lines pulled forward ≤1 s. No narration words were cut.
- Card swaps are hard cuts (a fade-in left a blank frame at the cut).
- Disclosure labels from SSP outputs kept on screen: "Digitally Enhanced", "Virtually Staged", the MetroList notice, "AI-generated illustration".

## Measured
- `hyperframes check`: ok, 0 errors.
- Loudness: −16.3 LUFS integrated, −1.3 dBTP peak (voice 1.85, music bed 0.26). Source reels are muted: their own narration and music are stripped so nothing competes with the narrator. Measured, not heard; a narration gap (35.8–36.8 s) measures the same as the music bed alone.
- Frames from the rendered file spot-checked at 12 points.

## Warnings kept on purpose
- `nested_media_start_basis_ambiguous` ×7: media starts are scene-local by design.
- `timeline_track_too_dense`: one scene has 5 timed elements; fine for a 6–9 s scene.
- `container_overflow` (info): Ken Burns scale inside clipped photo frames.

## Weakest shot / open items
- 0.0–3.0: the LMI reel's own title animates out in the first second, so the thumbnail shows the house and caption more than the "Lincoln Market Update" title.
- Source reels (muted) still carry their own burned-in captions (agent's words), which differ from the narration.
- Market data is MetroList, September 2026.
- Reels are draft renders (never published in-app); the user approved them for this ad.
- "SSP" pronunciation in s6 not verified by ear.

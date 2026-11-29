# Inspiration: guesstheprice.ai rebrand (started 2026-11-29)

Everything from the Inspiration stage lives here: references, directions, AI explorations and Joe's decisions. Nothing here ships as-is. Locked assets move to `design/locked/`.

## Decisions log (Pacific time)
| When | Decision (Joe) |
|---|---|
| 2026-11-29 1:55 PM | Keep the stack. Redo inspiration, design and the brand kit from scratch. The current site is the anti-reference. |
| 2026-11-29 2:04 PM | Direction: **B "Big Board"** (split-flap, leading digit lands last), fused with the dark **theater / bright-lights** feel of the old daily page. |
| 2026-11-29 2:05 PM | Logo concept: a **house-shaped sign** reading "GUESS THE PRICE" (ref `refs/joe-likes-logo-house-sign.png`). Name = Guess the Price; "pricetag" retired. |
| 2026-11-29 2:13 PM | Logo = **option 2, full marquee red house**, with **no stake or legs**: just the house. Favicon = the **"$" house icon**. |
| 2026-11-29 2:16 PM | B for sure, but **lighter, no curtain**. Play with the **FOR SALE → SOLD** sign (ref `refs/joe-likes-forsale-sold-sign.png`). Fable wrote B3 in `direction-b3.md`. |
| 2026-11-29 2:20 PM | AI mockups don't show the real layout, so **stage the brand on the real app** (Vercel preview of `design/rebrand`) instead of more image renders. |

## Map
- `refs/current/`: screenshots of the current site (anti-references).
- `refs/joe-likes-*.png`: references Joe sent.
- `directions.md`: round 1, three directions (A Sticker Gun, B Big Board, C Yard Sign) by Fable.
- `directions-fusion.md`: round 2, B × theater (B1 Marquee, B2 Curtain Up) by Fable.
- `explorations/`: gpt-image renders + `prompts/` + `*-compare.png` sheets.
  - `A-*`, `B-*`, `C-*`: round 1 concept boards; `directions-compare.png`.
  - `B1-*`, `B2-*`: fusion boards; `fusion-compare.png`.
  - `L-1`, `L-2`, `L-3`: logo/icon explorations; `logo-options.png`. `L-4-*`: the chosen logo, stake removed (raster).
- `vector-drafts/`: clean SVG rebuilds of the chosen logo, app icon and favicon (text outlined, no webfont). Built by `scripts/build_logo.py` from `fonts/Montserrat.ttf` (OFL). These are drafts until Joe locks the assets.

Rebuild the vectors: `python3 -m venv /tmp/fv && /tmp/fv/bin/pip install fonttools && /tmp/fv/bin/python scripts/build_logo.py fonts/Montserrat.ttf vector-drafts`

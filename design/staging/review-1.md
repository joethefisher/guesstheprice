# B3 staging review 1

Reviewed 2026-11-29 by Fable (independent design review, no code edits).

- Build: `design/rebrand` at `97439eb`, preview `https://pricetag-qr53923yj-foralice.vercel.app`
- Spec: `design/inspiration/direction-b3.md`, `design/brief.md`, `design/inspiration/README.md`
- Evidence: the staged set in `tmp/gtp/stage/`, plus my own Playwright captures and measurements in `tmp/gtp/review/` (390x844@2x, 1440x900, 360x740, 390x664). `/api/games` writes were stubbed, nothing was signed in, the daily was opened but never submitted.

## Verdict: FIX

The brand is right and the sign works. What blocks a wider showing is layout and correctness, not direction: on a phone the main button is off-screen in both game modes, the SOLD rider leaves a broken word on every reveal, and the sign states a wrong percentage. Nine MUST items, three NICE. None needs a new design decision from the owner.

## The four things the orchestrator noticed

| # | Observation | Result |
|---|---|---|
| 1 | Footer appears under the game on `/play` | **Confirmed.** `src/app/layout.tsx:107` renders `<Footer />` on every route. On `/play` it starts at y=1036 (mobile) and y=900 (desktop). See item 5. |
| 2 | Leaderboard mini flaps too small, 290 reads as 200 | **Confirmed.** Cells are 14x22 with 17px digits, which is what the spec asked for. The spec was wrong. See item 6. |
| 3 | Daily desktop composition is unbalanced | **Confirmed**, and the same layout rule causes a second bug on mobile. See item 8. |
| 4 | Reveal shows "100% over" for a 10x guess | **Confirmed, and it is old logic.** `src/lib/scoring.ts:100` clamps `errorPct` to 1; that file is unchanged from `main`. The new rider prints the clamped value. See item 4. |

## FIX list, by severity

### 1. MUST. The lock button is below the fold on a phone, in both modes
**Screens:** `/play` and daily play, 390x844.
**Wrong:** "LOCK IT IN" sits at y=840 to 888, so none of it is visible on an 844px screen. The daily's "LOCK IN MY FINAL ANSWER" is at y=848 to 896 inside an inner scroll container, with no hint that it exists. At a real Safari viewport (390x664) the sign itself ends at y=676, so the player sees neither the whole sign nor the slider. The spec budgets "about 650px of content on an 844px screen".
**Change** (`src/app/play/PlayClient.tsx`, `src/components/daily/DailyPlay.tsx`):
- Remove the title row ("Single family in Seattle" plus the "Last sold" pill) from the mobile stack. Move "Sold 2025" into the header beside the round counter. Saves about 44px and removes a truncation. The daily's "One guess. No do-overs." line can go the same way, since the intro has already said it.
- Replace the two-tab "Slider / Type a number" control with one small "Type it" text button at the right, above the slider. Saves about 56px.
- Pin the action row to the bottom of the viewport below `lg` (`position: sticky; bottom: 0`, flat sky or night fill, safe-area padding, no blur). In the daily, move "Lock it in carefully..." under the button.
- Target: at 390x844 the whole sign, the slider and the button are visible with no scroll. At 390x664 the button is still pinned.

### 2. MUST. The SOLD rider leaves a broken word
**Screens:** every reveal, the home demo, the share card, both viewports.
**Wrong:** the rider is anchored to the left edge at a fixed size, so what is left of "FOR SALE" depends on how wide the sign happens to be. It reads "SOLD R SALE" (mobile, 7 digits), "SOLD OR SALE" (home desktop) and "SOLD SALE" (6 digits, share card). In the owner's reference the SOLD rider sits across the middle of the sign and only slivers of the letters show. This is the most-seen frame in the product. The spec's "overhangs the left edge by 10px" wording caused it, and I am amending it here.
**Change** (`SoldRider` in `src/components/brand/ForSaleSign.tsx`): centre the rider on the "FOR SALE" line and size it to the text width plus about 40px, so it covers the whole phrase at every size and only the top of the F and the foot of the E show at its corners. Keep the angle (-9, -11 for way off), the slap and the jolt. Raise it about 8px so its lower-left corner never covers a flap cell. Check it at `compact`, default and `large`.

### 3. MUST. The sign changes size as the price changes
**Screens:** `/play`, daily play, reveal, both viewports.
**Wrong:** the red panel is 268px wide at "$999,000", 314px at "$1,000,000" and 344px at "$20,000,000" (measured). Dragging across $1M makes the hero object jump 46px, and the sign resizes during the slap whenever the answer has a different digit count from the guess. The spec says the number never shifts while dragging.
**Change** (`src/components/brand/ForSaleSign.tsx`, flap window `minWidth`): give the flap window a fixed width sized for "$20,000,000" at the current flap size (304px at `xl`, capped at the container width) and centre the cells inside it. The sign is then one size in every state, which also makes item 2 consistent. At 360px the 344px panel already overruns its 336px container by 4px a side, so use a 26px digit cell below 375px.

### 4. MUST. The rider states a wrong percentage
**Screens:** freeplay reveal, daily reveal and the summary share card, both viewports. All three print the clamped value through `deltaLine`.
**Wrong:** $2,925,000 against $259,500 shows "100% over" (it is 1,027%). $735,000 against $319,900 shows "100% over" (it is 130%). The score clamp is correct for scoring and wrong as a printed fact on the hero object.
**Change** (`deltaLine` in `src/components/RevealRiders.tsx:18`): compute the display value from guess and actual price, not from the clamped `errorPct`. Below 100% keep "34% over". From 100% up, print a multiple: "2.3x over", "11x over". `src/components/daily/DailyLocked.tsx:55` already derives it from the two prices, so after a big miss the daily reveal and the locked screen disagree today; route all four through one helper. Do not touch `src/lib/scoring.ts`.

### 5. MUST. The site footer sits under the game
**Screens:** `/play` and `/play/summary`, both viewports.
**Wrong:** a 532px footer (mobile) with a second full logo follows the game. On the mobile reveal a short scroll puts the footer logo on screen with the SOLD sign (see `tmp/gtp/stage/reveal-m-viewport.png`), which is the "two large red objects on one screen" bug the spec names. It also makes the game read as a web page.
**Change:** do not render the footer on `/play` and `/play/summary`. Either make `src/components/Footer.tsx` return null for those paths (`usePathname`) or move it out of the root layout into a route group for site pages. The daily already covers it with its overlay; keep it on home, leaderboard and content pages.

### 6. MUST. Leaderboard scores are unreadable
**Screens:** `/leaderboard`, mobile first, desktop too.
**Wrong:** 14x22 cells with 17px digits and a 1px split line at 90% opacity through the middle of each digit. The line closes the bowl of 9, 6 and 8, so 290 reads as 200, 196 as 106 and 167 as 107. The size follows the spec; the spec was wrong.
**Change:** `src/app/leaderboard/page.tsx:164`, use `size="md"` (20x32, 26px). In `src/app/globals.css` (`.flap-cell::after`), drop the split-line opacity to about 0.45 for the `sm` and `md` sizes. The hero cells (`xl`, `xxl`) keep the strong line. Check the daily countdown clock with the same change.

### 7. MUST. On a phone the home page performs the reveal off-screen
**Screen:** home, 390x844.
**Wrong:** the sign starts at about y=745, so the fold cuts through the flap window. A visitor sees SOLD land and cannot read the price. The spec's hook is that a new visitor understands the game before reading a word.
**Change** (`src/components/LandingScreen.tsx`): get the whole sign and the top of the lawn above y=844. Drop `max-w-[14ch]` on mobile so the headline takes two lines (saves 34px), use the 96px logo (saves about 27px), and put the two buttons in one row (saves 64px). That moves the sign up about 125px, to roughly y=620 to 795.

### 8. MUST. Daily intro: unbalanced on desktop, post floats on mobile
**Screens:** `/daily` intro, 1440x900 and 390x844.
**Wrong:** one rule in `src/components/daily/DailyIntro.tsx` (`items-center` on mobile, `lg:items-end` with the words on `lg:self-center`) causes both. On desktop the words sit mid-left, the sign sits small at bottom right, and the middle and top of the page are empty. On mobile the sign is centred in the spare space, so its post stops about 26px above the lawn band and hangs in the air.
**Change:** on mobile, bottom-align the sign block so the post always meets the lawn. On desktop, raise `postHeight` from 72 to about 220 so the sign stands at headline height on a tall post, as in the reference photo, and align the words column to the sign's centre line. Keep the lawn full width.

### 9. MUST. The text share grid contradicts the share card
**Screen:** `/play/summary`, both viewports.
**Wrong:** the card uses the spec colours (yellow bullseye, green close, slate miss). The copied text, also shown on screen (`src/app/play/summary/page.tsx:212`), uses the old `tierEmoji` map in `src/lib/game.ts:112`: green for a bullseye, yellow for close, orange and red for misses. The same five rounds show as green, yellow, slate, green, slate on the card and yellow, green, red, green, orange beneath it. Red for a miss breaks the colour rule.
**Change:** map the text export to the card: yellow square for `expert`, green for `nailed` and `solid`, white square for `ballpark`, `off` and `yikes`. On the summary screen, draw that row with the same CSS squares as the card, not emoji glyphs. Check the daily share for the same map.

### 10. NICE. Town names are cut off on mobile
**Screens:** home flyer ("Wedgewood-Houston, Nashvil..."), play flyer ("Glyn Terrace, North Charle..."), play title ("Single family in North C...").
**Change:** the flyer strip shows "City, ST" only, as in the spec ("Atlanta, GA"). The neighbourhood stays on the map card and the reveal's address card. On the home flyer, drop the "Recent daily" label below `sm`. The third case goes away with item 1.

### 11. NICE. "TODAY'S HOUSE" does not read as the door to the daily
**Screen:** home, both viewports.
**Wrong:** it is the same near-black as "PLAY 5 HOUSES" (`#14171C` against `#16181D`), and the three small bulbs centred on its top edge read as carousel dots or a typing indicator.
**Change** (`src/components/brand/TodayButton.tsx`): run the bulbs along the whole top edge (9 to 11 at 10px) and add the daily number in Archivo on the right ("204"). The streak count replaces it once played.

### 12. NICE. Content pages have no header, and their copy disagrees with the game
**Screens:** `/how-it-works` and the other static pages, both viewports.
**Wrong:** the page opens on its title with no logo and no way back except the footer. The copy says a bullseye is "90%+" (in the game it is within 2%), says the daily turns over at "midnight UTC" (the locked screen says midnight Eastern), mentions an "emoji grid", and uses em dashes with uneven spacing.
**Change:** add the standard header (logo left, nav right). Rewrite the scoring bands to the tier words the riders use (Bullseye, Nailed it, Close, Ballpark, Way off, from `TIER_RIDER`), fix the reset time, and replace the em dashes.

### Seen, outside the 12
- The freeplay header shows the black app-icon tile (`/brand/favicon.svg`); the daily header shows the bare "$" house. Use the bare house in both.
- The reveal waits for `/api/score` behind a "SCORING..." label before anything moves. The controls dropping away and the "You" rider do not need the answer and could start on tap.
- On home, "SIGN IN" appears late and pushes "Daily" sideways. Reserve its width.
- Daily screenshots in the staged set show "9% over" and "91%" beside a 28% gap ($785,000 against $612,000). That is the mocked score response ("123 Example St"), not a build bug, but the numbers will confuse anyone reading those shots. Re-shoot with consistent mock values.

## Three things that work best. Do not regress these

1. **The sign and its riders.** Red panel, cream inner border, hooks, crossarm, the dark flap window, Archivo digits one per cell, and the white "You" rider with a slate "WAY OFF" beneath. The end state of a mobile reveal is the object the spec describes. `planReveal` matches the spec's beats (slap at 200ms, lead digit at 2200ms, 1.7s repeat), and tap-to-skip and reduced motion are both in.
2. **Desktop home and desktop game.** At 1440x900 the home page has the flyer, the sign on its post and the full-width lawn in one view, with the reveal playing on it. In the game the photo takes the left 60% and the sign sits beside it. These are the two best compositions in the build.
3. **Rule discipline.** A computed-style audit of `/play` found no blurred shadows, no `backdrop-filter`, no `filter`, and no letterspaced caps labels. Only Montserrat and Archivo (at 62% width) load. Red stays on the logo, sign, thumb and rank blocks, a miss is slate, the photo has nothing laid over it, and the leaderboard has no emoji or medals.

# guesstheprice.ai rebrand: Direction B fused with the theater (Stage 1, Inspiration)

Written 2026-11-29. Follows the owner decision to combine Direction B ("The Big Board": split-flap price, leading digit lands last) with the dark theater / bright-lights feeling of the current daily page. Read with `brief.md` and `directions.md`.

## What the daily page gets right, and what it fakes

Right: a placard that says the show is open, a row of bulbs, one house treated as an event, a countdown to the next one. Those are real theater objects and they make the daily feel like an occasion.

Fake: the light itself. The page is lit by a blurry gold gradient that comes from nowhere, and the headline is an italic serif with one coloured word. Take those two away and the page still has its best ideas.

So the rule for both takes below is one sentence: **light only exists where a light source or a lit object is drawn.**

- A bulb is three flat concentric circles: socket, glass, hot core. Lit and unlit are two fills.
- A lit sign is a flat bright box with dark letters on it. It is bright because it is a light surface, with no halo around it.
- The stage is one flat matte colour. No radial wash, no vignette, no translucent bars, no blurred shadows.
- B's flap cells, timetable facts, amber action colour and reveal order all carry over unchanged.

| | B1. Marquee | B2. Curtain Up |
|---|---|---|
| Where you are standing | On the street, outside the cinema | In the stalls, facing the stage |
| Source objects | Lit letterboard sign box, chaser bulbs, box-office board | Proscenium arch, curtain, footlights, podiums |
| Second colour | None. Incandescent only: black, lit cream, bulb amber | Curtain crimson |
| Brightest thing on screen | A cream sign box with black letters | The photo, framed by the curtain |
| What the lights mean | The bulbs are the clock and the streak | The five footlights are the five rounds |
| Reveal verb | Light up | Curtain up |
| Temperament | Celebratory, a night out | Tense, a contest in front of an audience |

All contrast ratios were computed (WCAG 2.x relative luminance). AA for normal text is 4.5:1. All fonts were checked as available on Google Fonts on 2026-11-29.

---

## Direction B1: Marquee

### 1. Pitch
**The game is a cinema marquee at night: a lit letterboard announces the house, a border of chaser bulbs keeps time, and the price is the split-flap board underneath.**

- Mood: bright, showy, a night out.
- The one bold move: **the lit letterboard.** Every headline in the product is black changeable letters on a flat cream sign box, the only large light surface on a black screen. It replaces the italic-serif headline entirely and it is where the tier name lands at the end of a reveal. The bulbs and the flaps serve it.

### 2. References and fit
- Small-town cinema and Broadway marquees: the backlit white letterboard with black slide-in letters, the bulb border, the bulb chase that runs around the edge.
- Box-office boards and lobby "NOW SHOWING" poster cases.
- Fairground and diner bulb signs, where a missing or dead bulb is part of the look.
- Split-flap boards, from Direction B.

Why it fits: a marquee announces one thing tonight to everyone who walks past, which is exactly the daily house. It gives the brand the brightness the owner likes without any ambient glow, because the sign box really is the light. It is also warmer and more playful than plain B, which answers B's main risk (reading like a finance app). The changeable letters have a built-in imperfection (slightly uneven spacing, a letter a degree off) that says "someone put this up by hand today".

### 3. Type
- **Display: Sofia Sans Extra Condensed** Black and ExtraBold (Google Fonts, OFL). Uppercase only, black on the cream sign box, tracked +1%. This is the changeable-letter voice. Never italic, never coloured word by word.
- **UI/body: Hanken Grotesk** (Google Fonts, OFL). Sentence case, for rules, settings and long text.
- **Numerals: Archivo** Condensed ExtraBold (Google Fonts, OFL, variable width), one character per flap cell, flap white on near-black, with the 1px split line. The "$" and commas get narrower cells. Cell width fixes the layout, so the number never shifts while dragging.
- Paid alternatives: Knockout (Hoefler&Co) or Druk Condensed (Commercial Type) for the letterboard.

### 4. Palette
| Role | Hex | Notes |
|---|---|---|
| Background ("night") | `#101113` | Flat and matte. No gradient, no translucency |
| Flap cell / surface | `#1C1E22` | Flap bodies, cards, bulb sockets |
| Flap white (ink on dark) | `#F4EFE2` | 16.5:1 on night, 14.5:1 on cell |
| Sign box (lit letterboard) | `#FFF1CC` | Night-black letters on it 16.8:1 |
| Bulb lit + primary action | `#FFC933` | Night-black text on it 12.3:1 |
| Bulb hot core | `#FFF6D6` | Small flat inner dot, decoration only |
| Bulb unlit | `#4A3F25` | 1.8:1 on night. Decoration only, never carries meaning alone |
| Hit | `#3DDC84` | 10.6:1 on night |
| Miss | `#FF4D6D` | 5.9:1 on night |
| Muted text | `#9AA3AD` | 7.4:1 on night, 6.5:1 on cell |
| Muted text on sign box | `#5A5548` | 6.6:1 on sign box |

There is no brand colour beyond light itself: cream, amber, black. Green and red appear only after a reveal, and only on the flap underline and the result row.

### 5. Logo
- **Wordmark:** a small marquee. "GUESS THE" in black condensed capitals on a cream sign box with a single row of bulbs along its top and bottom edges. Hanging directly beneath, "PRICE" as five flap cells, the last one caught mid-flip (top half "E", bottom half "$"), as in B. In motion the bulbs chase once and the last cell flips.
- **Compact mark / app icon:** a black square with one flap cell showing "$", and an arc of five amber bulbs over the top of it. At favicon size the bulbs reduce to three dots.
- **Nickname option:** "GTP" as three flap cells for the share-card footer.

### 6. UI language
- **Shapes:** rows and cells, as in B. Radius 4px on cells and the sign box, 0 on the screen. Bulbs are circles on a fixed pitch (one bulb every 20px), so every bulb row lines up with the cell grid.
- **Borders/shadows:** none blurred. Flaps use B's 1px lighter top edge and darker bottom edge. The sign box has a 2px `#1C1E22` frame. A lit bulb may have one extra flat ring at 20% opacity around it; that ring is a hard-edged circle, never a blur.
- **Photo frame:** the poster case. The photo sits edge to edge at 4:3 directly under the sign box, with a 3px cream rule above and below it. Nothing is laid over it. The sign box above it carries the city in changeable letters: "ATLANTA, GA". Photo position is a row of small bulbs under the photo (current one lit).
- **Facts:** B's timetable row: BEDS 4, BATHS 2.5, SQFT 1,835, LOT 6,098, hairline dividers, values in flap white.
- **Price slider:** B's flap row above an engraved rail with ticks at $100K, $250K, $500K, $1M, $5M and an amber block thumb. Only changed digits flip (40ms per flap). While you drag, the bulb directly above the thumb's position on the rail is lit, so the light follows your hand.
- **Reveal, in beats** (total 2.6s, tap anywhere to skip to beat 6):
  1. 0ms: tap "LOCK IT IN". Your guess row shrinks to 60% and moves up, labelled "YOU" (200ms). Every bulb on the border goes dark.
  2. 200ms: a blank "SOLD" row appears and all its cells spin (30ms per flap). One lit bulb starts running clockwise round the border at 110ms per bulb.
  3. 500-1700ms: cells settle right to left, one every 200ms, with a click and haptic. Each time a digit lands the chase speeds up: 110, 90, 70, 55, 40ms per bulb. By the last of these there are three lit bulbs running in a pack.
  4. 1700-2200ms: blackout. The chase stops and every bulb is dark for 500ms while the leading digit keeps spinning alone. This is the drumroll, done with darkness.
  5. 2200ms: the leading digit lands. Every bulb comes on at once (one frame, no fade). The row's underline turns green or red and the result row flips in ("11% UNDER", 240ms).
  6. 2500ms: the sign box letters change to the tier name, dropping in letter by letter (30ms each): "BULLSEYE", "CLOSE", "WAY OFF". "NEXT" appears in amber.
  - **Bullseye (within 2%):** after beat 5 the full border flashes twice (on 150ms, off 150ms), then runs an odd/even alternating chase for 1200ms, and the sign box inverts for 300ms (black box, cream letters). Heavy haptic. Flash rate stays under three per second.
  - **Miss:** the border comes back with only every other bulb lit and stays still. No flash.
  - Rounds two to five use a 1.6s variant: settle every 120ms, blackout 300ms.
- **Home page:** the facade. A large sign box at the top reads "NOW SHOWING" with two lines under it in changeable letters: the daily ("DAILY 204 · ONE HOUSE, ONE GUESS") and freeplay ("FIVE HOUSES · PLAY NOW"). Below it, one listing photo in the poster case, then a flap row cycling real recent prices (the board is the hook: it shows the hero number before you play). Two buttons: amber "PLAY THE DAILY", outlined "FREEPLAY". A bulb row across the top of the screen runs one slow chase on load, then rests.
- **Daily page:** keeps everything the owner likes. A small lit placard reading "NOW OPEN" (amber box, black letters; it switches to an unlit box reading "CLOSED" after you play). A row of 14 bulbs under it that now means something: one bulb per day for your last 14 days, lit if you played, so the row is your streak. The headline "ONE HOUSE. ONE GUESS." on the sign box. Amber button "OPEN TODAY'S LISTING". The countdown to the next house is a small flap clock, "06:56:02", flipping once a second.
- **Leaderboard:** the billing. A tall sign box lists players in changeable letters with scores in small flap cells at the right. The top three get larger letters (top billing), drawn numerals, no emoji. Your row is marked by one lit bulb at each end. Rows drop in from the top at a 40ms stagger.
- **Share card:** a 4:5 marquee. Sign box on top ("DAILY 204"), the photo in the poster case, two flap rows ("YOU $412,000", "SOLD $465,000"), a bulb border, and a strip of bulbs for the rounds (green, amber, red; one bulb for the daily). Text export is coloured square characters, as in B.
- **Light mode and reduced motion:** dark is the default and the brand. Light mode is the matinee: background `#E9ECEF` (night-black text 15.9:1), flap cells and sign-box frame stay black, bulbs are drawn unlit with an amber outline, and the sign box is white with the same black letters. With `prefers-reduced-motion`, there is no chase, no flash and no flap rotation: digits swap in place in the same right-to-left order at 80ms each, the leading digit after a 250ms pause, and the bulbs change state once (all on, or every other on).
- **Performance:** bulbs are inline SVG circles (or CSS `border-radius` divs), each with an unlit layer and a lit layer stacked; only the lit layer's `opacity` animates. The chase is one keyframe animation with a staggered `animation-delay` per bulb, and its speed changes through the Web Animations API `updatePlaybackRate()`, so nothing re-layouts. Flaps are two half-cells animated with `transform: rotateX` only, with `will-change` set just for the reveal. No `filter`, no `box-shadow` blur, no `backdrop-filter`, no canvas. Budget: about 44 bulbs and at most 11 flap cells on screen ("$20,000,000" is 11 cells and fits a 360px screen at 30px per digit cell).

### 7. Risks
- The cream sign box is a large light area on a dark page. If it is used more than once per screen it stops being a marquee and becomes a card system. One sign box per screen.
- Bulb borders are the first thing a lazy designer adds to anything "showbiz". The defence is that these bulbs carry information (streak, chase speed, slider position). Decorative-only bulbs should be cut.
- Flashing lights need care: capped at two full flashes, under three per second, and removed entirely under reduced motion.
- Amber plus cream plus black, with no second hue, could look monochrome on the share card next to colourful feeds. The photo has to supply the colour.
- Changeable-letter imperfection (uneven spacing) is charming at headline size and looks like a bug at small sizes. Apply it only above 28px.

### 8. Image prompts
**(a) Mobile home screen**
> UI design mockup, flat, high fidelity, of a mobile game home screen with a flat matte near-black background (#101113), styled like a cinema marquee at night. Across the top, a single row of small round amber (#FFC933) light bulbs drawn as flat circles. Below, a flat cream (#FFF1CC) backlit letterboard sign box with a thin dark frame, holding black heavy condensed capital changeable letters reading "NOW SHOWING". Under it, an edge-to-edge listing photo of an ordinary two-storey suburban house with thin cream rules above and below. Under the photo, a split-flap display row with off-white (#F4EFE2) condensed numerals on dark cells (#1C1E22) with a horizontal split line, reading "$465,000". At the bottom, a full-width flat amber button with black text reading "PLAY THE DAILY". Hard edges, flat fills, no blurry glow gradients, no glass, no drop shadows, no italic type.

**(b) Mobile game screen, mid-round**
> UI design mockup, flat, high fidelity, of a mobile game screen with a flat matte near-black background (#101113), styled like a cinema marquee. At the top, a flat cream (#FFF1CC) backlit letterboard sign box with black heavy condensed capitals reading "ATLANTA, GA", with a row of small flat amber (#FFC933) round bulbs along its top edge. Below, an edge-to-edge listing photo of an ordinary two-storey suburban house. Under it, a timetable row reading "4 BEDS", "2.5 BATHS", "1,835 SQFT" in off-white. In the centre, a large split-flap display, off-white (#F4EFE2) condensed bold numerals on dark cells (#1C1E22) with a split line, reading "$412,000". Below, a slider rail with engraved ticks and a solid amber block thumb. At the bottom, a flat amber button with black text reading "LOCK IT IN". Flat fills, no blurry glow gradients, no glass, no shadows.

**(c) Mobile reveal screen**
> UI design mockup, flat, high fidelity, of a mobile game reveal screen with a flat matte near-black background (#101113), styled like a cinema marquee. The whole screen is bordered by a single row of small round amber (#FFC933) bulbs drawn as flat circles, all lit. At the top, a flat cream (#FFF1CC) letterboard sign box with black heavy condensed capitals reading "CLOSE". Below, an edge-to-edge listing photo of an ordinary two-storey suburban house. Under it, two rows of split-flap cells with off-white (#F4EFE2) condensed numerals on dark cells (#1C1E22): a smaller row labelled "YOU" reading "$412,000" and a larger row labelled "SOLD" reading "$465,000" with a flat green (#3DDC84) underline. Beneath, a small green flap row reading "11% UNDER". At the bottom, a flat amber button with black text reading "NEXT". Hard edges, flat fills, no blurry glow gradients, no glass, no drop shadows.

**(d) Brand board**
> UI design mockup, flat, high fidelity, brand identity board on a flat matte near-black background (#101113), arranged in a clean grid. Top left: the logo, a flat cream (#FFF1CC) marquee sign box with rows of small flat amber (#FFC933) bulbs along its top and bottom edges, black heavy condensed capitals reading "GUESS THE", and beneath it five split-flap cells with off-white letters reading "PRICE". Top right: a square app icon, black, with one dark flap cell showing an off-white "$" and an arc of five amber bulbs above it. Middle: six flat colour swatches in a row, #101113, #1C1E22, #F4EFE2, #FFF1CC, #FFC933, #3DDC84. Bottom left: a type specimen showing "Aa" in a heavy condensed sans and "$412,000" in condensed bold numerals. Bottom right: a short row of round bulbs, some lit and some unlit. Flat fills, no blurry glow gradients, no shadows, no glass.

---

## Direction B2: Curtain Up

### 1. Pitch
**The game is a stage seen from the stalls: a crimson curtain parts on the house, five footlights count the rounds, and the big board stands centre stage between your podium and the truth.**

- Mood: tense, staged, a contest with an audience.
- The one bold move: **the curtain.** Flat crimson with hard-edged pleats, it is the brand's only colour and its transition for everything. It parts to show each house, frames every photo as stage masking, and stays closed on the daily until you open it. The footlights and the board live in front of it.

### 2. References and fit
- The proscenium stage: arch, house curtain, a row of footlights along the lip.
- Television studio game-show sets in general: a big scoreboard as the centrepiece, a contestant lectern with its own small readout, lit sign boxes hanging from the rig.
- Screen-printed theatre posters, where a spotlight beam is a flat hard-edged wedge of colour.
- Split-flap boards, from Direction B.

Why it fits: the audience's motive is rivalry, and a stage with podiums is the plainest picture of "you against the answer, in front of everyone". Five footlights map onto five rounds with no explanation needed, and they become the share grid. The curtain solves the photo problem in the way a cinema does: thick crimson masking at both sides makes any dull listing photo look presented. It must stay generic: no wheel, no row of four coloured contestant desks, no host, no catchphrases, nothing borrowed from a specific show.

### 3. Type
- **Display: Archivo** ExtraExpanded Black (Google Fonts, OFL, variable width 62-125). Wide, heavy, uppercase, used only on lit sign boxes and podium fronts: "NOW OPEN", "ROUND 2", "BULLSEYE". Never italic.
- **UI/body: Instrument Sans** (Google Fonts, OFL). Clean and slightly narrow, sentence case.
- **Numerals: Archivo** Condensed ExtraBold, the same family at the other end of its width axis, one character per flap cell. One variable font file covers both the wide signs and the narrow flaps.
- Paid alternatives: Druk Wide (Commercial Type) for signs, Druk Condensed for flaps.

### 4. Palette
| Role | Hex | Notes |
|---|---|---|
| Background ("house dark") | `#0F1012` | Flat and matte. No gradient, no translucency |
| Flap cell / podium / stage lip | `#1E2024` | Opaque surfaces |
| Flap white (ink on dark) | `#F5F0E1` | 16.7:1 on house dark, 14.3:1 on cell |
| Curtain | `#A3142B` | Flap white on it 6.8:1. Text on the curtain is flap white only |
| Curtain pleat | `#7C0F21` | Hard-edged vertical stripes, decoration only |
| Footlight lit + primary action | `#FFB81F` | House-dark text on it 11.0:1 |
| Sign box (lit) | `#FFE7A3` | House-dark letters on it 15.6:1 |
| Hit | `#3DDC84` | 10.7:1 on house dark |
| Unlit (miss, off bulb) | `#5B616B` | 3.1:1 on house dark: passes for graphics, not for text |
| Muted text | `#A0A6AF` | 7.8:1 on house dark, 6.7:1 on cell |

Crimson means "the show", so it is never bad news. A miss is the lights going out: unlit grey, with the wording in muted text. Amber on crimson is only 4.5:1, so amber never carries small text over the curtain.

### 5. Logo
- **Wordmark:** "GUESS THE" in wide black capitals on a lit sign box hanging from two short rods, and beneath it "PRICE" as five flap cells standing on a row of five amber footlights. The last cell is mid-flip ("E" over "$"), as in B. Two narrow crimson curtain edges may bracket it on dark backgrounds.
- **Compact mark / app icon:** a crimson square with hard-edged pleats, parted in the middle to show a single black flap cell with an off-white "$", and three amber footlights along the bottom edge. Favicon: the flap cell with three dots under it.
- **Nickname option:** "GTP" on a small sign box.

### 6. UI language
- **Shapes:** B's cell grid, plus three stage objects: the curtain (flat crimson with pleat stripes and a scalloped hard-edged hem), the footlight (a half-dome on a small base, lit or unlit), and the hanging sign box (a rounded 4px rectangle on two rods). No pills.
- **Borders/shadows:** no blurred shadows. Flaps keep B's 1px edges. A lit footlight may throw one beam, drawn as a flat hard-edged wedge at 8% flap white, the way a screen-printed poster draws light. Maximum one beam per footlight, never animated in size.
- **Photo frame:** the stage opening. The photo fills a 4:3 opening edge to edge, with 14px of bunched crimson curtain at each side and a straight crimson valance across the top carrying the city in flap white: "ATLANTA, GA". Nothing is laid over the photo. Swiping to the next photo closes and reopens the curtain in 220ms. Photo position is a row of small squares on the stage lip.
- **Facts:** B's timetable row, set on the stage lip under the photo.
- **Footlights:** five of them along the lip, one per round. The current round's footlight is lit amber; finished rounds show green (hit), amber outline (close) or unlit (miss). On the daily there is one footlight.
- **Price slider:** your guess is a flap row on the front of your podium, a `#1E2024` block labelled "YOU". The rail and amber block thumb sit on the podium's top edge with the same engraved ticks as B. Only changed digits flip (40ms).
- **Reveal, in beats** (total 2.7s, tap anywhere to skip to beat 6):
  1. 0ms: tap "LOCK IT IN". The hanging sign box flips its text to "LOCKED" and lights (cream fill, one frame). Your podium slides left and shrinks to 60% (200ms).
  2. 200ms: the big board rises from the stage lip in the centre (transform, 200ms), labelled "SOLD", all cells spinning at 30ms per flap. The current footlight starts blinking, 400ms on, 400ms off.
  3. 400-1600ms: cells settle right to left, one every 200ms, with a click and haptic. Along the top of the arch a row of bulbs lights from both ends towards the middle, two more bulbs per settled digit, and the footlight blink shortens with each one: 400, 320, 240, 180, 120ms.
  4. 1600-2200ms: every arch bulb is lit except the centre one. The footlight holds steady. The leading digit spins alone for 600ms.
  5. 2200ms: the leading digit lands and the centre arch bulb lights, completing the row. The board's underline turns green or goes unlit grey, and a result row flips in beneath it ("11% UNDER", 240ms).
  6. 2500ms: the sign box flips to the tier name ("BULLSEYE", "CLOSE", "WAY OFF"). The round's footlight takes its final state. "NEXT" appears in amber at 2700ms.
  - **Bullseye (within 2%):** all arch bulbs and all five footlights flash together twice (150ms on, 150ms off), then the arch bulbs run outward from the centre once (40ms per bulb) and the curtain edges swing in and back by 6px (240ms). Heavy haptic. Under three flashes per second.
  - **Miss:** the arch bulbs switch off from the centre outward (30ms per bulb) and the footlight goes dark. The stage stays quiet.
  - Rounds two to five use a 1.7s variant: settle every 120ms, hold 350ms. Pressing "NEXT" closes the curtain (180ms) and opens it on the next house (220ms).
- **Home page:** the closed stage. A full-width crimson curtain fills the top 55% of the screen with the wordmark sign box hanging in front of it. On the lip below, the board cycles real recent prices, and five unlit footlights wait. Two buttons on the lip: amber "PLAY THE DAILY", outlined "FREEPLAY". Tapping either parts the curtain on the first house, so the transition into the game is the brand.
- **Daily page:** the same closed curtain, with a hanging sign box reading "NOW OPEN" (lit cream; it switches to an unlit box reading "CLOSED" once you have played). "ONE HOUSE. ONE GUESS." is set on the curtain in flap white, wide capitals. A row of 14 arch bulbs is your last 14 days, lit for each day played. One footlight, lit. Amber button "OPEN TODAY'S LISTING" parts the curtain. The countdown to the next house is a small flap clock on the lip.
- **Leaderboard:** the podiums. The top three are three podium fronts of different heights, each with a wide drawn numeral, the player name and a flap readout of the score. Below them, B's departures-style flap table for everyone else, flipping in at a 40ms stagger. Your row has a lit footlight at its left end. No emoji.
- **Share card:** a 4:5 stage. Crimson valance and side curtains, the photo in the opening, the "YOU" podium row and the "SOLD" board row, and the five footlights in their final states along the bottom (one for the daily). Text export is coloured square characters: green, amber, black.
- **Light mode and reduced motion:** dark is the default and the brand. Light mode is "house lights up": background `#ECEEF0` (house-dark text 16.4:1), the curtain, flap cells and podiums keep their colours, footlights are drawn with a dark outline so the unlit state stays visible. With `prefers-reduced-motion`, the curtain cross-fades instead of travelling, flaps swap in place in the same right-to-left order at 80ms each with a 250ms pause before the leading digit, and bulbs and footlights change state once, with no blink and no flash.
- **Performance:** the curtain is two absolutely positioned panels moved with `transform: translateX` (pleats are a repeating linear-gradient with hard colour stops, which paints as flat stripes, or an SVG pattern). Bulbs and footlights are inline SVG with stacked unlit and lit layers; only `opacity` animates. Blink speed changes through `updatePlaybackRate()`. Flaps are half-cells on `transform: rotateX`. The board rises with `translateY`. No `filter`, no blurred `box-shadow`, no `backdrop-filter`, no canvas. Budget: about 17 arch bulbs, 5 footlights, at most 22 flap cells (two rows of 11).

### 7. Risks
- A game called "Guess the Price" on a game-show stage invites comparison with a famous pricing show. The set has to stay generic theatre: one podium, one board, a curtain. Legal and taste review before any asset is locked.
- Crimson curtains are also a cliché (cabaret, magic shows, pitch decks about "the big reveal"). Flat colour, hard-edged pleats and a strict limit of one curtain per screen keep it graphic instead of kitsch.
- More objects on screen than B1: curtain, arch, sign box, footlights, podium, board. On a small phone the game screen is tight; the arch bulbs should only appear during the reveal.
- Curtain open and close on every photo swipe and every round adds roughly 400ms each time. It needs to be fast and skippable or it will feel slow by round three.
- Crimson next to the photo will fight red-brick and warm-toned houses. The 14px side curtains must stay narrow.
- Miss shown as "unlit" is quieter than a red miss. That is kinder, but the share grid loses a colour (black squares read as blanks in some chat apps).

### 8. Image prompts
**(a) Mobile home screen**
> UI design mockup, flat, high fidelity, of a mobile game home screen with a flat matte near-black background (#0F1012), styled like a theatre stage seen from the audience. The top half is a closed flat crimson (#A3142B) stage curtain with hard-edged darker pleat stripes (#7C0F21) and a scalloped hem. In front of it hangs a flat cream (#FFE7A3) lit sign box on two short rods, with wide heavy black capitals reading "GUESS THE PRICE". Below the curtain, a dark stage lip (#1E2024) with a row of five small half-dome footlights, unlit grey. Under it, a split-flap display row with off-white (#F5F0E1) condensed numerals on dark cells with a horizontal split line, reading "$465,000". At the bottom, a full-width flat amber (#FFB81F) button with black text reading "PLAY THE DAILY". Hard edges, flat fills, no blurry glow gradients, no glass, no drop shadows, no italic type.

**(b) Mobile game screen, mid-round**
> UI design mockup, flat, high fidelity, of a mobile game screen with a flat matte near-black background (#0F1012), styled like a theatre stage. At the top, a listing photo of an ordinary two-storey suburban house, framed by narrow flat crimson (#A3142B) curtains at both sides and a crimson valance above reading "ATLANTA, GA" in off-white capitals. Below, a dark stage lip with a timetable row reading "4 BEDS", "2.5 BATHS", "1,835 SQFT", and a row of five small half-dome footlights, the second one lit amber (#FFB81F). In the centre, a dark podium block (#1E2024) labelled "YOU" holding a split-flap display with off-white (#F5F0E1) condensed numerals on dark cells, reading "$412,000". Under it, a slider rail with a solid amber block thumb. At the bottom, a flat amber button with black text reading "LOCK IT IN". Flat fills, no blurry glow gradients, no glass, no shadows.

**(c) Mobile reveal screen**
> UI design mockup, flat, high fidelity, of a mobile game reveal screen with a flat matte near-black background (#0F1012), styled like a theatre stage. At the top, a row of small round amber (#FFB81F) bulbs drawn as flat circles, all lit, and beneath it a flat cream (#FFE7A3) hanging sign box with wide heavy black capitals reading "CLOSE". Below, a listing photo of an ordinary two-storey suburban house framed by narrow flat crimson (#A3142B) curtains at both sides. Under it, two rows of split-flap cells with off-white (#F5F0E1) condensed numerals on dark cells (#1E2024): a smaller row labelled "YOU" reading "$412,000" and a larger row labelled "SOLD" reading "$465,000" with a flat green (#3DDC84) underline. Beneath, a row of five half-dome footlights, the first two green. At the bottom, a flat amber button with black text reading "NEXT". Hard edges, no blurry glow gradients, no glass, no drop shadows.

**(d) Brand board**
> UI design mockup, flat, high fidelity, brand identity board on a flat matte near-black background (#0F1012), arranged in a clean grid. Top left: the logo, a flat cream (#FFE7A3) sign box hanging from two rods with wide heavy black capitals reading "GUESS THE", and beneath it five split-flap cells with off-white letters reading "PRICE", standing on a row of five amber half-dome footlights. Top right: a square app icon, flat crimson (#A3142B) curtain with hard-edged pleats parted in the middle to show one dark flap cell with an off-white "$", and three amber footlights below. Middle: six flat colour swatches in a row, #0F1012, #1E2024, #F5F0E1, #A3142B, #FFB81F, #3DDC84. Bottom left: a type specimen showing "Aa" in a wide heavy sans and "$412,000" in condensed bold numerals. Bottom right: a small crimson curtain swatch with pleats. Flat fills, no blurry glow gradients, no shadows, no glass.

---

## Recommendation

**Go with B1, Marquee.** It keeps what the owner likes about the daily page (placard, bulb row, a sense of opening night) and replaces the fake light with a real lit object, the letterboard, which also retires the italic-serif headline.
It has fewer moving parts than B2, a cleaner game screen on small phones, and no resemblance to any existing pricing game show.
Borrow two things from B2: five lights for the five rounds as the share grid, and the curtain as the one-off transition into the daily.
Generate both sets of prompts before locking; B2's reveal may simply look better in motion.

# guesstheprice.ai rebrand: three brand directions (Stage 1, Inspiration)

Written 2026-11-29 from `brief.md` and the current-site screenshots (the anti-references).

## What the anti-references told me

The current site borrows its authority from a magazine. Every screen is a calm page: italic serif headline, cream paper, one coral word, soft cards, a tiny caps label above everything. Nothing on screen is an object you would want to touch, the price (the hero number) is a grey placeholder dash, and the reveal has no physical logic. The photo is either dimmed under text (home) or sits in a generic rounded card (play).

So each direction below starts from a different **physical object that already carries a price in American life**, and builds the whole system out of it:

| | A. Sticker Gun | B. The Big Board | C. Yard Sign |
|---|---|---|---|
| Source object | Price-gun label, garage-sale table, 4x6 photo print | Split-flap departure board, stadium scoreboard | For-sale yard sign with hanging riders |
| Surface | Light, cool grey | Dark, matte | Light, colour-blocked |
| Temperament | Cheeky, handmade | Tense, competitive | Loud, friendly, civic |
| Price numerals | Chunky mono on a fluorescent label | White digits on black flaps | Tall condensed sign lettering |
| Reveal verb | Slap | Flip | Hang |
| Photo treatment | Snapshot print with white border | Letterboxed "screen" above the board | Sign panel in a thick enamel frame |

All contrast ratios below were computed (WCAG 2.x relative luminance). AA for normal text is 4.5:1.

---

## Direction A: Sticker Gun

### 1. Pitch
**Every price in the game is a fluorescent price-gun label, and the reveal is the label getting slapped onto the photo.**

- Mood: cheeky, tactile, thrifty.
- The one bold move: **the price label is the brand.** A die-cut label shape with a notched edge holds every price everywhere: your guess, the real price, leaderboard scores, the share card, the app icon. Nothing else in the UI is allowed to be fluorescent.

### 2. References and fit
- Hand-held price-labelling guns and their fluorescent die-cut labels (thrift stores, corner shops, garage sales).
- Garage-sale and estate-sale culture: folding tables, dot stickers colour-coded by price, "everything must go".
- One-hour photo lab prints: 4x6 glossy with a white border, slightly off colour, stacked and flicked through.
- Supermarket shelf tags and "manager's special" starbursts.

Why it fits: this audience treats Zillow as window shopping. A price sticker makes a $900,000 house feel like something on a thrift-store shelf, which is the joke they already make in the group chat ("That's how much?!"). The snapshot-print frame also solves the photo problem honestly: a mediocre, badly lit photo looks *right* as a drugstore print, where it looks wrong in a glossy full-bleed hero.

### 3. Type
- **Display: Tilt Warp** (Google Fonts, OFL). A chunky sign-painter grotesque with a slight warp. Used for headlines, tier names and buttons, in sentence case, never italic.
- **UI/body: Figtree** (Google Fonts, OFL). Friendly, very legible at 14-16px, good weights.
- **Numerals: Martian Mono** ExtraBold, at its condensed width (Google Fonts, OFL). Prices are always set in this, tabular, tight tracking, with a smaller raised "$". The even digit widths mimic a label printer and stop the number jittering while the slider moves.
- Paid alternatives: Obviously (OH no Type) for display, ABC Diatype Mono or GT America Mono for numerals.

### 4. Palette
| Role | Hex | Notes |
|---|---|---|
| Background ("folding table") | `#EEF0F2` | Cool grey, deliberately not cream |
| Surface / photo border | `#FFFFFF` | Print border, cards |
| Ink | `#16161A` | 15.8:1 on bg, 18.0:1 on surface |
| Primary action + your guess label | `#FFE928` fluorescent yellow | Ink on yellow 14.6:1 |
| Reveal label (the real price) | `#FF4D94` hot pink | Ink on pink 5.8:1. Never white text on pink |
| Hit / success | `#22D472` green | Ink on green 9.2:1 |
| Miss ("as-is" tag) | `#C8B89A` kraft | Ink on kraft 9.3:1 |
| Muted text | `#5A5D66` | 5.8:1 on bg |

Buttons are yellow fill with ink text and an ink outline, so the action never depends on yellow-on-grey contrast.

### 5. Logo
- **Wordmark:** "Guess the Price" stacked in Tilt Warp, ink, with "Price" sitting on a yellow price label that is rotated about 4 degrees, as if stuck on slightly crooked. The label has the classic notched short edges.
- **Compact mark / app icon:** a single yellow label on an ink square, containing "$?" in Martian Mono. The label shape alone (without text) works as a favicon.
- **Nickname option:** "GTP" on a label, for the share card footer.

### 6. UI language
- **Shapes:** rectangles with a small radius (6px), plus the one special shape, the notched label. No pills.
- **Borders/shadows:** 2px ink outlines. Shadows are hard and offset (0 3px 0 ink), like a sticker's edge, never blurred.
- **Photo frame:** a white-bordered print (10px border, 14px at the bottom), rotated 1 to 2 degrees, sitting on a stack of two more prints peeking out behind it. Swiping flicks the top print away to show the next. The photo counter is a small round dot sticker in the corner ("1/20").
- **Facts:** round garage-sale dot stickers in a row: "4 bd", "2 ba", "1,680 sqft". SVG icons only.
- **Price slider:** a strip of label backing paper (pale, with faint perforation marks at $100K, $250K, $500K, $1M, $5M). The thumb is the yellow label itself, showing the live price in Martian Mono. Dragging it feels like sliding a sticker along its backing. Light haptic tick at each perforation.
- **Reveal, in beats:**
  1. 0ms: tap "Stick it". Your yellow label lifts off the slider and lands on the lower-left of the photo (180ms, ease-out, 3 degree settle).
  2. 180-600ms: a beat of nothing. The photo dims by 8%.
  3. 600ms: the pink label drops in from above at 1.4x scale and slams to 1.0 (120ms, hard ease-in), rotated -5 degrees, with a 6px screen shake over 80ms and a heavy haptic. This is the ka-chunk.
  4. 720-1200ms: the pink label's digits roll up from $0 to the real price (480ms, ease-out).
  5. 1200ms: a tier stamp appears between the two labels ("Bullseye", "Close", "Way off") with the percentage miss. Green fill for a hit, kraft for a miss.
  6. 1500ms: the "Next house" button slides up (160ms).
- **Leaderboard:** a receipt. White strip, torn zig-zag bottom edge, rows in Martian Mono with dotted leaders between name and score, the top three marked with numbered dot stickers (drawn SVG, no emoji). Your own row is highlighted in yellow.
- **Share card:** a white-bordered print of the house with both labels stuck on it, plus a row of five small coloured dot stickers for the five rounds (green, yellow, kraft) which exports as plain coloured squares for text sharing.

### 7. Risks
- Can tip into "cute craft project" if rotation, stacking and stickers are all turned up. Needs strict limits: one rotated element per screen.
- Fluorescent yellow on a light background is weak without the ink outline, so the outline is mandatory, which makes the look slightly neo-brutalist (a trend that is itself getting common).
- A thrift-store joke about houses may read as flippant on a $4M listing, or to someone actually house-hunting.
- Hot pink plus yellow is loud next to a busy listing photo. The labels must stay small relative to the photo.

### 8. Image prompts
**(a) Game screen**
> UI design mockup, flat, high fidelity, of a mobile game screen on a cool light grey background (#EEF0F2). At the top, a real-estate listing photo of an ordinary beige single-storey suburban house, shown as a glossy 4x6 photo print with a thick white border, tilted 2 degrees, with two more prints stacked behind it. Below, three round white dot stickers with black outlines reading "4 bd", "2 ba", "1,680 sqft". Below that, a horizontal slider styled as a pale paper strip with small perforation marks; the slider thumb is a fluorescent yellow price-gun label with notched ends reading "$412,000" in chunky black monospaced numerals. At the bottom, a wide fluorescent yellow button with a 2px black outline and hard black offset shadow reading "Stick it". Chunky rounded black sans-serif type, thick black outlines, no gradients, no blur, no glass effects.

**(b) Reveal screen**
> UI design mockup, flat, high fidelity, of a mobile game reveal screen on a cool light grey background (#EEF0F2). A real-estate listing photo of an ordinary beige suburban house shown as a glossy photo print with a thick white border, tilted slightly. Two price-gun labels with notched ends are stuck on the photo: a fluorescent yellow one at lower left reading "$412,000" and a larger hot pink one (#FF4D94) at upper right, rotated 5 degrees, reading "$465,000", both in chunky black monospaced numerals. Under the photo, a bright green rectangular stamp with black outline reading "Close" and beside it "11% off" in black. At the bottom, a black button with white text reading "Next house". Thick black outlines, hard offset shadows, no gradients, no blur, playful thrift-store sticker feel.

**(c) Brand board**
> UI design mockup, flat, high fidelity, brand identity board on a cool light grey background, arranged in a clean grid. Top left: the logo, the words "Guess the Price" in chunky black sign-painter sans-serif, with the word "Price" sitting on a tilted fluorescent yellow price-gun label with notched ends. Top right: a square app icon with a black background and a single fluorescent yellow notched label containing "$?". Middle: six flat colour swatches in a row, cool grey, white, near-black, fluorescent yellow, hot pink, bright green, kraft tan. Bottom left: a type specimen showing "Aa" in a chunky rounded display face and the numerals "$412,000" in bold condensed monospace. Bottom right: three round dot stickers and one photo print with a white border. No gradients, no shadows except hard black offsets.

---

## Direction B: The Big Board

### 1. Pitch
**The price lives on a split-flap board, and the truth flips into place one digit at a time.**

- Mood: tense, kinetic, competitive.
- The one bold move: **every hero number is a row of mechanical flaps.** Your guess clatters as you drag the slider, and the reveal flips from the cheapest digit to the most expensive, so the leading digit (the one that decides whether you were in the right league) lands last.

### 2. References and fit
- Split-flap departure boards in mid-century train stations and airports, and the modern home versions of them.
- Manual and early electronic stadium scoreboards, bowling-alley score displays, the trading-floor price board.
- Timetable and wayfinding typography: condensed grotesques, strict rows, one signal colour.

Why it fits: the audience's real motive is rivalry ("who's closest?"). A board is a public, shared object, which suits one daily house that everyone guesses. The digit-by-digit flip is a suspense mechanic that already works on every scoreboard, and it turns a price (a boring string) into six small cliffhangers. Dark, matte surroundings also flatter poor photos the way a cinema does: the photo becomes the only lit thing on screen.

### 3. Type
- **Display: Archivo** (Google Fonts, OFL, variable weight and width). Headlines in ExtraCondensed Black, uppercase, tight. Used large and sparingly.
- **UI/body: Hanken Grotesk** (Google Fonts, OFL). Calm and neutral so the board stays the loudest thing.
- **Numerals:** Archivo Condensed ExtraBold, tabular lining, one digit per flap cell, white on near-black, with a 1px horizontal split line through the middle of each cell. The "$" and the commas get their own narrower cells.
- Paid alternatives: Druk (Commercial Type) or Knockout (Hoefler&Co) for display.

### 4. Palette
| Role | Hex | Notes |
|---|---|---|
| Background ("board") | `#121416` | Flat and matte. No glow, no gradient, no translucency |
| Surface / flap cell | `#1E2226` | Cards, flap bodies |
| Ink (on dark) | `#F2EEE3` flap white | 15.9:1 on board, 13.8:1 on surface |
| Primary action | `#FFB400` signal amber | Board-black text on amber 10.4:1 |
| Reveal / success | `#3DDC84` green | 10.4:1 on board |
| Miss | `#FF4D6D` signal red | 5.7:1 on board |
| Muted text | `#9AA3AD` | 7.2:1 on board, 6.3:1 on surface |

Amber is reserved for the action and for your own row. Green and red only ever appear after a reveal.

### 5. Logo
- **Wordmark:** "GUESS THE PRICE" set as three rows of flap cells, white letters on black cells, with the last cell of "PRICE" caught mid-flip (the top half shows "E", the bottom half shows "$"). In motion, that cell keeps flipping between the two.
- **Compact mark / app icon:** a single flap cell, rounded 4px, showing "$" in flap white with the split line across the middle and a thin amber bar underneath.

### 6. UI language
- **Shapes:** strict rows and cells. Radius 4px on cells, 0 on the board. Everything aligns to one cell grid.
- **Borders/shadows:** no shadows. Depth comes from a 1px lighter top edge and 1px darker bottom edge on each flap, plus the split line. Opaque surfaces only.
- **Photo frame:** edge to edge at the top of the screen at a fixed 4:3, with a 2px flap-white rule underneath and a location line set like a destination: "SAN DIEGO, CA". A row of small squares under the rule shows photo position (current one amber). Poor photos get a very slight contrast lift; nothing is laid over them.
- **Facts:** a timetable row under the photo, four columns with hairline dividers: BEDS 4, BATHS 2, SQFT 1,680, LOT 6,098. Labels in muted, values in flap white.
- **Price slider:** the flap row sits above a horizontal rail with engraved ticks at $100K, $250K, $500K, $1M, $5M. The thumb is an amber block. As you drag, only the digits that change flip (40ms per flap, with a soft tick sound and light haptic), so slow drags purr and fast drags clatter.
- **Reveal, in beats:**
  1. 0ms: tap "Lock it in". Your guess row shrinks to 60% and moves up, labelled "YOU" (200ms).
  2. 200ms: a new blank row appears below it, labelled "SOLD". All of its cells spin (flaps cycling at 30ms each).
  3. 500-1700ms: cells settle right to left, one every 200ms, each with a click and haptic. The ones digit first, then tens, and so on.
  4. 1700-2200ms: a longer hold of 500ms before the leading digit settles. This is the drumroll.
  5. 2200ms: the row's underline turns green or red, and a third row flips in with the result ("11% OVER") in 240ms.
  6. 2500ms: the tier name flips in letter by letter (30ms per letter), and "NEXT" appears in amber.
- **Leaderboard:** a departures board. Columns: RANK, PLAYER, SCORE, STREAK. Rows are flap rows; when the board loads, rows flip in from the top at a 40ms stagger. Your row has an amber left bar. Rank changes re-flip the affected rows.
- **Share card:** a dark card with the photo on top and two flap rows ("YOU $412,000" and "SOLD $465,000"), then five small squares for the rounds (green, amber, red), which export as coloured square characters for text sharing.

### 7. Risks
- It is a dark UI, and the brief already rejects the current dark "spotlight" page. This only works if it stays flat and matte. One glow or gradient and it becomes the thing we are replacing.
- Split-flap is a known motif, so the look is less original than Direction A. What is ownable here is the mechanic (the suspense order of the flip), more than the visual.
- The 2.5-second reveal is long for five rounds. Needs tap-to-skip and a faster variant after round one.
- Flap animation on low-end phones needs care (transform-only, no layout). Sound is half the charm and most people play muted.
- Colder and more "serious" than the audience's casual Zillow mood. Could feel like a finance app.

### 8. Image prompts
**(a) Game screen**
> UI design mockup, flat, high fidelity, of a mobile game screen with a matte near-black background (#121416). The top third is an edge-to-edge real-estate listing photo of an ordinary two-storey suburban house with a garage, with a thin off-white rule beneath it and the text "ATLANTA, GA" in condensed white capitals. Below, a single timetable row with four columns and thin dividers: "4 BEDS", "2.5 BATHS", "1,835 SQFT". In the centre, a large split-flap display like a train station departure board, each character on its own dark flap cell with a horizontal split line, off-white condensed bold numerals reading "$412,000". Below it, a horizontal slider rail with engraved tick marks and a solid amber (#FFB400) block as the thumb. At the bottom, a full-width flat amber button with black text reading "LOCK IT IN". No gradients, no glow, no glass, no blur.

**(b) Reveal screen**
> UI design mockup, flat, high fidelity, of a mobile game reveal screen with a matte near-black background (#121416). At the top, an edge-to-edge real-estate listing photo of an ordinary two-storey suburban house. Below it, two rows of split-flap display cells like a train station departure board, with off-white condensed bold characters on dark flap cells with a horizontal split line. The first, smaller row is labelled "YOU" and reads "$412,000". The second, larger row is labelled "SOLD" and reads "$465,000", with a bright green (#3DDC84) underline. Beneath, a third smaller flap row reading "11% UNDER" in green. At the bottom, a flat amber (#FFB400) button with black text reading "NEXT". Strict grid alignment, no gradients, no glow, no glass, no drop shadows.

**(c) Brand board**
> UI design mockup, flat, high fidelity, brand identity board on a matte near-black background, arranged in a clean grid. Top left: the logo, the words "GUESS THE PRICE" stacked in three rows of split-flap display cells, off-white condensed bold capitals on dark cells with a horizontal split line through each. Top right: a square app icon, a single dark flap cell showing an off-white "$" with a split line and a thin amber bar beneath. Middle: six flat colour swatches in a row, near-black, charcoal, off-white, amber, green, red. Bottom left: a type specimen showing "Aa" in a heavy condensed grotesque and the numerals "$412,000" in tabular condensed bold. Bottom right: a small departures-board style table with three rows. No gradients, no glow, no shadows.

---

## Direction C: Yard Sign

### 1. Pitch
**The whole game is a for-sale sign: one big panel on a post, with riders that hang underneath, and the reveal is the SOLD rider swinging into place.**

- Mood: bold, neighbourly, loud.
- The one bold move: **the rider system.** Every piece of information is a sign panel that hangs from the one above it on two hooks. Facts are riders. Your guess is a rider. The real price arrives as a red SOLD rider that drops and swings. The layout itself is the sign.

### 2. References and fit
- The American for-sale yard sign: a main panel on a post with small "rider" panels hooked on below ("OPEN HOUSE", "SOLD", "PRICE REDUCED"), in corrugated plastic or enamelled metal.
- Open-house directional arrows planted on street corners.
- Mid-century enamel street and civic signage, and hand-painted supermarket window lettering.
- Tall condensed display lettering made to be read from a moving car.

Why it fits: this is the one piece of real-estate culture that everyone in the audience has driven past, and it is generic and unowned (no agency owns "a sign with riders"). It is unmistakably about houses without looking like a property portal, and it is a naturally modular UI kit: panels stack vertically, which is exactly what a phone screen wants. The thick enamel frame turns any listing photo into "the picture on the sign", so a dull photo reads as deliberate.

### 3. Type
- **Display: Big Shoulders Display** Black and ExtraBold (Google Fonts, OFL). Tall, condensed, built for signage. Uppercase for riders, never italic.
- **UI/body: Public Sans** (Google Fonts, OFL). Plain, sturdy, civic, excellent at small sizes.
- **Numerals:** Big Shoulders Display Black, lining figures, at very large sizes (72-96px on mobile). The condensed width lets "$1,250,000" fit across a phone at hero scale. Each digit sits in a fixed-width slot so the number does not shift while dragging (enable tabular figures if the font build supports them; otherwise fix the slot width in CSS).
- Paid alternatives: Knockout or Tungsten (Hoefler&Co), Champion Gothic.

### 4. Palette
| Role | Hex | Notes |
|---|---|---|
| Background ("sky / sidewalk") | `#F2F4F6` | Cool, near-white |
| Surface (sign panel) | `#FFFFFF` | With a 3px navy frame |
| Ink / frame / post | `#101F4D` navy | 14.4:1 on bg, 15.9:1 on white |
| Primary action + your guess rider | `#FFCB05` sign yellow | Navy on yellow 10.4:1 |
| Reveal (SOLD rider) | `#C8202B` sign red | White on red 5.7:1 |
| Hit / success rider | `#0B7A45` green | White on green 5.4:1 |
| Miss rider | `#56607A` slate | White on slate 6.3:1 |

Red means "this is the real price", and nothing else. A miss is slate, never red, so red is never bad news.

### 5. Logo
- **Wordmark:** a sign. "GUESS THE" in white on a navy panel, and beneath it, hanging from two small hooks, a yellow rider reading "PRICE" in navy. It works horizontally too (panel left, rider right).
- **Compact mark / app icon:** a navy rounded square with a yellow rider hanging at a slight angle, bearing a navy "$". Simplified for favicon: the yellow rider with its two hook holes.
- **Nickname option:** the rider alone can carry "GTP".

### 6. UI language
- **Shapes:** rectangular panels, radius 4px, with two small hook holes at the top edge of every rider. Arrow-shaped panels (open-house directional signs) are used for "next" and "back".
- **Borders/shadows:** a 3px navy frame on panels. No drop shadows. Flat enamel colour.
- **Photo frame:** the main sign panel. The photo fills a white panel with a 3px navy frame and a 6px white inner margin, with a navy header strip carrying the city ("SAN DIEGO, CA"). Photo position is shown as small squares in the header strip.
- **Facts:** a row of small white riders hanging below the photo panel, each with an SVG icon and a value: "4 BEDS", "2 BATHS", "1,680 SQFT".
- **Price slider:** a yellow rider that holds the live price in giant condensed numerals. Under it, the track is drawn as a sidewalk/curb line with tick posts at $100K, $250K, $500K, $1M, $5M; the thumb is a small navy sign stake. Dragging nudges the rider a degree or two, as if it swings on its hooks.
- **Reveal, in beats:**
  1. 0ms: tap "Lock it in". The yellow guess rider snaps level and its hooks close (120ms).
  2. 120-500ms: a short hold. The facts riders slide up and away (200ms) to clear space.
  3. 500ms: the red SOLD rider drops from behind the photo panel and catches on its hooks (220ms, ease-in), then swings: +6, -4, +2, 0 degrees over 600ms, like a damped pendulum, with a haptic on the catch.
  4. 1100ms: once it is still, the price on the red rider wipes in left to right (300ms).
  5. 1400ms: a small tier rider hooks on underneath (green "NAILED IT", or slate "NOT EVEN CLOSE") with the percentage (180ms drop, one small swing).
  6. 1700ms: a yellow arrow sign reading "NEXT HOUSE" slides in from the right (160ms).
- **Leaderboard:** a row of yard signs seen as a list. Each row is a white rider with a navy rank block on the left and the score in Big Shoulders on the right. The top three get taller rank blocks in yellow, white and slate (drawn numerals, no emoji). Your row is a yellow rider.
- **Share card:** a complete sign: photo panel, yellow rider with your guess, red SOLD rider with the real price, and a strip of five small squares for the rounds (green, yellow, slate), which export as coloured square characters.

### 7. Risks
- Navy, red and yellow are the colours of several real-estate agencies and of generic "Americana". It could read as a brokerage or a political yard sign if the red and navy are overused together. Yellow has to lead.
- It is the least obviously "game" of the three at a glance. The game feel comes almost entirely from the swing physics, so weak motion work would leave a flat, corporate-looking sign kit.
- All-caps condensed type is tiring in long passages. Keep it to riders and prices; body copy stays in Public Sans sentence case.
- The sign metaphor is US-specific, which is fine for US homes but limits any later expansion.
- Tall condensed numerals are less legible at small sizes (leaderboard, share-card thumbnails).

### 8. Image prompts
**(a) Game screen**
> UI design mockup, flat, high fidelity, of a mobile game screen on a cool near-white background (#F2F4F6), styled like a real-estate yard sign. At the top, a white sign panel with a thick navy (#101F4D) frame holding a listing photo of an ordinary single-storey suburban house with a lawn, with a navy header strip reading "SAN DIEGO, CA" in tall condensed white capitals. Hanging beneath it on small hooks, three small white rider panels with navy frames reading "4 BEDS", "2 BATHS", "1,680 SQFT". Below those, a large sign-yellow (#FFCB05) rider panel with two hook holes, reading "$412,000" in very tall condensed heavy navy numerals. Beneath it, a thin navy slider line with small tick posts and a navy stake as the thumb. At the bottom, a navy button with white text reading "LOCK IT IN". Flat enamel colours, no gradients, no shadows, no blur.

**(b) Reveal screen**
> UI design mockup, flat, high fidelity, of a mobile game reveal screen on a cool near-white background (#F2F4F6), styled like a real-estate yard sign. At the top, a white sign panel with a thick navy (#101F4D) frame holding a listing photo of an ordinary single-storey suburban house. Hanging beneath it on small hooks, a sign-yellow rider panel reading "$412,000" in tall condensed heavy navy numerals. Hanging beneath that, tilted 4 degrees as if swinging, a larger sign-red (#C8202B) rider panel reading "SOLD $465,000" in tall condensed heavy white capitals. Beneath that, a small green (#0B7A45) rider reading "11% UNDER" in white. At the bottom right, a yellow arrow-shaped sign pointing right reading "NEXT". Flat enamel colours, thick navy outlines, no gradients, no shadows, no blur.

**(c) Brand board**
> UI design mockup, flat, high fidelity, brand identity board on a cool near-white background, arranged in a clean grid. Top left: the logo, a navy rectangular sign panel reading "GUESS THE" in tall condensed heavy white capitals, with a sign-yellow rider panel hanging beneath it from two small hooks reading "PRICE" in navy. Top right: a square app icon with a navy background and a tilted yellow rider panel with two hook holes bearing a navy "$". Middle: six flat colour swatches in a row, near-white, white, navy, sign yellow, sign red, green, slate. Bottom left: a type specimen showing "Aa" in a tall condensed heavy signage face and the numerals "$412,000". Bottom right: a yellow arrow-shaped directional sign and one small white rider panel. Flat enamel colours, no gradients, no shadows.

---

## Recommendation

**Go with A, Sticker Gun, and borrow B's reveal order.**
It is the only one of the three that nobody else in real estate or games already looks like, and its bold move (the label) scales from a 16px favicon to the share card, which is where growth comes from.
It also handles the hardest constraint best: a mediocre listing photo looks intentional as a drugstore print.
It matches the audience's actual mood ("That's how much?!") better than B's tension or C's civic loudness.
Take one thing from B: count the pink label's digits so the leading digit resolves last. C is the safe fallback if A tests as too flippant.

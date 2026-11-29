# guesstheprice.ai rebrand: Direction B3, "For Sale → Sold" (Stage 1, Inspiration)

Written 2026-11-29, round 3. Follows the owner feedback on round 2: "I prefer B for sure, but we're leaning too deep into the curtain idea. Keep it a little lighter, and play more with the FOR SALE → SOLD housing sign." Read with `brief.md`, `directions.md` (Direction B) and `directions-fusion.md` (B1, B2). New reference: `refs/joe-likes-forsale-sold-sign.png`.

## What changed from round 2

| | Round 2 (B1 / B2) | B3 |
|---|---|---|
| Where you are standing | Outside a cinema at night, or in the stalls | On the sidewalk at noon, in front of the house |
| Hero object | Letterboard, or curtain and podium | One red FOR SALE yard sign that holds the split-flap price |
| Base surface | Near-black | Pale daylight sky. Night is kept for the daily only |
| Bulbs | A border on every screen | On the logo always, elsewhere only for a bullseye, the daily and streak milestones |
| Reveal verb | Light up, or curtain up | Slap: the yellow SOLD rider lands across the sign, then the price flips in |
| Kept from B | Flap cells, changed-digit flips while dragging, right-to-left settle, leading digit last, the facts row, tap to skip | All of it, unchanged |
| Dropped | | Curtain, stage, podium, footlights, arch, letterboard, proscenium. None of them appear anywhere |

## The surface decision: light, with one dark room

**The base surface is light: a flat pale sky, `#E4F1FB`.** Reasons:

1. The sign is a daylight object. A red-and-white yard sign with a yellow SOLD rider is something people see from a car at noon. On near-black the same yellow-on-red reads as hazard tape or a warning banner, and the mood goes back to "tense".
2. It is what the owner asked for. "Lighter" was about the weight of the curtain, and the reference photo he sent is blue sky and green lawn. A light page answers both readings of the word.
3. The locked logo was drawn to work on white as well as black, and on a light page its bulbs can sit quietly as unlit glass. That is what lets bulbs become an accent: if the page is dark, every bulb looks switched on, all the time.
4. Listing photos are almost all daytime exteriors. A sky-tinted page continues the photo's own sky, so the photo sits in its surroundings.

The cost is real: a dark page flatters weak photos the way a cinema does, and a light page does not. The photo frame in section 6 is designed to pay that back.

The background is a sky tint and not white or cream on purpose. Cream paper is the anti-reference, and a white page would make the white frame and the white riders disappear.

**How the dark theater survives: freeplay happens by day, the daily happens at night.** The daily page, the daily reveal and the daily share card use a flat night surface (`#14171C`) with the bulbs lit. It is the same sign and the same flap board, seen after dark. That keeps the one thing the owner liked about the old daily page (one house treated as an event, under lights) and makes it mean something: you only see the lights once a day. The app does not follow the system dark-mode setting in v1, because a night theme everywhere would cancel the effect.

All contrast ratios below were computed (WCAG 2.x relative luminance). AA is 4.5:1 for normal text and 3:1 for large text (24px, or 18.66px bold) and for graphics.

---

## 1. Pitch

**Every house is FOR SALE until you lock in your guess. Then a yellow SOLD rider slaps across the sign and the real price flips in, most expensive digit last.**

- Mood: sunny, cheeky, a bit of a show. Curb appeal with a drumroll.
- The one bold move: **the sign is the scoreboard.** One rectangular red FOR SALE sign per screen holds the split-flap price. While you guess, it shows your number. The moment you commit, it gets SOLD slapped across it and becomes the answer. Home, game, reveal, daily, share card and leaderboard are all that one object in different states.

## 2. References and fit

- The American for-sale yard sign and its diagonal SOLD rider (the owner's reference): a red panel with a white inner border, white capitals, a blank strip at the bottom, hung from a white post by two hooks.
- That blank strip. On a real sign it holds the agent's name or phone number. Here it holds the price, which is the only thing this game cares about.
- Split-flap departure boards, from Direction B, for the price itself.
- Fairground and diner bulb signs, already present in the locked logo, used here the way a real sign uses them: switched on for an occasion.
- Listing flyers in an estate agent's window: a photo in a white card with the town printed underneath.
- Daylight colour: flat sky, flat lawn, hard noon shadows that fall straight down.

Why it fits: this is the one piece of real-estate culture everyone in the audience has driven past, and nobody owns it. "For sale" and "sold" are already the two states of the game, so the metaphor needs no explanation and no tutorial. The slap gives the tap an instant, physical answer, and the flaps then supply the suspense. It is a game show without a set: the tension comes from the board's timing and the celebration from the bulbs, so there is no stage, host desk, wheel or contestant row to resemble anyone else's show.

## 3. Type

Two families, and a simple rule: **words are Montserrat, numbers are Archivo.**

- **Display and sign lettering: Montserrat** ExtraBold (800) and Black (900) (Google Fonts, OFL, variable weight). This is the logo's face, so the sign, the rider and the headlines belong to the same family as the logo. Uppercase on signs and riders ("FOR SALE", "SOLD", "BULLSEYE"), sentence case for headlines ("Think you know what houses cost?"). Never italic, never one coloured word, no letterspaced caps labels above headlines.
- **UI and body: Montserrat** Medium (500) and SemiBold (600), sentence case. The app has very little long text, so one family covers it and the page ships one fewer font file. Montserrat runs wide, so body is 16px with a 24px line and lines are capped at about 60 characters. If the rules and privacy pages read as too wide in testing, swap body only to **Figtree** (Google Fonts, OFL), which has the same geometric skeleton in a narrower set.
- **Numerals: Archivo** at condensed width, ExtraBold (Google Fonts, OFL, variable weight and width 62 to 125). Every price, score, count and clock is Archivo. On the board it is one character per flap cell, so the cell fixes the width and the number never shifts while dragging. The "$" and the commas get narrower cells. Away from the board (facts, leaderboard, riders) it is the same face set inline.
- Paid alternatives: Gotham (Hoefler&Co) for words, Druk Condensed (Commercial Type) or Knockout (Hoefler&Co) for numerals. Not needed.

## 4. Palette

### Day (primary)
| Role | Hex | Contrast and notes |
|---|---|---|
| Background ("sky") | `#E4F1FB` | Flat. No gradient |
| Surface (photo frame, cards, riders, post) | `#FFFFFF` | |
| Ink (text, primary button, slider rail) | `#16181D` | 15.5:1 on sky, 17.8:1 on white |
| Muted text | `#4F5B67` | 6.0:1 on sky, 6.9:1 on white |
| Sign red (locked, from the logo) | `#D7263D` | Fill only. As text on sky it is 4.3:1, so red text on a light surface uses rail instead |
| Rail red (locked) | `#8E1424` | Sign edge, SOLD lettering, red text on light: 8.0:1 on sky, 9.2:1 on white |
| Sign cream (locked) | `#FFF4DC` | Lettering on the sign: 4.5:1 on sign red, 8.5:1 on rail. Sign lettering is never smaller than 16px bold |
| SOLD yellow | `#FFCE1F` | Rail lettering on it 6.2:1, ink on it 11.9:1. Sign red on it is only 3.3:1, so SOLD is lettered in rail, not sign red |
| Flap cell | `#23262D` | Sign cream digits on it 13.9:1 |
| Flap recess (the window in the sign) | `#16181D` | 3.6:1 against sign red, so the window edge reads as a graphic |
| Hit | `#12703F` | White on it 6.2:1. As text on sky 5.4:1 |
| Miss | `#5B6472` slate | White on it 6.0:1. As text on sky 5.2:1 |
| Lawn | `#58B368` | Decoration. Ink on it 6.8:1 if a label ever sits there |
| Noon shadow | `#B9CCDA` | Hard offset shadows only. Decoration |
| Hairline | `#8FA6B8` | Dividers. Decoration, never the only cue |
| Bulb glass (locked) | `#FFF3CF` | 8.3:1 on rail |

### Night (the daily only)
| Role | Hex | Contrast and notes |
|---|---|---|
| Background ("night") | `#14171C` | Flat and matte. No gradient, no vignette |
| Surface | `#1F232B` | |
| Text | `#FFF4DC` | 16.5:1 on night |
| Muted text | `#9AA3AD` | 7.0:1 on night, 6.2:1 on surface |
| Primary button | `#FFF4DC` fill | Night-black text on it 16.5:1 |
| Hit | `#3DDC84` | 10.1:1 on night |
| Miss | `#8B94A0` | 5.9:1 on night |
| Night lawn | `#1F4D33` | Decoration |
| Sign red, rail, cream, yellow, flap cell | unchanged | Sign red against night is 3.6:1 as a shape; SOLD yellow on night 12.1:1 |

### Colour rules
- **Red is the sign.** It appears on the logo, the FOR SALE sign and the slider thumb, and nowhere else. It is never an error colour and never bad news.
- **Yellow is the answer.** It appears only after you commit: the SOLD rider and the bullseye tier. No yellow buttons, no yellow highlights.
- **The action colour is ink** (cream at night). The sign is the loudest thing on screen, so the button stays neutral and strong.
- Green and slate appear only after a reveal. A miss is slate, never red.
- Green has two jobs (lawn and hit) kept apart by tone and place: the lawn is a pale band at the bottom of a page, a hit is a dark chip beside a number.

## 5. Logo

The logo is locked: the red house-shaped marquee sign reading GUESS THE PRICE (`#D7263D` face, `#8E1424` rail, `#FFF3CF` bulbs, `#FFF4DC` Montserrat ExtraBold lettering), with no stake or legs. App icon and favicon are the house with "$".

Usage rules:
- **Use the artwork as drawn.** No recolouring, redrawing, rotating, outlining, or adding a post, stake or legs.
- **It is the only house-shaped sign in the product.** Every UI sign is a rectangle. That is how the logo and the FOR SALE sign can share a colour without being confused.
- **Backgrounds:** sky, white or night. Never on sign red, yellow or lawn, and never directly on a listing photo.
- **Clear space:** the height of the chimney on all sides.
- **Sizes:** the full logo down to 96px wide. Below that, the "$" house. The game header uses the "$" house at 28px so the FOR SALE sign is the only large red object on the game screen.
- **The SOLD rider never goes across the logo.** It belongs to listings.
- **Bulb behaviour:** static by day. One clockwise chase (30ms per bulb) when the daily page loads and on a bullseye. Nothing else animates the logo.
- **Lockup with the URL:** logo left, "guesstheprice.ai" in Montserrat SemiBold ink to the right, for the share-card footer.

## 6. UI language

### Objects
- **The sign.** A rectangle, radius 6px, sign-red fill, 3px rail edge, and a 2px cream inner border inset 6px (as on the reference). Top line: "FOR SALE" in cream Montserrat ExtraBold capitals. Below it, where a real sign has its blank strip: the flap window, a `#16181D` recess holding one row of flap cells. Two grommets at the top corners hook onto a white crossarm. On the game screen only the crossarm shows, to save height; on home, the daily, desktop and the share card the full white post stands in the lawn.
- **The SOLD rider.** A yellow rectangle, radius 3px, 2px rail inner border, "SOLD" in rail Montserrat Black capitals. It sits at -9 degrees across the "FOR SALE" line and overhangs the sign's left edge by 10px, like the reference. It never covers the flap window.
- **Riders.** Small white panels that hang under the sign on two hooks. At most two at once: your guess, and the tier.
- **Flap cells.** B's cells unchanged: `#23262D` body, cream digits, a 1px split line, a 1px lighter top edge and darker bottom edge. Radius 3px. Hero digit cell 28 by 48px, comma cell 14px, "$" cell 20px, 2px gaps. "$20,000,000" is 292px wide and fits inside the sign on a 360px screen.
- **Bulbs.** Three flat concentric circles, as in the logo: rail socket, cream glass, white core. Unlit glass is `#B8747C`. A lit bulb may have one hard-edged ring at 20% opacity. No blur anywhere.

### Shapes, borders, shadows
- Radius: 3px on cells and riders, 6px on the sign, 10px on the photo frame, cards and buttons. No pills.
- **One shadow: the noon shadow.** Every raised object by day casts the same hard shadow straight down, `0 4px 0 #B9CCDA`. Pressing a button moves it down 3px and shortens the shadow to 1px. There are no blurred shadows, no glass, no translucent bars. At night there are no shadows at all; light comes only from drawn bulbs.
- No outlines on objects. Edges come from colour blocks and the noon shadow, which keeps the look away from the thick-outline neo-brutalist trend.

### Photo frame: the window flyer
The photo is the star and nothing is ever laid over it. It sits in a white card (12px side margins on mobile, 6px white mat, radius 10px outside and 5px inside, noon shadow) at a fixed 4:3. The card's bottom strip is 36px and carries the town in ink Montserrat ExtraBold ("Atlanta, GA") on the left and the photo count in Archivo ("3 / 20") on the right. Swiping slides the next photo in from the right (220ms).

How it helps weak photos: the sky page is a tint, so the white mat is the brightest thing on screen and gives every photo a clean white point to sit against. The dark flap window directly below gives it a black point. Between those two anchors a flat, slightly grey photo looks correctly exposed. Photos also get a small automatic lift (contrast +6%, saturation +4%), applied once on the server and never as a live CSS filter.

### Facts
B's timetable row, in daylight: four columns under the photo with hairline dividers. Values in Archivo Condensed ExtraBold 20px ink, labels beneath in Montserrat SemiBold 12px muted, sentence case: "4 beds", "2.5 baths", "1,835 sqft", "6,098 lot". Small SVG icons, no emoji.

### Game screen, top to bottom
Header ("$" house at left, round counter "2 / 5" in Archivo at right), photo flyer, facts row, the sign hanging from its crossarm with "FOR SALE" and your guess in the flaps, the slider, the "LOCK IT IN" button. About 650px of content on an 844px screen.

### Price slider
An ink rail, 6px, with ticks and Archivo labels at $100K, $250K, $500K, $1M and $5M (log scale, as now). The thumb is a 32px sign-red disc with a cream ring and a rail lower edge, inside a 48px touch target. Dragging the red thumb is what drives the red sign.

- Only digits that change flip (40ms per flap, soft tick, light haptic), exactly as in B. Slow drags purr and fast drags clatter.
- The sign sways on its hooks while you drag: up to 1.5 degrees, proportional to drag speed, settling in 300ms when you stop. This is the "fun" the dark versions lacked, and it costs one transform.

### Reveal, in beats
First round 2.7s. Tap anywhere to skip to the end state.

1. **0ms.** Tap "LOCK IT IN". The button presses (80ms). The slider and button drop away (160ms). A white rider falls from behind the sign and catches on its hooks (200ms, then a small swing of 4, -2, 0 degrees over 300ms). It carries your guess as plain Archivo numerals: "You $412,000".
2. **200ms. The slap.** The SOLD rider arrives from 1.5x scale and -16 degrees and hits the sign at 1.0x and -9 degrees (120ms, hard ease-in). It lands at 320ms with a heavy haptic. The whole sign jolts on its hooks (3, -2, 1, 0 degrees over 480ms). On impact every flap cell starts spinning (30ms per flap).
3. **600 to 1400ms.** Cells settle right to left, ones digit first, each with a click and a light haptic. The interval is 1000ms divided by (digits - 1), so one every 200ms for a six-digit price.
4. **1600 to 2200ms. The hold.** Everything is still and the sign has stopped swinging. The leading digit spins alone for 600ms. This is the drumroll.
5. **2200ms.** The leading digit lands, with a medium haptic and one small kick of the sign (1.5 degrees, 200ms). A second line flips into your rider: "11% under" (240ms), in hit green or slate.
6. **2440ms.** The tier rider drops and hooks on beneath (180ms, one small swing): green "CLOSE", slate "WAY OFF", or yellow "BULLSEYE".
7. **2700ms.** "NEXT HOUSE" slides up (160ms).

- **Bullseye (within 2%).** This is where the bulbs live in freeplay. At beat 5 a ring of bulbs pops on around the sign's edge, clockwise at 20ms each. It flashes twice (150ms on, 150ms off) and then chases for 1200ms. The tier rider is yellow with rail lettering. Heavy haptic. Never more than three flashes a second.
- **Close.** Green tier rider, nothing else. The slap was the celebration.
- **Way off.** Slate tier rider, and the SOLD rider settles two degrees more crooked (-11 degrees). The joke is gentle and there is no red.
- **Rounds two to five** use a 1.7s variant: settle every 120ms, hold 350ms.
- **Next house.** The SOLD rider peels away up and to the right (140ms), the riders unhook and drop (120ms), the flaps reset to your last guess, and the next flyer slides in (220ms). The sign says FOR SALE again.
- **Reduced motion.** No slap travel, jolt, sway, chase or flash. The SOLD rider fades in at its final angle (120ms). Digits swap in place in the same right-to-left order at 80ms each, with a 250ms pause before the leading digit. Bulbs change state once.

### Home
The sidewalk. The logo at the top, then the headline in ink Montserrat ExtraBold sentence case: "Think you know what houses cost?" Below it, a flyer with yesterday's daily house, and the sign on its full white post standing in a lawn band that runs along the bottom of the screen.

The hook is that **the home page performs the reveal.** At rest the sign reads FOR SALE and the flaps read "$???,???". After 1.2s the SOLD rider slaps on and yesterday's real price flips in, leading digit last. It holds for 4s, peels off, and repeats with the house from the day before, three times in total, then rests. A new visitor understands the whole game before reading a word.

Two buttons: ink "PLAY 5 HOUSES", and "TODAY'S HOUSE", which is a night-coloured button (`#14171C`, cream text, three small lit bulbs along its top edge). It is the only dark thing on the page and the door into the daily. A played daily shows the streak count on it in Archivo.

### Daily: the one dark room
Night background, same sign, lights on. This is where the theater accent lives.

- **String lights.** A string of 14 bulbs runs across the top of the page between two short posts. Each bulb is one of your last 14 days: lit if you played, unlit if you missed. The string is your streak, so every bulb on the page carries information.
- **The sign with its bulbs on.** The FOR SALE sign stands on its post in a dark lawn band, outlined with lit bulbs. Before you play the flaps read "$???,???". Headline in cream: "One house. One guess." Line beneath in muted: "Daily 204. Everyone gets the same house."
- **Button:** cream "OPEN TODAY'S HOUSE". After you have played, the sign shows SOLD with the real price, your rider hangs under it, and the button becomes "SEE THE LEADERBOARD".
- **Countdown:** a small flap clock, "06:56:02", flipping once a second, labelled "Next house in".
- **The daily reveal** is the freeplay reveal plus the bulbs, and it borrows B1's best idea. On the slap, the sign's bulbs go dark and one lit bulb starts running round the edge (110ms per bulb). It speeds up as each digit lands (90, 70, 55, 40ms). During the hold every bulb is dark while the leading digit spins. When it lands, all the bulbs come on in one frame. A bullseye adds the two flashes and the chase.
- **Entering and leaving:** the page background cross-fades from sky to night in 300ms. Nothing slides, parts or opens.
- **Streak milestones** (7, 30, 100 days): the string lights run one chase and the milestone number flips in on the flap clock for 2s. This and the bullseye are the only other places bulbs light.

### Leaderboard
A daylight board, built from B's departures table. White card, hairline rows. Rank and score in Archivo, player name in Montserrat SemiBold. The score sits in small flap cells (14 by 22px) at the right, and rows flip in from the top at a 40ms stagger when the board loads. The top three ranks are small sign-red blocks with cream drawn numerals; everyone else has plain ink numerals. No emoji, no medals. Your row has a 4px ink bar on the left and a "You" tag. On the daily leaderboard (night), the first-place row is outlined in lit bulbs, which is the daily's one bulb moment on that page.

### Share card
4:5. Sky background with a lawn band along the bottom. The flyer with the house, the sign with SOLD slapped across it and the real price in the flaps, and one white rider: "You $412,000 · 11% under". Under the sign, five small squares for the five rounds: yellow for a bullseye, green for close, slate for way off (one square for the daily). Footer: the logo and "guesstheprice.ai". The text export is coloured square characters in the same order. The daily's card is the night version with the bulbs lit, so a daily result is recognisable in a group chat before anyone reads it.

### Desktop
Two columns on the sky. Left: logo, headline, the two buttons, a three-row leaderboard preview. Right: a large flyer with the sign on its full post planted in a lawn band that runs the full width of the page. In the game, the photo takes the left 60% and the sign, facts and slider stack on the right, so the sign stays beside the photo and not far below it.

### Performance
Flaps are two half-cells on `transform: rotateX`. The slap, jolt, sway and swings are `transform` only, with the sign's origin on its hook line. Bulbs are inline SVG circles with stacked unlit and lit layers; only `opacity` animates, and chase speed changes through `updatePlaybackRate()`. No `filter`, no blurred `box-shadow`, no `backdrop-filter`, no canvas. Budget: at most 22 flap cells, about 40 bulbs on the daily, zero bulbs animating in freeplay outside a bullseye.

## 7. Risks

- **Red, yellow, sky blue and lawn green is a primary-colour set.** It can tip into fast-food or toy-shop. The controls are: the sky is nearly white, the lawn is one band on four screens, and yellow does not exist until a reveal.
- **A red-and-white for-sale sign looks like brokerage signage.** The sign must stay generic: no agent name, no phone number, no balloon, no agency colour pairings or lockups. The flap window in the blank strip is what makes it ours.
- **A flap board inside a yard sign is an invented object.** It may look odd in a still image and in AI renders. It should be judged in a motion prototype before anything is locked.
- **The slap comes first, so the biggest movement is at the start of the reveal.** If the ending feels flat in testing, the fallback is to hold the SOLD rider back and land it with the leading digit. That is a timing change only.
- **Day for freeplay and night for the daily could feel like two products.** The sign, flaps, type and layout are identical in both, and only the surface and the bulbs change. If it still splits, the daily becomes dusk (`#2B3550`) instead of night.
- **A light page is less kind to bad photos** than B's dark one. The flyer frame and the server-side lift carry that weight. Very dark interior shots will still look dull.
- **The logo and the sign are both red signs.** The house-versus-rectangle rule, and using the "$" house in the game header, keep them apart. Two large red objects on one screen is a bug.
- **Rail-red lettering on yellow is quieter than the reference's bright red.** It is the version that passes AA (6.2:1 against 3.3:1).
- **Cream on sign red is 4.5:1,** right at the AA line. Sign lettering stays at 16px bold or larger and nothing small is ever set on red.
- **Flashing bulbs** are capped at two flashes, under three a second, and removed under reduced motion.
- **The reveal is 2.7s,** and five rounds of it is long. Tap-to-skip and the 1.7s variant are required, not optional.
- **The name plus any game-show feel** still invites comparison with a famous pricing show. With no stage, podium, wheel or host there is nothing visual to compare, and it should stay that way.

---

## Token sketch

```json
{
  "color": {
    "day": {
      "bg": "#E4F1FB",
      "surface": "#FFFFFF",
      "ink": "#16181D",
      "muted": "#4F5B67",
      "hairline": "#8FA6B8",
      "shadow": "#B9CCDA",
      "lawn": "#58B368",
      "action": "#16181D",
      "onAction": "#FFF4DC",
      "hit": "#12703F",
      "miss": "#5B6472",
      "redText": "#8E1424"
    },
    "night": {
      "bg": "#14171C",
      "surface": "#1F232B",
      "ink": "#FFF4DC",
      "muted": "#9AA3AD",
      "hairline": "#3A404B",
      "lawn": "#1F4D33",
      "action": "#FFF4DC",
      "onAction": "#14171C",
      "hit": "#3DDC84",
      "miss": "#8B94A0"
    },
    "sign": {
      "red": "#D7263D",
      "rail": "#8E1424",
      "cream": "#FFF4DC",
      "sold": "#FFCE1F",
      "onSold": "#8E1424"
    },
    "flap": {
      "recess": "#16181D",
      "cell": "#23262D",
      "cellTopEdge": "#343842",
      "cellBottomEdge": "#0E0F12",
      "digit": "#FFF4DC"
    },
    "bulb": {
      "socket": "#8E1424",
      "lit": "#FFF3CF",
      "core": "#FFFFFF",
      "unlit": "#B8747C"
    }
  },
  "radius": { "cell": 3, "rider": 3, "sign": 6, "card": 10, "button": 10 },
  "shadow": {
    "noon": "0 4px 0 #B9CCDA",
    "pressed": "0 1px 0 #B9CCDA",
    "rider": "0 3px 0 rgba(22,24,29,0.28)",
    "night": "none"
  },
  "font": {
    "words": "Montserrat, system-ui, sans-serif",
    "numbers": "Archivo, system-ui, sans-serif",
    "numbersWidth": 62
  },
  "type": {
    "displayXl": { "size": 56, "line": 60, "weight": 800, "use": "desktop headline" },
    "display": { "size": 30, "line": 34, "weight": 800, "use": "mobile headline" },
    "sign": { "size": 28, "line": 28, "weight": 800, "case": "upper", "use": "FOR SALE" },
    "rider": { "size": 34, "line": 34, "weight": 900, "case": "upper", "use": "SOLD" },
    "title": { "size": 20, "line": 26, "weight": 700 },
    "body": { "size": 16, "line": 24, "weight": 500 },
    "label": { "size": 12, "line": 16, "weight": 600 },
    "button": { "size": 16, "line": 20, "weight": 800, "case": "upper" },
    "flapXl": { "size": 40, "cell": [28, 48], "weight": 800 },
    "flapMd": { "size": 26, "cell": [20, 32], "weight": 800 },
    "flapSm": { "size": 17, "cell": [14, 22], "weight": 800 },
    "numberInline": { "size": 20, "line": 24, "weight": 800 }
  },
  "motion": {
    "duration": {
      "flap": 40,
      "flapSpin": 30,
      "press": 80,
      "controlsExit": 160,
      "riderDrop": 200,
      "slap": 120,
      "signJolt": 480,
      "digitSettle": 200,
      "leadHold": 600,
      "resultFlip": 240,
      "tierDrop": 180,
      "nextIn": 160,
      "photoSlide": 220,
      "soldPeel": 140,
      "dayNightFade": 300,
      "bulbChaseStep": 30,
      "bulbFlash": 150,
      "revealFirst": 2700,
      "revealRepeat": 1700,
      "digitSettleRepeat": 120,
      "leadHoldRepeat": 350
    },
    "easing": {
      "slap": "cubic-bezier(0.7, 0, 1, 1)",
      "drop": "cubic-bezier(0.55, 0, 1, 0.45)",
      "settle": "cubic-bezier(0.2, 0.8, 0.2, 1)",
      "swing": "cubic-bezier(0.34, 1.56, 0.64, 1)",
      "standard": "cubic-bezier(0.2, 0, 0, 1)",
      "bulb": "steps(1, end)"
    },
    "angle": { "sold": -9, "soldMiss": -11, "slapFrom": -16, "jolt": [3, -2, 1, 0], "sway": 1.5, "kick": 1.5 }
  }
}
```

---

## Image prompts

**(a) Mobile home**
> UI design mockup, flat, high fidelity, of a mobile game home screen in bright daylight on a flat pale sky-blue background (#E4F1FB). At the top centre, the logo: a red house-shaped sign outlined with small cream marquee bulbs reading GUESS THE PRICE. Below it, a bold near-black (#16181D) geometric sans-serif headline reading "Think you know what houses cost?". Below, a listing photo of an ordinary two-storey suburban house inside a white rounded card. Beneath the photo, a rectangular red (#D7263D) yard sign with a thin cream (#FFF4DC) inner border, on a white post, with bold cream capitals reading "FOR SALE" above a row of dark split-flap cells (#23262D) with cream condensed numerals reading "$???,???". Along the bottom, a flat green (#58B368) lawn band. Two buttons: near-black reading "PLAY 5 HOUSES", dark charcoal reading "TODAY'S HOUSE". Hard-edged flat shadows, no blurry glow gradients, no glass, no italic type.

**(b) Mobile game screen, mid-round**
> UI design mockup, flat, high fidelity, of a mobile game screen in bright daylight on a flat pale sky-blue background (#E4F1FB). Top left, a small logo: a red house-shaped sign outlined with small cream marquee bulbs reading GUESS THE PRICE. Below, a listing photo of an ordinary two-storey suburban house inside a white rounded card, with "Atlanta, GA" in bold near-black (#16181D) text on the card's bottom strip. Under it, a row of facts: "4 beds", "2.5 baths", "1,835 sqft". In the centre, a rectangular red (#D7263D) yard sign with a thin cream (#FFF4DC) inner border, hanging from a white bar, with bold cream capitals reading "FOR SALE" above a row of dark split-flap cells (#23262D) with cream numerals reading "$412,000". Below, a near-black slider rail with a round red thumb. At the bottom, a near-black button reading "LOCK IT IN". Flat hard-edged shadows, no blurry glow gradients.

**(c) Mobile reveal**
> UI design mockup, flat, high fidelity, of a mobile game reveal screen in bright daylight on a flat pale sky-blue background (#E4F1FB). Top left, a small logo: a red house-shaped sign outlined with small cream marquee bulbs reading GUESS THE PRICE. Below, a listing photo of an ordinary two-storey suburban house inside a white rounded card. Under it, a rectangular red (#D7263D) yard sign reading "FOR SALE" in cream capitals, with a yellow (#FFCE1F) banner slapped diagonally across those words reading "SOLD" in dark red (#8E1424) heavy capitals. Inside the sign, a row of dark split-flap cells (#23262D) with cream numerals reading "$465,000". Hanging beneath the sign on two hooks, a white panel reading "You $412,000" and "11% under". Beneath that, a smaller green (#12703F) panel reading "CLOSE" in white. At the bottom, a near-black (#16181D) button reading "NEXT HOUSE". Hard-edged flat shadows, no blurry glow gradients, no glass.

**(d) Mobile daily page**
> UI design mockup, flat, high fidelity, of a mobile game daily-challenge screen at night on a flat matte near-black background (#14171C). Across the top, a string of fourteen small flat round bulbs, ten lit cream (#FFF3CF) and four unlit. Below it, the logo: a red house-shaped sign outlined with small cream marquee bulbs reading GUESS THE PRICE. Below, a bold cream (#FFF4DC) geometric sans-serif headline reading "One house. One guess.". In the centre, a rectangular red (#D7263D) yard sign on a white post, its edge outlined with small lit cream bulbs, with bold cream capitals reading "FOR SALE" above a row of dark split-flap cells (#23262D) with cream numerals reading "$???,???". Along the bottom, a flat dark green (#1F4D33) lawn band. A cream button reading "OPEN TODAY'S HOUSE", and below it a small split-flap clock reading "06:56:02". Flat fills, hard edges, no blurry glow gradients, no glass, no curtains.

**(e) Desktop home, 16:10**
> UI design mockup, flat, high fidelity, of a desktop home page at 16:10 in daylight on a flat pale sky-blue background (#E4F1FB). Left column: the logo: a red house-shaped sign outlined with small cream marquee bulbs reading GUESS THE PRICE. Under it, a very large bold near-black (#16181D) sans-serif headline reading "Think you know what houses cost?", then two buttons: near-black reading "PLAY 5 HOUSES" and dark charcoal reading "TODAY'S HOUSE". In the right column, a large listing photo of an ordinary two-storey suburban house inside a white rounded card. Beside its lower left corner, a rectangular red (#D7263D) yard sign on a tall white post, reading "FOR SALE" in cream (#FFF4DC) capitals, with a yellow (#FFCE1F) banner slapped diagonally across reading "SOLD", and a row of dark split-flap cells reading "$465,000". A flat green (#58B368) lawn band runs along the bottom. Flat hard-edged shadows, no blurry glow gradients.

---

## Recommendation

Take B3 to a motion prototype of one screen (the game screen through the reveal) before generating a full asset set. The still images will undersell it: the idea is the slap, the jolt and the last digit, and the one open question (whether SOLD should land first or last) can only be answered by watching it.

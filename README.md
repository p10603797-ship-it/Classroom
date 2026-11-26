# Math Class

A small first-person game: **you are the math teacher**. Your class comes up
the stairs, along the hallway and in through the door, finds their desks and
sits down. Walk around the classroom, write on the chalkboard with the chalk in
your hand, and call on the students who put their hands up.

![Walking the classroom with chalk in hand](docs/screenshot.jpg)

| At the board | The view from the front |
| --- | --- |
| ![Writing on the chalkboard](docs/writing.jpg) | ![Looking out over the desks](docs/classroom.jpg) |

## Play

The game is a plain web page with no build step. It only needs to be served
over HTTP (opening `index.html` straight from disk will not work, because
browsers block module scripts and model files on `file://`).

With Node.js installed:

```bash
npm start
```

then open <http://localhost:8080>. Any other static file server works just as
well, for example `python3 -m http.server 8080`. To put it online, publish the
repository with GitHub Pages (or any static host): no configuration needed.

It needs a browser with WebGL 2. It has been tested in Chromium (the engine of
Chrome and Edge) with keyboard, mouse and touch input; Firefox and Safari use
the same standard features but have not been checked.

## Controls

| | Keyboard and mouse | Touch screen |
| --- | --- | --- |
| Walk | `W` `A` `S` `D` or arrow keys (`Shift` to hurry) | Left thumb |
| Look around | Mouse | Right thumb |
| Write | Hold the left mouse button while facing the board up close | Tap **Write on the board**, then draw with one finger |
| Close-up view for neat writing | `E` (and `E` again to step back) | **Write on the board** / **Step back** |
| Move along the board (close-up) | `A` `D`, or push the chalk to the edge of the screen | Two fingers, or the arrow buttons |
| Zoom (close-up) | Mouse wheel | Pinch |
| Chalk colours | `1` – `5` (or `Tab`) | Tap a chalk in the tray |
| Eraser | `Q`, or hold the right mouse button | Tap the eraser |
| Undo | `Z` | Tap undo |
| Wipe the whole board | `C` twice | Tap wipe twice |
| Call on a student with a hand up | Look at them and click | Tap them |
| Next problem on the lesson plan | `N` (`L` hides the card) | Tap the card |
| Pause | `Esc` | Pause button |
| Sound on/off, full screen | `M`, `F` | Pause screen |

The pause screen also has look speed, left- or right-handed writing and a
choice of skin tone for the hand.

## What's in it

- A class of students in Japanese school uniforms. They arrive one after
  another from the stairwell, walk the hallway, come in through the door
  (which opens for them and closes behind the last one), find their own desk,
  pull the chair out and sit down. They follow the lesson: they watch you, or
  the board while you write, glance at their notes, blink, chat now and then.
  A few seconds after you write a problem and stop, some put their hands up;
  call on one and they answer (not always correctly; the answer key is on
  your lesson card). They step round you if you are in the way, and say
  "Excuse me!" if you block the door. After the last problem the class is
  dismissed: they stand up, tuck their chairs in and leave, and a new class
  comes in when you start the next lesson.

- The classroom model, lit with sunlight through the windows and real-time
  shadows.
- Walking with collisions that are worked out from the model itself, so you
  slide along walls and can walk every aisle between the desks.
- A first-person hand holding the chalk (or the eraser). It reaches out so the
  tip of the chalk is exactly where the line appears.
- Chalk that behaves like chalk: quick strokes come out light and broken, slow
  ones solid, and one pass of the eraser leaves a faint ghost behind.
- A lesson plan card with freshly generated problems to put on the board, and
  the answer key (you are the teacher, after all).
- Sound made entirely in the browser: chalk, eraser, footsteps on the
  floorboards and the school chime.

## The students

The four student characters are VRoid Studio sample models by pixiv
(Sendagaya Shino and Sendagaya Shibu, Sakurada Fumiriya, and HairSample_Male,
who has swapped his hoodie for Fumiriya's uniform top and tie), which pixiv
released under CC0. Every student is one of them with their own hair colour,
skin tone and height. Their walking, standing and sitting animations come
from Quaternius's Universal Animation Library (also CC0), moved onto the VRoid
skeletons.

The sources are large (15-19 MB each, with no animations), so the game uses
converted copies in `assets/students/` (under 2 MB each): animations added,
unused face shapes removed, hair and body simplified, textures shrunk to WebP,
draw calls merged. To rebuild them (needs Node.js and Playwright):

```bash
npm install
npm install --no-save playwright && npx playwright install chromium
npm run students
```

`tools/students.manifest.json` lists the sources with their download addresses
and checksums; `tools/build-students.mjs` downloads them into `tools/sources/`
(not committed) and converts them with `tools/build-students.js` and
`tools/retarget.js` in a headless browser.

Without the student files the game still runs, with an empty classroom.

## How it is put together

```
index.html        the page: 3D canvas plus the HTML overlay (menus, chalk tray)
styles.css        look of the overlay
assets/           the classroom model (classroom.glb)
src/
  main.js         game loop and modes (menu, walking, at the board, paused)
  students.js     the class: arriving, finding seats, sitting, hands up, leaving
  cast.js         the students' bodies: looks, animation, head turning, hands
  navigation.js   path finding for students on the collision grid
  building.js     the doorway, the swinging door, the hallway, the seats
  config.js       measurements taken from the model, and tuning values
  world.js        loads the model; lights, shadows, sky; builds the collision map
  collision.js    2D collision map + distance field generated from the model
  player.js       walking and looking
  chalkboard.js   the writable chalk layer, eraser, undo
  hand.js         the first-person hand, chalk and eraser
  dust.js         chalk dust
  input.js        keyboard, mouse (pointer lock) and touch
  audio.js        synthesised sound effects
  lessons.js      the lesson plan problem generator
  ui.js           the HTML overlay
  three.js        single import point for three.js
vendor/           three.js, bundled into one file
tools/            local web server, the script that rebuilds vendor/, and the
                  student converter (build-students.*, retarget.js)
```

Two ideas do most of the work:

- **Collision from the model.** Every triangle of the model that sits at body
  height is flattened onto a 4 cm grid, and a distance field is computed from
  that grid. "How close is the nearest obstacle?" then becomes a lookup, which
  gives smooth sliding along walls and furniture without any hand-placed
  collision boxes.
- **Chalk as an amount, not a picture.** The board is covered by a few canvas
  tiles that store how much chalk is at each spot. A shader breaks that amount
  up against a fine grain texture, the way chalk only catches on the high
  points of a real board.

### Hosts that will not serve `.glb` files

Some hosts only serve text, scripts and images. For those, the game can read
the very same model as base64 text. Make the text copy:

```bash
base64 -w0 assets/classroom.glb > assets/classroom.glb.txt
```

and point the page at it in `index.html`:

```html
<div id="app" data-model="assets/classroom.glb.txt">
```

### Updating three.js

three.js is committed as a single bundled file so the game runs with no
install step. To move to another version, change it in `package.json` and run:

```bash
npm install
npm run vendor
```

### Debugging

`window.mathClass` in the browser console exposes the running game (player,
board, collision map and so on).

## Credits

- Students: VRoid Studio sample models "Sendagaya Shino", "Sendagaya Shibu",
  "Sakurada Fumiriya" and "HairSample_Male" by pixiv (VRoid Project),
  released under CC0 1.0 (see pixiv's pages for
  [Shino](https://vroid.pixiv.help/hc/en-us/articles/360013482714),
  [Shibu](https://vroid.pixiv.help/hc/en-us/articles/360012381793) and
  [Fumiriya](https://vroid.pixiv.help/hc/en-us/articles/360014788554), and
  its list of [CC0 models](https://vroid.pixiv.help/hc/en-us/articles/4402614652569);
  the licence is also written into each model file). These are older samples;
  pixiv's newer sample models (AvatarSample_A and later) have different terms
  and are not used here. Converted copies in `assets/students/`.
- Student animations: [Universal Animation Library](https://quaternius.com)
  by Quaternius, CC0 1.0, retargeted onto the students.
- Classroom model: ["Classroom"](https://sketchfab.com/3d-models/classroom-d4553cc2008242849214e4cbf8ad8551)
  by [Pino_156](https://sketchfab.com/titi_156), licensed under
  [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). The file itself
  is unchanged; when it loads, the game adjusts a few materials (glass,
  curtains, ceiling lights), cuts a doorway into the wall behind the door so
  the door can open, and adds a hallway outside it.
- [three.js](https://threejs.org) (MIT License), bundled in `vendor/`.
- Fonts: Fredericka the Great and Patrick Hand (SIL Open Font License), loaded
  from Google Fonts.

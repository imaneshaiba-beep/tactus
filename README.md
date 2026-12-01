# Tactus

An instrument you play in the air. Pinch the empty space, stretch, release: a string appears. Pinch with both hands and it stretches between them. Sweep your hand across it and it sings.

Tactus is the first piece of *Résonance*, a series of interactive sound installations.

**Live demo:** https://shaiba-imane-tactus.vercel.app

## Overview

- Two-hand tracking with MediaPipe Hand Landmarker, running entirely in the browser: the camera feed is analysed on the device and never recorded.
- Real-time sound synthesis with the Web Audio API, no audio files: every note is computed on the fly (Karplus-Strong plucked string), then sent through stereo panning, convolution reverb and a ping-pong delay.
- Musical scales so that every string sounds in tune, an ambient rain mode and audio recording.
- WebGL2 fluid simulation on the home title, animated loading screen.
- Works on desktop and mobile, with mouse and touch as an alternative to the camera.

## Controls

| Input | Action |
|---|---|
| Pinch, stretch, release | create a string |
| Pinch with both hands | stretch a string between them |
| Sweep across a string | play it |
| Space | strum |
| ← / → | change scale |
| R | rain |
| H | hand tracking on / off |
| Z or Backspace | remove the last string |
| C | clear all |
| F | fullscreen |

## Tech stack

HTML, CSS, vanilla JavaScript · Web Audio API · WebGL2 · MediaPipe Tasks Vision

## Project structure

```
index.html        page, layout and UI
js/stage.js       strings, interaction and rendering
js/sound.js       audio engine (synthesis, effects, recording)
js/hands.js       two-hand tracking module
js/liquid.js      WebGL2 fluid effect on the title
js/loader.js      loading screen
```

## Run locally

No build step. Serve the folder with any static server, for example:

```bash
npx serve .
```

The camera requires `https://` or `localhost`.

## Deployment

Static site hosted on Vercel.

---

© 2026 Shaiba Imane. All rights reserved.

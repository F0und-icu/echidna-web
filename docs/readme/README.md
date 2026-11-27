# README visual assets

The cover and architecture diagrams are original SVG illustrations. The small
moving lights show conceptual connections, not live model traffic or task state.
The workspace and Command Map PNGs are unaltered screenshots from the isolated
offline CLI demo.

## Rebuild animations

From the repository root, with dependencies installed, Chromium and `ffmpeg` on
the local machine:

```sh
node docs/readme/render.mjs --chrome /path/to/chrome
```

Append `banner`, `architecture` or `architecture-mobile` to rebuild just one.
The renderer captures each SVG's eight-second SMIL loop at 12 fps, writes a
complete first-frame PNG and encodes a shared-palette GIF. An opaque ink-colored
background lets GIF reuse unchanged pixels instead of clearing every frame.

GIF is used for animation on GitHub; SVG source animation is not required for
the README to work. Explicit static-image links are provided in the README.
The two `capabilities` SVGs are static, with separate desktop and mobile layouts.
All fonts use local system fallbacks. No runtime or application build is changed.

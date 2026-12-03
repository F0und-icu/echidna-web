# README visual assets

The current artwork follows the shared-task-graph design: the main Session
plans and reviews; a reusable child pool claims work; acceptance unlocks
dependencies. Web owns coordination, and each native Session has one AgentLoop.

| Asset | Source |
| --- | --- |
| `banner*.svg` / GIF / PNG | Original workflow illustration: graph, review loop and reusable Sessions. |
| `capabilities*.svg` | Original diagrams of graph work, per-Session model choices, editable Agent content and request/response inspection. |
| `architecture*.svg` / GIF / PNG | Original ownership diagram: Web graph state, native Session loops, configured models and local tools. |
| `workspace.png` | Unaltered screenshot of the current UI with the isolated native CLI demo and deterministic local Provider. |
| `command-map.png` / `session-detail.png` | Unaltered screenshots of the current Task Map and child conversation UI using an isolated browser projection fixture with five tasks and two children. |

Screenshots contain offline example data. The map screenshot demonstrates
presentation, not execution by a real model; protocol and real model acceptance
are documented separately in [task-graph.md](../task-graph.md). No user project,
conversation or authentication data is included. Moving lights in illustrations
show conceptual connections, not measured traffic, speed or task progress.

## Rebuild animations

From the repository root, with dependencies installed, Chromium and `ffmpeg` on
the local machine:

```sh
node docs/readme/render.mjs --chrome /path/to/chrome
```

Append `banner`, `banner-mobile`, `architecture` or `architecture-mobile` to
rebuild just one. The same renderer can export the companion Harness cover:

```sh
node docs/readme/render.mjs --chrome /path/to/chrome \
  --source /path/to/echidna-agent/assets/readme-banner.svg
```

An explicit source writes its GIF and `-still.png` beside that SVG.
The renderer captures each SVG's eight-second SMIL loop at 12 fps, writes a
complete first-frame PNG and encodes a shared-palette GIF. An opaque ink-colored
background lets GIF reuse unchanged pixels instead of clearing every frame.

GIF is used for animation on GitHub; SVG source animation is not required for
the README to work. Explicit static-image links are provided in the README.
The README selects static images for reduced-motion preferences and dedicated
mobile artwork for narrow screens. Static-image links also work independently
of those browser preferences. The two `capabilities` SVGs are static, with
separate desktop and mobile layouts. All fonts use local system fallbacks.
No runtime or application build is changed; Chromium and ffmpeg are authoring
tools, not installed workbench dependencies.

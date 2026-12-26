# Third-party notices: motion effects

The web app draws three effects with packages from libraries.dev (repository
https://github.com/Jakubantalik/Libraries.dev, author Jakub Antalik). Each is pinned to an exact version in
`package.json` and loaded only when its moment first comes (`web/src/ui/motion`, chunks `DictationSceneLive`, `WaveLive`, `ThinkingOrbLive`).

Checked on 14 December 2026:

| Package            | Version | Licence in the repository                 | Licence on npm | Run-time dependencies         | Paid tier or key at run time | Gzipped size added (lazy chunk) | Used for                          |
| ------------------ | ------- | ----------------------------------------- | -------------- | ----------------------------- | ---------------------------- | ------------------------------- | --------------------------------- |
| `voice-ring`       | 0.2.0   | MIT (`packages/voice-ring/LICENSE`)       | MIT            | none (peer: react, react-dom) | no                           | about 18 kB                     | dictation scene, ring type `mono` |
| `distortion-waves` | 0.1.0   | MIT (`packages/distortion-waves/LICENSE`) | MIT            | none (peer: react, react-dom) | no                           | about 27 kB                     | the wave when a thought is saved  |
| `thinking-orbs`    | 0.3.2   | MIT (`packages/thinking-orbs/LICENSE`)    | MIT            | none (peer: react)            | no                           | about 10 kB                     | Catalyst's waiting mark           |

- The repository's root `LICENSE` is MIT as well. `LICENSE-MODEL.md` in that repository covers only the
  machine-learning models (Magnetic UI, Voice position, Mood recognition) and their kits; it says the libraries
  are MIT and not covered by it. amemo uses no model and no paid feature (Studio, emotion models).
- The published tarballs contain each package's `LICENSE` (MIT, Copyright (c) 2026 Jakub Antalik). Their code
  makes no network requests.

Checked and not used:

- `bot-avatars` 0.2.2 (same repository, MIT on npm and in `packages/bot-avatars/LICENSE`, no run-time
  dependencies). It was built in and then removed at the owner's decision: Catalyst gets its own crystal figure
  instead of a library avatar. Until then its place shows the app's crystal glyph.
- Liquid Glass (https://github.com/bilalgursen/liquid-glass, MIT, Copyright (c) 2026 Bilal Abdullah Gürşen).
  Tried on the quick-capture popup: over the dimmed page the glass took a dark tone in the light theme and the
  form's secondary text could not be read; in the dark theme the text behind the popup showed through. The owner
  then decided against glass surfaces; none of its files or dependencies are in the app.

## MIT License (the three packages above)

```
MIT License

Copyright (c) 2026 Jakub Antalik

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

# Third-party notices: the shared editor

One text for two people (`web/src/features/live/collab.ts`, loaded only when a shared text opens) uses Yjs. Each
package is pinned to an exact version in `package.json`; the server holds the same document with pycrdt (MIT).

Checked on 26 December 2026:

| Package             | Version  | Licence on npm | Run-time dependencies               | Used for                                   |
| ------------------- | -------- | -------------- | ----------------------------------- | ------------------------------------------ |
| `yjs`               | 13.6.33  | MIT            | `lib0`                              | the shared document of the text            |
| `y-codemirror.next` | 0.3.6    | MIT            | `lib0` (peers: yjs, @codemirror/*)  | the CodeMirror 6 editor bound to the text  |
| `y-protocols`       | 1.0.7    | MIT            | `lib0` (peer: yjs)                  | cursors and names of the others            |
| `lib0`              | 0.2.121  | MIT            | `isomorphic.js`                     | encoding of the above                      |
| `isomorphic.js`     | 0.2.5    | MIT            | none                                | the same code in the browser and in tests  |

All are Copyright (c) Kevin Jahns and contributors. They make no network requests of their own: the app sends the
changes through its own channel (`POST /api/v1/live`).


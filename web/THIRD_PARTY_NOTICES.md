# Third-party notices: motion effects

The web app draws four effects with packages from libraries.dev (repository
https://github.com/Jakubantalik/Libraries.dev, author Jakub Antalik). Each is pinned to an exact version in
`package.json` and loaded only when its moment first comes (`web/src/ui/motion`, chunks `fx-*`).

Checked on 14 December 2026:

| Package            | Version | Licence in the repository                 | Licence on npm | Run-time dependencies         | Paid tier or key at run time | Gzipped size added (lazy chunk) | Used for                         |
| ------------------ | ------- | ----------------------------------------- | -------------- | ----------------------------- | ---------------------------- | ------------------------------- | -------------------------------- |
| `voice-ring`       | 0.2.0   | MIT (`packages/voice-ring/LICENSE`)       | MIT            | none (peer: react, react-dom) | no                           | about 23 kB                     | dictation ring, type `mono`      |
| `distortion-waves` | 0.1.0   | MIT (`packages/distortion-waves/LICENSE`) | MIT            | none (peer: react, react-dom) | no                           | about 32 kB                     | the wave when a thought is saved |
| `thinking-orbs`    | 0.3.2   | MIT (`packages/thinking-orbs/LICENSE`)    | MIT            | none (peer: react)            | no                           | about 8 kB                      | Catalyst's waiting mark          |
| `bot-avatars`      | 0.2.2   | MIT (`packages/bot-avatars/LICENSE`)      | MIT            | none (peer: react)            | no                           | about 64 kB                     | Catalyst's avatar                |

- The repository's root `LICENSE` is MIT as well. `LICENSE-MODEL.md` in that repository covers only the
  machine-learning models (Magnetic UI, Voice position, Mood recognition) and their kits; it says the libraries
  are MIT and not covered by it. amemo uses no model and no paid feature (Studio, emotion models).
- The published tarballs contain each package's `LICENSE` (MIT, Copyright (c) 2026 Jakub Antalik). Their code
  makes no network requests.

Not used: Liquid Glass (https://github.com/bilalgursen/liquid-glass, MIT, Copyright (c) 2026 Bilal Abdullah
Gürşen). Its glass card was tried on the quick-capture popup and left out: over the dimmed page the glass took a
dark tone in the light theme and the secondary text of the form could not be read; in the dark theme the text
behind the popup showed through. Its own documentation advises a plain card for long text and forms.

## MIT License (the four packages above)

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

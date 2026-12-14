# Provider marks

One file per provider, named by the provider id of `GET /keeper/providers` (`claude.svg`, `chatgpt.svg`,
`openai.svg`, `opencode.svg`, `antigravity.svg`). `web/src/ui/ProviderMark.tsx` puts the file inside the 32 px tile
of the provider row and a 20 px tile in the agent picker and before the author of a record written by a model of that
provider (`providerOfAgent`); a provider without a file gets the neutral agent mark.

Where each file came from, under which licence or terms, and why `antigravity.svg` is still the neutral placeholder:
[NOTICE.md](NOTICE.md). Keep NOTICE.md in step with every change here.

Rules:

- The brand's rules (clear space, colour, minimum size, licence) come first; marks only name the service. Prefer the
  provider's own brand or press page when its terms allow this use, otherwise an open icon set that states a licence
  for the icon data (Simple Icons, CC0). Never redraw, distort, combine or recolour a mark beyond the brand's rules.
- The SVG is drawn inline (keep `aria-hidden="true"` and `focusable="false"` on its root: the provider name is next to
  it) and fitted into a 20 × 20 box without distortion, at the same optical size as the others (set the `viewBox`).
- A single-colour mark that would vanish on one of the tiles uses `currentColor` (the text colour of the theme); a
  full-colour mark keeps its own colours.
- If the dark theme needs the brand's light variant, add it as `<id>.dark.svg`; it replaces `<id>.svg` in the dark
  theme.

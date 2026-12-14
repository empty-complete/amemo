# Provider marks

One file per provider, named by the provider id of `GET /keeper/providers` (`claude.svg`, `chatgpt.svg`,
`openai.svg`, `opencode.svg`, `antigravity.svg`). `web/src/ui/ProviderMark.tsx` puts the file inside the 32 px tile
of the provider row (and a 20 px tile where a model is named); a provider without a file gets the neutral agent mark.

Every file here is now the same **neutral placeholder** (the agent mark of the amemo icon set), not a brand logo.

To use an official brand mark, replace the provider's file with the SVG from that brand's own kit:

- `claude.svg` — the Claude mark from Anthropic's brand kit;
- `chatgpt.svg` and `openai.svg` — the ChatGPT / OpenAI mark from OpenAI's brand kit (Codex uses the same mark);
- `opencode.svg` — the OpenCode mark from the OpenCode project;
- `antigravity.svg` — the Antigravity mark from Google's brand kit.

Rules:

- The kit's rules (clear space, colour, minimum size, licence) come first; marks only name the service.
- The SVG is drawn inline (keep `aria-hidden="true"` on its root: the provider name is next to it), fitted into a 20 × 20 box without distortion. `currentColor` follows the text colour of
  the theme; a full-colour mark keeps its own colours.
- If the dark theme needs the kit's light variant, add it as `<id>.dark.svg`; it replaces `<id>.svg` in the dark
  theme.

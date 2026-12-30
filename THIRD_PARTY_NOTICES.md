# Third-Party Notices

ds-factory bundles the following third-party skill documents under `skills/<name>/`. Each skill is pinned to an exact upstream commit and its bundled files are checksummed in `skills.lock.json` (verified by `ds-factory doctor`). Only the files needed as agent instructions and references are vendored; upstream helper scripts and data that could not be redistributed or would require extra runtimes are omitted as noted.

| Bundled skill | Upstream repository | Commit | License | License file in package |
| --- | --- | --- | --- | --- |
| `frontend-design` | [anthropics/skills](https://github.com/anthropics/skills) | `719bc4d770751e89b8937629f83a2f87bcdef070` | Apache-2.0 | `skills/frontend-design/LICENSE.txt` |
| `ui-ux-pro-max` | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | `c5bf3c9af7498dd38ffc0cf74b3c244208d42ea6` | MIT (SKILL.md + references only; helper scripts/data omitted) | `skills/ui-ux-pro-max/LICENSE` |
| `to-spec` | [mattpocock/skills](https://github.com/mattpocock/skills) | `558baad362af1352fb24c7998d758ba15ed8d581` | MIT | `skills/to-spec/LICENSE` |
| `frontend-ui-engineering` | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) | `abeb209c43eb9fff62ab078d48c16d8d11d6257c` | MIT | `skills/frontend-ui-engineering/LICENSE` |
| `code-review-and-quality` | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) | `abeb209c43eb9fff62ab078d48c16d8d11d6257c` | MIT | `skills/code-review-and-quality/LICENSE` |
| `accessibility` | [addyosmani/web-quality-skills](https://github.com/addyosmani/web-quality-skills) | `afa8da942115f2961fdbfa80807ea0b232ff6c00` | MIT | `skills/accessibility/LICENSE` |
| `web-design-guidelines` | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) | `18e8440f8e9eebe072fe1617bf19af957e942a97` | MIT | no standalone LICENSE in the upstream skill folder; MIT text below |
| `vercel-react-best-practices` | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) | `18e8440f8e9eebe072fe1617bf19af957e942a97` | MIT | no standalone LICENSE in the upstream skill folder; MIT text below |

## Apache-2.0

`frontend-design` is licensed under the Apache License, Version 2.0. The full license text is bundled at `skills/frontend-design/LICENSE.txt` and is also available at <https://www.apache.org/licenses/LICENSE-2.0>.

Source: <https://github.com/anthropics/skills>, commit `719bc4d770751e89b8937629f83a2f87bcdef070`.

## MIT

The following skills are licensed under the MIT License. Their copyright notices are:

- `ui-ux-pro-max`: Copyright (c) 2024 Next Level Builder (full text in `skills/ui-ux-pro-max/LICENSE`).
- `to-spec`: Copyright (c) 2026 Matt Pocock (full text in `skills/to-spec/LICENSE`).
- `frontend-ui-engineering`, `code-review-and-quality`: Copyright (c) 2025 Addy Osmani (full text in each skill's `LICENSE`).
- `accessibility`: Copyright (c) 2026 Addy Osmani (full text in `skills/accessibility/LICENSE`).
- `web-design-guidelines`, `vercel-react-best-practices`: Copyright (c) Vercel, Inc. (upstream repository is `vercel-labs/agent-skills`).

The MIT License text applicable to these skills:

```text
MIT License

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

## Notes on bundled skill subsets

- `web-design-guidelines`: the upstream skill fetches guidelines from the network at run time. The bundled copy is self-contained: `references/command.md` is a pinned snapshot of the guidelines, and `SKILL.md` instructs the agent to read that local file instead of fetching from the network. `UPSTREAM_README.md` is retained for attribution.
- `vercel-react-best-practices`: the bundled copy includes `SKILL.md`, `REFERENCE.md`, `rules/**`, `metadata.json` and `UPSTREAM_README.md` for attribution.
- `ui-ux-pro-max`: only `SKILL.md`, `LICENSE` and the Markdown reference files that require no helper runtime are bundled. Upstream scripts and searchable data files are not included, and the role prompt tells agents not to run missing helper scripts.
- `to-spec`: the upstream skill ships additional agent metadata (`agents/openai.yaml`) and may reference external issue trackers. The ds-factory's `spec-writer` role prompt overrides tracker, publishing and user-interview steps and writes only a local `spec.md`.

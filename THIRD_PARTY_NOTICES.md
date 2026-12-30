# Third-party notices

The kit's own files are under the MIT licence (`LICENSE`). These libraries are not the kit's. Each keeps its own licence,
which is beside it in `kit/template/ui/vendor/` and goes with it into every app.

| Library | Version | Licence | Folder |
|---|---|---|---|
| vega | 6.4.0 | BSD-3-Clause | `vega/` |
| vega-lite | 6.5.0 | BSD-3-Clause | `vega-lite/` |
| vega-interpreter | 1.2.1 | BSD-3-Clause | `vega-interpreter/` |
| axe-core | 4.14.1 | MPL-2.0 | `axe-core/` |

They are unchanged: `kit/vendor.json` holds the address each one came from and its SHA-256, and the tests compare them.
axe-core is under the MPL-2.0: an app under any licence may carry it, but a changed copy of its files stays under the MPL-2.0,
its source available. Only the page's accessibility check loads it.

What `pnpm install` downloads (Hono, tsx, esbuild, Vitest, TypeScript and the rest) is not in this repository:
`pnpm licenses list` in an app lists their licences.

One more is in the shared code. `kit/web/src/client/characters-data.js` is made from the character of BoneDry, by wrong-nebula,
under the MIT licence: its body, its bones and two of its movements, packed. `characters-LICENSE.txt` is beside it and goes with
it into every app.

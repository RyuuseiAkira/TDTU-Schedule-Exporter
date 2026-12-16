# Repository instructions

## Extension version

Bump the patch version once for each repository update unless the user specifies a different version. Read the current version from `manifest.json`. Keep `package.json`, the version badges in `popup.html` and `collection.html`, and current version mentions in the READMEs, `PRODUCT.md`, and `docs/ARCHITECTURE.md` in sync. Run `npm test` to verify the packaged versions.

## Browser Support

- **Minimum versions:** Chrome/Edge `>= 123` (`manifest.json:minimum_chrome_version = "123"`), Firefox `>= 140.0` (`build.js`), Firefox Android `>= 142.0`.
- **Native baseline:** Adopt Baseline `<= Chrome 123` web platform and MV3 Promise APIs natively (no runtime polyfills, zero bundler, no Chrome 105-110 callback shims).
- **Post-123 features:** Allowed only with a `<= 20`-line zero-dependency fallback or clean graceful degradation.

<!-- CODEGRAPH_START -->
## CodeGraph

In repositories indexed by CodeGraph (a `.codegraph/` directory exists at the repo root), reach for it BEFORE grep/find or reading files when you need to understand or locate code:

- **MCP tool** (when available): `codegraph_explore` answers most code questions in one call — the relevant symbols' verbatim source plus the call paths between them, including dynamic-dispatch hops grep can't follow. Name a file or symbol in the query to read its current line-numbered source. If it's listed but deferred, load it by name via tool search.
- **Shell** (always works): `codegraph explore "<symbol names or question>"` prints the same output.

If there is no `.codegraph/` directory, skip CodeGraph entirely — indexing is the user's decision.
<!-- CODEGRAPH_END -->

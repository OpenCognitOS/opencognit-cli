# Releasing

1. Run the real-model eval for the providers that changed (`npm run eval`, see TESTING.md).
2. Bump the version: `npm version patch` (or `minor`), which also creates the tag.
3. `git push --follow-tags`. The Release workflow tests, builds and publishes the tag to npm
   with provenance (npm trusted publishing, no token in the repository).

The installers in `install/` are served from opencognit.com (`/cli.sh`, `/install.ps1`) and install
the npm package, so a new npm release is all users need.

## One-time setup

- npm package `opencognit` exists (first publish by hand from a real terminal: `npm publish --access public`).
- npmjs.com → package → Settings → Trusted publishing → GitHub Actions: organization `OpenCognitOS`,
  repository `opencognit-cli`, workflow `release.yml`.
- opencognit.com serves `install/install.sh` as `/cli.sh` and `install/install.ps1`; `/install.sh` there chooses between CLI and Mac app.

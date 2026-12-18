# Contributing to Kofra

Thanks for helping. Bug reports, fixes, docs and new ideas are all welcome.

## Before you start

- **Found a bug?** Open an issue with what you did, what you expected and what happened. Include the Kofra version
  and how you installed it (`.deb`, `.msi`, Docker or from source).
- **Want to build something larger than a fix?** Open an issue first so we can agree on the approach before you spend
  time on it.
- **Found a security problem?** Please don't open a public issue. Use GitHub's private vulnerability reporting on this
  repository instead.

## Run it locally

You need Node.js 22 or newer.

```bash
git clone https://github.com/vineetjk/kofra && cd kofra
npm ci
npm run dev:demo      # http://localhost:8080 with sample apps
```

The web UI in `apps/web/public` has no build step: refresh the browser after a change. Kofra Desktop is a Rust and
Tauri app in `apps/desktop-rs`, and the VS Code extension is in `apps/vscode`.

## Before you send a pull request

```bash
npm test              # server, sign-in, publishing and catalogue tests
npm run typecheck
```

If you changed Kofra Desktop, also run `cargo fmt`, `cargo clippy` and `cargo test` in `apps/desktop-rs/src-tauri`.

- Keep each pull request to one change, and say what a user would notice before and after it.
- Add or update tests for behaviour you change, and update the docs in `docs/` when something visible changes.
- UI changes follow the [UI rules](https://vineetjk.github.io/kofra/contributing/ui-rules): colours, fonts and radii
  come from the store theme (`--kofra-*` CSS variables).

Every pull request runs the tests, code checks, the docs build and a dependency review. They all need to pass before
it can be merged.

More detail, including the architecture and how releases are made, is in the
[contributor guide](https://vineetjk.github.io/kofra/contributing/development).

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).

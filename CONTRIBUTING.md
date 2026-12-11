# Contributing to 900Image

Thank you for helping make capable creative software available regardless of income, location, connectivity, or hardware. 900Image welcomes first-time and experienced open-source contributors.

Please follow our [Code of Conduct](CODE_OF_CONDUCT.md). For vulnerabilities, use the private process in [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Before You Start

- For bug fixes, documentation, tests, translations, accessibility, and small performance improvements, a focused pull request is welcome.
- For new tools, architectural changes, dependency additions, file-format changes, or major UI work, open an issue first so maintainers and contributors can align on scope.
- Check existing issues and pull requests to avoid duplicate work.
- Keep changes narrow. Unrelated cleanup makes review and release verification harder.

## Development Setup

1. Fork and clone the repository
2. Use a supported Node.js release: 20.19+, 22.12+, or 24+
3. Run `npm install`
4. Run `npm run dev` to start the dev server
5. Make your changes
6. Run `npm run check` to verify types
7. Run `npm run test` to verify tests pass
8. Run `npm run build` to verify the production and PWA build

## Pull Request Process

Read the [architecture guide](docs/architecture.md) for editor state, persistence and resource limits. Run `npm run test:coverage` for the library report. Use the [browser workflows](docs/release/0.9.0-rc.2-validation-matrix.md) for changes involving pixels, recovery, input or service workers.

1. Create a feature branch from `main`
2. Make your changes with clear, focused commits
3. Ensure `npm run check`, `npm run test`, and `npm run build` pass
4. Update documentation if behavior, workflows, public APIs, or contributor expectations change
5. Open a pull request with a clear description of the changes

## Code Style

- Follow the existing TypeScript and Svelte 5 patterns
- Use Svelte 5 runes (`$state`, `$props`, `$effect`, `$derived`) — no stores from `svelte/store`
- Use callback props instead of `createEventDispatcher` for component communication
- Keep components small and focused
- Use TailwindCSS utility classes for styling
- Prefer the smallest change that preserves the privacy, offline, accessibility, and resource-safety invariants below

## Release Guardrails

- Route new image, PSD, project, export, print, batch, and canvas allocation paths through `src/lib/utils/limits.ts`.
- Treat project files, pasted images, drag-and-drop files, and batch files as untrusted input.
- Do not add project import behavior that can load `http:`, `https:`, SVG, or other external layer references.
- Add regression tests when changing undo/redo, project serialization, autosave, export, or import behavior.
- Keep user-facing failures visible with toasts or the runtime error fallback; avoid console-only failures for production workflows.
- Do not add telemetry, analytics, remote fonts, CDN runtime dependencies, or image-upload behavior without prior public design discussion.
- Preserve code splitting for optional heavy parsers and keep the initial editor bundle small.

## Pull Request Checklist

- The change has focused tests for new behavior and regressions.
- `npm run check`, `npm run test`, and `npm run build` pass locally.
- User-visible behavior and contributor workflows are documented.
- New input or allocation paths use the shared validation and resource-budget helpers.
- The pull request explains the user problem, the chosen approach, and any remaining limitations.
- The diff contains no generated build output, local files, secrets, or unrelated formatting churn.

## Accessibility

900Image should be usable by everyone. When adding UI components:

- Associate labels with their controls
- Ensure keyboard navigation works
- Test with screen readers when possible

## License

By contributing, you agree that your contributions will be licensed under the GPL-3.0-or-later license.

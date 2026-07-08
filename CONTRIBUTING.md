# Contributing to 900Image

Thank you for your interest in contributing to 900Image! This document outlines the process for contributing to the project.

## Development Setup

1. Fork and clone the repository
2. Run `npm install`
3. Run `npm run dev` to start the dev server
4. Make your changes
5. Run `npm run check` to verify types
6. Run `npm run test` to verify tests pass
7. Run `npm run build` to verify the build passes

## Pull Request Process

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

## Release Guardrails

- Route new image, PSD, project, export, print, batch, and canvas allocation paths through `src/lib/utils/limits.ts`.
- Treat project files, pasted images, drag-and-drop files, and batch files as untrusted input.
- Do not add project import behavior that can load `http:`, `https:`, SVG, or other external layer references.
- Add regression tests when changing undo/redo, project serialization, autosave, export, or import behavior.
- Keep user-facing failures visible with toasts or the runtime error fallback; avoid console-only failures for production workflows.

## Accessibility

900Image should be usable by everyone. When adding UI components:

- Associate labels with their controls
- Ensure keyboard navigation works
- Test with screen readers when possible

## License

By contributing, you agree that your contributions will be licensed under the GPL-3.0-or-later license.

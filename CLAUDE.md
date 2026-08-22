# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Context Builder is a VS Code extension that aggregates a project's source files into a single structured document (markdown or XML) for use as LLM context. It supports watch mode, multiple named profiles, `.gitignore`-aware filtering, and token counting.

## Commands

- `npm run compile` — type-check, lint, and build with esbuild (dev)
- `npm run watch` — parallel esbuild + tsc watch mode
- `npm run package` — production build (used by `vscode:prepublish`)
- `npm run check-types` — `tsc --noEmit`
- `npm run lint` — ESLint on `src`
- `npm run format` / `npm run check-format` — Prettier write/check
- `npm test` — compiles tests, compiles, lints, then runs `vscode-test`
  - Test source: `src/test/extension.test.ts`; compiled to `out/` via `compile-tests`/`watch-tests`
- `task reinstall` — packages a VSIX with `vsce` and force-installs it into the local VS Code
- `task codequality` — runs fmt + check-types + lint together

There is no single-test-file runner script; `@vscode/test-cli` config lives in `.vscode-test.mjs` if narrowing the test run is needed.

## Architecture

Entry point `src/extension.ts` manages extension lifecycle around a **session** concept, since the extension operates on one workspace folder at a time in multi-root workspaces:

- On activation, a global `StatusBar` is created immediately (visible even before a workspace is selected).
- `startSession(workspaceRoot)` tears down the previous session's disposables and constructs a fresh `ConfigManager` + `Watcher` scoped to the chosen root, then registers commands against a **session-scoped proxy `ExtensionContext`** (its `subscriptions` array is the per-session disposable list, not the real one — this lets a workspace switch cleanly dispose everything from the prior session without touching the global status bar). Do not spread the real `vscode.ExtensionContext` object elsewhere in the codebase — the proxy exists specifically because that triggers a crash via proposed-API access (see comment in `extension.ts`).
- The active workspace root is persisted in `workspaceState` under `KEY_SELECTED_WORKSPACE` (`src/utils/constants.ts`) and re-validated against current `workspaceFolders` on next activation.

Core modules (`src/core/`):

- `ConfigManager.ts` — reads/writes/validates `.vscode/context-config.json` (`ContextConfig` = `FileConfig` + active profile/watcher state), manages profile CRUD, and watches the config file itself for external edits.
- `FileResolver.ts` — resolves a profile's `include`/`exclude`/`forceInclude` globs (via `fast-glob`/`micromatch`) plus `.gitignore` rules (via `ignore`) into a concrete file list, applying `maxFileSizeKB`/`maxTotalFiles` limits.
- `ContextBuilder.ts` — takes the resolved file list and renders the output document (markdown or XML, per `ProfileOptions.outputFormat`), optionally injecting a file tree and preamble.
- `TokenCounter.ts` — estimates token count via `js-tiktoken` (`cl100k_base`), keyed by `tokenizerModel`.
- `SelectionMatcher.ts` — the single-path counterpart of `FileResolver`: answers "would this path be in the build?" for one file, plus a cheap structural verdict for a whole directory (`fastDirState`) so the tree view never walks `node_modules`-sized subtrees.
- `SelectionEditor.ts` — turns tree-view checkbox toggles into `include`/`forceInclude` edits (`exclude` is manual-only; see README's "File Picker").
- `Watcher.ts` — owns the `WatcherState` state machine (`Idle → Watching → Debouncing → Building`, see `src/types/state.ts`), debounces file system events (`debounceMs`), and orchestrates `FileResolver` + `ContextBuilder` + `TokenCounter` on each build. Exposes `onStateChange`/`onBuildFinished` events consumed by `StatusBar`.

UI modules (`src/ui/`):

- `Commands.ts` — registers all `context-builder.*` commands (see `package.json` contributes.commands) against the session context; this is where user-facing flows (create/remove profile, select format, build once, etc.) live.
- `FileTreeProvider.ts` — the checkbox tree in the `context-builder` activity bar container; renders the unfiltered workspace, resolves checkbox state via `SelectionMatcher`, and persists toggles through `ConfigManager.updateProfilePatterns`.
- `StatusViewProvider.ts` — the read-only "Overview" tree view below the file tree (watching state, monitored workspace folder, active profile); repaints on `Watcher` state/build events and config changes.
- `StatusBar.ts` — renders the global status bar item from `WatcherState` + current profile/format/file-count; state text mirrors what's described in the README's "Status Bar" section.

Types (`src/types/`): `config.ts` defines the on-disk/config-model shapes (`GlobalSettings`, `Profile`, `ProfileOptions`, `ContextConfig`); `state.ts` defines runtime state (`WatcherState`, `BuildStats`).

Config file shape and options are documented in `README.md` under "Configuration" — treat that as the source of truth for `context-config.json` semantics rather than re-deriving it from code when explaining behavior to users.

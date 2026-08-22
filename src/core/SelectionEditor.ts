import * as mm from 'micromatch';
import { Ignore } from 'ignore';
import { Profile } from '../types/config';
import { SelectionMatcher, patternMayReachInto } from './SelectionMatcher';
import { toPosix } from '../utils/paths';

export interface PatternLists {
  include?: string[];
  exclude?: string[];
  forceInclude?: string[];
}

export interface SelectionToggle {
  /** Workspace-relative POSIX path, no leading `./`. */
  relPath: string;
  isDirectory: boolean;
  selected: boolean;
}

/** A path that stayed selected after its `include` entries were removed, and why. */
export interface BlockedUnselect {
  relPath: string;
  patterns: string[];
}

export interface ToggleResult {
  include: string[];
  forceInclude: string[];
  blocked: BlockedUnselect[];
}

/**
 * Translates checkbox toggles into edits of the profile's `include`/`forceInclude` lists.
 *
 * Checking a path lists it, unchecking removes that listing again — unchecking is
 * "stop listing this path", not "exclude it". `exclude` is therefore never written here:
 * it stays a manual, hand-edited override.
 *
 * A path that `include` alone cannot bring in — because `.gitignore`, `exclude` or a
 * hardcoded exclude drops it — is written to `forceInclude`, the only list that outranks them.
 *
 * A path that a broader glob still pulls in cannot be unchecked this way; it is reported via
 * `blocked` so the caller can tell the user to edit the config by hand.
 */
export function applyToggles(
  profile: Profile,
  gitIgnoreParser: Ignore | null,
  toggles: SelectionToggle[],
): ToggleResult {
  let include = [...profile.include];
  let forceInclude = [...profile.forceInclude];
  const blocked: BlockedUnselect[] = [];

  for (const toggle of toggles) {
    const relPath = toPosix(toggle.relPath);
    // A directory is written as one `dir/**` pattern instead of one entry per file.
    const pattern = toggle.isDirectory ? `${relPath}/**` : relPath;

    // Any previous entry for this path (and, for a directory, for its contents) is superseded.
    include = dropCovered(include, relPath, toggle.isDirectory);
    forceInclude = dropCovered(forceInclude, relPath, toggle.isDirectory);

    const stateOf = (lists: PatternLists) => {
      const matcher = new SelectionMatcher({ ...profile, ...lists }, gitIgnoreParser);
      return toggle.isDirectory ? matcher.fastDirState(relPath) : selectionOf(matcher, relPath);
    };

    const state = stateOf({ include, forceInclude });

    if (toggle.selected) {
      // `null` for a directory means "depends on its contents" — list it explicitly.
      if (state === 'checked') continue;

      // Blocked by .gitignore or an exclude pattern? Only forceInclude outranks those.
      const needsForce = toggle.isDirectory
        ? new SelectionMatcher({ ...profile, include, forceInclude }, gitIgnoreParser).isDirectoryBlocked(relPath)
        : stateOf({ include: [...include, pattern], forceInclude }) !== 'checked';

      (needsForce ? forceInclude : include).push(pattern);
    } else if (state !== 'unchecked') {
      blocked.push({
        relPath,
        patterns: coveringPatterns({ ...profile, include, forceInclude }, relPath, toggle.isDirectory),
      });
    }
  }

  return { include, forceInclude, blocked };
}

function selectionOf(matcher: SelectionMatcher, relPath: string): 'checked' | 'unchecked' {
  return matcher.isFileIncluded(relPath) ? 'checked' : 'unchecked';
}

/** Removes the entry for `relPath` itself plus, for a directory, everything below it. */
function dropCovered(patterns: string[], relPath: string, isDirectory: boolean): string[] {
  const self = new Set([relPath, `${relPath}/**`]);
  const prefix = `${relPath}/`;

  return patterns.filter((pattern) => {
    const normalized = toPosix(pattern.startsWith('!') ? pattern.slice(1) : pattern);
    if (self.has(normalized)) return false;
    if (isDirectory && normalized.startsWith(prefix)) return false;
    return true;
  });
}

/** The `include`/`forceInclude` entries that keep a path selected after its own entry was dropped. */
function coveringPatterns(profile: Profile, relPath: string, isDirectory: boolean): string[] {
  const candidates = [...profile.include, ...profile.forceInclude];

  if (isDirectory) {
    return candidates.filter((p) => patternMayReachInto(p, relPath));
  }

  return candidates.filter((p) => mm.isMatch(toPosix(relPath), [p], { dot: true }));
}

import * as mm from 'micromatch';
import { Ignore } from 'ignore';
import { Profile } from '../types/config';
import { HARDCODED_EXCLUDES } from '../utils/constants';
import { partitionPatterns, toPosix } from '../utils/paths';

/** Verdict for a whole directory. `partial` means "some descendants in, some out". */
export type SelectionState = 'checked' | 'unchecked' | 'partial';

const MATCH_OPTIONS = { dot: true };

/**
 * Answers "would this workspace-relative path end up in the build?" for a single path,
 * mirroring the order `FileResolver` applies its filters in:
 *
 *   forceInclude wins over everything → exclude (+ hardcoded) → .gitignore → include.
 *
 * The tree view needs this per-path verdict, while `FileResolver` works on whole globs;
 * keeping the rule in one place avoids the two drifting apart.
 */
export class SelectionMatcher {
  private readonly include: string[];
  private readonly exclude: string[];
  private readonly force: string[];
  private readonly outputFile: string;
  private readonly useGitIgnore: boolean;

  constructor(
    profile: Profile,
    private readonly gitIgnoreParser: Ignore | null,
  ) {
    // Absolute patterns cannot describe anything under the workspace root, so the tree ignores them.
    this.include = partitionPatterns(profile.include).relative;
    this.exclude = [...partitionPatterns(profile.exclude).relative, ...HARDCODED_EXCLUDES];
    this.force = partitionPatterns(profile.forceInclude).relative;
    this.outputFile = toPosix(profile.outputFile);
    this.useGitIgnore = profile.options.useGitIgnore;
  }

  /**
   * True when `forceInclude` pulls the file in regardless of the other filters.
   *
   * A list made up of negations only (`!a/**`) is treated as empty: micromatch would
   * otherwise match everything that is not negated.
   */
  public isForced(relPath: string): boolean {
    if (!this.force.some((p) => !p.startsWith('!'))) return false;
    return mm.isMatch(toPosix(relPath), this.force, MATCH_OPTIONS);
  }

  public isFileIncluded(relPath: string): boolean {
    const file = toPosix(relPath);

    if (file === this.outputFile) return false;
    if (this.isForced(file)) return true;
    if (!mm.isMatch(file, this.include, MATCH_OPTIONS)) return false;
    if (mm.isMatch(file, this.exclude, MATCH_OPTIONS)) return false;
    if (this.useGitIgnore && this.gitIgnoreParser?.ignores(file)) return false;

    return true;
  }

  /**
   * True when an `exclude` pattern or `.gitignore` drops the whole directory, so listing it
   * in `include` would have no effect and only `forceInclude` can bring it back.
   */
  public isDirectoryBlocked(relDir: string): boolean {
    const dir = toPosix(relDir);
    if (this.exclude.some((p) => patternCoversDir(p, dir))) return true;
    return this.useGitIgnore === true && this.gitIgnoreParser?.ignores(`${dir}/`) === true;
  }

  /**
   * Cheap structural verdict for a directory, so the tree never has to walk into
   * `node_modules`-sized subtrees just to render a checkbox.
   *
   * Returns `null` when the answer genuinely depends on the directory's contents.
   */
  public fastDirState(relDir: string): SelectionState | null {
    const dir = toPosix(relDir);

    const positiveForce = this.force.filter((p) => !p.startsWith('!'));
    const negatedForce = this.force.filter((p) => p.startsWith('!'));

    const forceReaches = positiveForce.some((p) => patternMayReachInto(p, dir));
    if (positiveForce.some((p) => patternCoversDir(p, dir)) && !negatedForce.some((p) => patternMayReachInto(p, dir))) {
      return 'checked';
    }

    if (!forceReaches) {
      if (this.exclude.some((p) => patternCoversDir(p, dir))) return 'unchecked';
      if (this.useGitIgnore && this.gitIgnoreParser?.ignores(`${dir}/`)) return 'unchecked';
      if (!this.include.some((p) => patternMayReachInto(p, dir))) return 'unchecked';
    }

    return null;
  }
}

/** Strips a leading `!` so callers reason about the pattern body. */
function body(pattern: string): string {
  return pattern.startsWith('!') ? pattern.slice(1) : toPosix(pattern);
}

/**
 * True when `pattern` is certain to cover every descendant of `dir`.
 * Only the `<base>/**` and `**\/<name>/**` shapes are recognised — anything else
 * falls through to a content-based check, which is the conservative answer.
 */
export function patternCoversDir(pattern: string, dir: string): boolean {
  const p = body(pattern);
  if (!p.endsWith('/**')) return false;

  const base = p.slice(0, -3);

  if (base.startsWith('**/')) {
    const name = base.slice(3);
    if (name.includes('*')) return false;
    return dir === name || dir.startsWith(`${name}/`) || dir.endsWith(`/${name}`) || dir.includes(`/${name}/`);
  }

  if (base.includes('*')) return false;
  return dir === base || dir.startsWith(`${base}/`);
}

/**
 * True when `pattern` could match something inside `dir` (or inside one of its descendants).
 * Errs on the side of `true`: a wrong `false` would hide real matches.
 */
export function patternMayReachInto(pattern: string, dir: string): boolean {
  const segments = body(pattern).split('/');

  let i = 0;
  for (const dirSegment of dir.split('/')) {
    if (i >= segments.length) return false; // The pattern ends above `dir`.
    if (segments[i] === '**') return true; // A globstar swallows the rest of the path.
    if (!mm.isMatch(dirSegment, segments[i], MATCH_OPTIONS)) return false;
    i++;
  }

  // Anything left over is what the pattern would match *inside* `dir`.
  return i < segments.length;
}

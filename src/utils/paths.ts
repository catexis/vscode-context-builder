import * as path from 'path';

/**
 * Path handling rules for this extension:
 *
 * - Glob patterns (`include`/`exclude`/`forceInclude`) and `outputFile` may be either
 *   workspace-relative or absolute (POSIX `/...`, Windows `C:\...` or UNC `\\server\share`).
 * - A resolved file entry keeps the form it was found with: files inside the workspace stay
 *   relative, files matched by an absolute pattern stay absolute (POSIX separators).
 *   That form is what ends up in the generated document.
 * - Anything touching the filesystem must go through `toAbsolute()`.
 */

/** Normalizes separators to `/` so glob matching behaves the same on Windows. */
export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

/** True for `/abs`, `C:\abs`, `C:/abs` and `\\server\share`, regardless of host platform. */
export function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
}

/** Splits patterns into workspace-relative and absolute groups, preserving order. */
export function partitionPatterns(patterns: string[]): { relative: string[]; absolute: string[] } {
  const relative: string[] = [];
  const absolute: string[] = [];

  for (const pattern of patterns) {
    // A leading '!' negates the pattern; the absolute/relative decision applies to the body.
    const body = pattern.startsWith('!') ? pattern.slice(1) : pattern;
    if (isAbsolutePath(body)) {
      absolute.push(toPosix(pattern));
    } else {
      relative.push(pattern);
    }
  }

  return { relative, absolute };
}

/** Resolves a config value or resolved file entry (relative or absolute) against the workspace. */
export function toAbsolute(workspaceRoot: string, p: string): string {
  return path.resolve(workspaceRoot, p);
}

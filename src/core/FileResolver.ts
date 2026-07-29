import * as path from 'path';
import * as fs from 'fs/promises';
import fg from 'fast-glob';
import * as mm from 'micromatch';
import { Ignore } from 'ignore';
import { Profile, GlobalSettings } from '../types/config';
import { HARDCODED_EXCLUDES } from '../utils/constants';
import { isAbsolutePath, partitionPatterns, toAbsolute, toPosix } from '../utils/paths';

export class FileResolver {
  constructor(
    private readonly workspaceRoot: string,
    private readonly profile: Profile,
    private readonly globalSettings: GlobalSettings,
    private readonly gitIgnoreParser: Ignore | null, // Injected dependency
  ) {}

  public async resolve(): Promise<string[]> {
    // 1. Scan
    let files = await this.scanIncluded();

    // 2. Filter (Explicit)
    files = this.applyExclude(files);

    // 3. Filter (Git) - Now synchronous and using cached parser
    if (this.profile.options.useGitIgnore && this.gitIgnoreParser) {
      // The workspace .gitignore only describes workspace-relative paths; external files pass through.
      const external = files.filter((f) => isAbsolutePath(f));
      const internal = files.filter((f) => !isAbsolutePath(f));
      files = [...this.gitIgnoreParser.filter(internal), ...external];
    }

    // 4. Merge (Force)
    files = await this.mergeForceInclude(files);

    // 5. Safety: Output File
    files = this.excludeOutputFile(files, this.profile.outputFile);

    // 6. Hard Limit Check
    if (files.length > this.globalSettings.maxTotalFiles) {
      throw new Error(
        `Total files (${files.length}) exceeds limit (${this.globalSettings.maxTotalFiles}). Adjust your 'include'/'exclude' patterns.`,
      );
    }

    // 7. Content Safety
    files = await this.filterByContent(files);

    return files.sort();
  }

  /**
   * Only workspace-relative patterns are watchable: VS Code's FileSystemWatcher does not
   * reliably report events outside the workspace, so absolute patterns are build-time only.
   */
  public getWatchPatterns(): string[] {
    return partitionPatterns([...this.profile.include, ...this.profile.forceInclude]).relative;
  }

  private async scanIncluded(): Promise<string[]> {
    return this.scan(this.profile.include);
  }

  /**
   * Scans relative patterns against the workspace root and absolute patterns on their own.
   * Relative matches are returned relative, absolute matches stay absolute.
   */
  private async scan(patterns: string[]): Promise<string[]> {
    const { relative, absolute } = partitionPatterns(patterns);

    const [relativeFiles, absoluteFiles] = await Promise.all([
      relative.length
        ? fg(relative, { cwd: this.workspaceRoot, dot: true, onlyFiles: true, absolute: false })
        : Promise.resolve([]),
      absolute.length ? fg(absolute, { dot: true, onlyFiles: true, absolute: true }) : Promise.resolve([]),
    ]);

    // An absolute pattern may point back inside the workspace; keep those relative so that
    // .gitignore rules and relative excludes still apply to them.
    const normalizedAbsolute = absoluteFiles.map((file) => this.relativizeIfInsideWorkspace(toPosix(file)));

    return Array.from(new Set([...relativeFiles, ...normalizedAbsolute]));
  }

  private relativizeIfInsideWorkspace(absoluteFile: string): string {
    const relative = path.relative(this.workspaceRoot, toAbsolute(this.workspaceRoot, absoluteFile));
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
      return toPosix(relative);
    }
    return absoluteFile;
  }

  private applyExclude(files: string[]): string[] {
    const { relative, absolute } = partitionPatterns(this.profile.exclude);
    const relativeExcludes = [...relative, ...HARDCODED_EXCLUDES];
    // Hardcoded excludes are anchored at the workspace root; for external files they only
    // make sense as "any node_modules/ segment anywhere in the path".
    const externalExcludes = [...absolute, ...HARDCODED_EXCLUDES.map((p) => `**/${p}`)];

    return files.filter((file) =>
      isAbsolutePath(file) ? !mm.isMatch(file, externalExcludes) : !mm.isMatch(file, relativeExcludes),
    );
  }

  private async mergeForceInclude(files: string[]): Promise<string[]> {
    if (this.profile.forceInclude.length === 0) {
      return files;
    }

    const fileSet = new Set(files);
    for (const file of await this.scan(this.profile.forceInclude)) {
      fileSet.add(file);
    }

    return Array.from(fileSet);
  }

  private excludeOutputFile(files: string[], outputFile: string): string[] {
    const absoluteOutput = toAbsolute(this.workspaceRoot, outputFile);
    return files.filter((f) => toAbsolute(this.workspaceRoot, f) !== absoluteOutput);
  }

  private async filterByContent(files: string[]): Promise<string[]> {
    const maxBytes = this.globalSettings.maxFileSizeKB * 1024;

    const checks = await Promise.all(
      files.map(async (file) => {
        const absPath = toAbsolute(this.workspaceRoot, file);
        try {
          const stats = await fs.stat(absPath);
          if (stats.size > maxBytes) return null;
          if (await this.isBinary(absPath)) return null;
          return file;
        } catch {
          return null;
        }
      }),
    );

    return checks.filter((f): f is string => f !== null);
  }

  private async isBinary(filePath: string): Promise<boolean> {
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(filePath, 'r');
      const buffer = Buffer.alloc(8192);
      const { bytesRead } = await handle.read(buffer, 0, 8192, 0);

      for (let i = 0; i < bytesRead; i++) {
        if (buffer[i] === 0) return true;
      }
      return false;
    } catch {
      return true;
    } finally {
      await handle?.close();
    }
  }
}

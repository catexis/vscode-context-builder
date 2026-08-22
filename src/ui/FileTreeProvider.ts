import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import ignore, { Ignore } from 'ignore';
import { ConfigManager } from '../core/ConfigManager';
import { SelectionMatcher, SelectionState } from '../core/SelectionMatcher';
import { applyToggles, SelectionToggle } from '../core/SelectionEditor';
import { Profile } from '../types/config';
import { Logger } from '../utils/Logger';
import * as Notify from './Notify';
import { toPosix } from '../utils/paths';

export interface FileNode {
  /** Workspace-relative POSIX path. Empty string is the (never rendered) root. */
  rel: string;
  uri: vscode.Uri;
  isDirectory: boolean;
}

/**
 * Directories deeper than this many entries are reported as partially selected instead of
 * being walked: rendering a checkbox must never cost a full subtree scan.
 */
const MAX_STATE_SCAN_ENTRIES = 4000;

/**
 * Tree view of the whole workspace with a checkbox per entry.
 *
 * The tree is deliberately unfiltered — `node_modules` and friends are visible so they can be
 * force-included — but their checkbox state is resolved structurally (see
 * `SelectionMatcher.fastDirState`) rather than by walking them.
 */
export class FileTreeProvider implements vscode.TreeDataProvider<FileNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<FileNode | undefined>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private profile: Profile | null = null;
  private matcher: SelectionMatcher | null = null;
  private gitIgnoreParser: Ignore | null = null;

  /** Resolved checkbox state per rendered path (files and folders). Cleared on every refresh. */
  private readonly stateCache = new Map<string, SelectionState>();
  private readonly disposables: vscode.Disposable[] = [];
  private view: vscode.TreeView<FileNode> | null = null;

  constructor(
    private readonly workspaceRoot: string,
    private readonly configManager: ConfigManager,
  ) {
    this.disposables.push(this.configManager.onDidChangeConfig(() => void this.refresh()));

    const gitIgnoreWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(this.workspaceRoot, '.gitignore'),
    );
    const reload = () => void this.refresh();
    gitIgnoreWatcher.onDidChange(reload);
    gitIgnoreWatcher.onDidCreate(reload);
    gitIgnoreWatcher.onDidDelete(reload);
    this.disposables.push(gitIgnoreWatcher);
  }

  public attach(view: vscode.TreeView<FileNode>): void {
    this.view = view;
    this.disposables.push(view.onDidChangeCheckboxState((e) => void this.handleCheckboxChange(e)));
    void this.refresh();
  }

  public async refresh(): Promise<void> {
    try {
      const config = await this.configManager.load();
      this.profile = config.profiles.find((p) => p.name === config.activeProfile) ?? null;
    } catch {
      // An invalid or missing config is already reported by ConfigManager; just show no selection.
      this.profile = null;
    }

    await this.loadGitIgnore();
    this.rebuildMatcher();
    this._onDidChangeTreeData.fire(undefined);
  }

  public getTreeItem(node: FileNode): vscode.TreeItem {
    const item = new vscode.TreeItem(
      node.uri,
      node.isDirectory ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    );

    item.id = node.rel;
    item.contextValue = node.isDirectory ? 'contextBuilderFolder' : 'contextBuilderFile';

    // States are computed in getChildren (async) and read back here (sync).
    const state = this.stateCache.get(node.rel) ?? 'unchecked';
    item.checkboxState =
      state === 'checked' ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;

    if (state === 'partial') {
      // VS Code checkboxes have no indeterminate state, so partial selection is shown as text.
      item.description = 'partial';
    }

    if (!node.isDirectory) {
      item.command = {
        command: 'vscode.open',
        title: 'Open File',
        arguments: [node.uri],
      };
    }

    return item;
  }

  /**
   * The checkbox state of a folder can require a subtree walk, which `getTreeItem` cannot do
   * (it is synchronous), so children are decorated here instead.
   */
  public async getChildren(node?: FileNode): Promise<FileNode[]> {
    if (!this.profile) return [];

    const parentRel = node?.rel ?? '';
    const children = await this.readDirectory(parentRel);

    return children;
  }

  public async resolveTreeItem(
    item: vscode.TreeItem,
    node: FileNode,
    token: vscode.CancellationToken,
  ): Promise<vscode.TreeItem> {
    if (token.isCancellationRequested) return item;
    item.tooltip = await this.describe(node);
    return item;
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this._onDidChangeTreeData.dispose();
  }

  private async readDirectory(relDir: string): Promise<FileNode[]> {
    const absDir = path.join(this.workspaceRoot, relDir);

    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch (error) {
      Logger.error(`Failed to read directory: ${absDir}`, error);
      return [];
    }

    const nodes = entries
      .filter((entry) => entry.isDirectory() || entry.isFile())
      .map<FileNode>((entry) => ({
        rel: relDir ? `${relDir}/${entry.name}` : entry.name,
        uri: vscode.Uri.file(path.join(absDir, entry.name)),
        isDirectory: entry.isDirectory(),
      }))
      .sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.rel.localeCompare(b.rel);
      });

    // Decorating here (rather than in getTreeItem) keeps the async folder walk out of the
    // synchronous TreeItem path; VS Code reads checkboxState off the item we return later,
    // so the states are cached first and picked up by getTreeItem via the cache.
    await Promise.all(nodes.map((n) => this.stateOf(n)));

    return nodes;
  }

  private async stateOf(node: FileNode): Promise<SelectionState> {
    const cached = this.stateCache.get(node.rel);
    if (cached) return cached;

    let state: SelectionState = 'unchecked';
    if (this.matcher) {
      state = node.isDirectory
        ? await this.computeDirectoryState(node.rel, { budget: MAX_STATE_SCAN_ENTRIES })
        : this.matcher.isFileIncluded(node.rel)
          ? 'checked'
          : 'unchecked';
    }

    this.stateCache.set(node.rel, state);
    return state;
  }

  private async computeDirectoryState(relDir: string, scan: { budget: number }): Promise<SelectionState> {
    const fast = this.matcher?.fastDirState(relDir);
    if (fast) return fast;

    const absDir = path.join(this.workspaceRoot, relDir);
    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return 'unchecked';
    }

    let sawChecked = false;
    let sawUnchecked = false;

    for (const entry of entries) {
      if (scan.budget-- <= 0) return 'partial';

      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;

      let state: SelectionState;
      if (entry.isDirectory()) {
        state = await this.computeDirectoryState(rel, scan);
      } else if (entry.isFile()) {
        state = this.matcher?.isFileIncluded(rel) ? 'checked' : 'unchecked';
      } else {
        continue;
      }

      if (state === 'partial') return 'partial';
      sawChecked ||= state === 'checked';
      sawUnchecked ||= state === 'unchecked';
      if (sawChecked && sawUnchecked) return 'partial';
    }

    return sawChecked ? 'checked' : 'unchecked';
  }

  private async handleCheckboxChange(event: vscode.TreeCheckboxChangeEvent<FileNode>): Promise<void> {
    if (!this.profile) return;

    const toggles: SelectionToggle[] = event.items.map(([node, state]) => ({
      relPath: node.rel,
      isDirectory: node.isDirectory,
      selected: state === vscode.TreeItemCheckboxState.Checked,
    }));

    const { include, forceInclude, blocked } = applyToggles(this.profile, this.gitIgnoreParser, toggles);

    for (const item of blocked) {
      // Unchecking only removes listings; `exclude` stays hand-edited.
      Notify.warning(
        `"${item.relPath}" stays in the context: it is covered by ${item.patterns.join(', ')}. ` +
          'Edit the configuration file to drop it.',
      );
    }

    try {
      await this.configManager.updateProfilePatterns(this.profile.name, { include, forceInclude });
    } catch (error) {
      Logger.error('Failed to persist file selection', error);
      Notify.error('Failed to update file selection. Check the configuration file.');
      await this.refresh();
      return;
    }

    // Repaint immediately instead of waiting for the config watcher to fire.
    this.profile = { ...this.profile, include, forceInclude };
    this.rebuildMatcher();
    this._onDidChangeTreeData.fire(undefined);
  }

  private rebuildMatcher(): void {
    this.stateCache.clear();
    this.matcher = this.profile ? new SelectionMatcher(this.profile, this.gitIgnoreParser) : null;

    if (this.view) {
      this.view.description = this.profile?.name;
    }
  }

  private async loadGitIgnore(): Promise<void> {
    try {
      const content = await fs.readFile(path.join(this.workspaceRoot, '.gitignore'), 'utf-8');
      this.gitIgnoreParser = ignore().add(content);
    } catch {
      this.gitIgnoreParser = null;
    }
  }

  private async describe(node: FileNode): Promise<string> {
    const state = await this.stateOf(node);
    const label = toPosix(node.rel);

    switch (state) {
      case 'checked':
        return `${label} — included in the context`;
      case 'partial':
        return `${label} — partially included`;
      default:
        return `${label} — not included`;
    }
  }
}

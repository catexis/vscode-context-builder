import * as vscode from 'vscode';
import * as path from 'path';
import { ConfigManager } from '../core/ConfigManager';
import { Watcher } from '../core/Watcher';
import { WatcherState } from '../types/state';

interface StatusRow {
  label: string;
  value: string;
  icon: string;
  tooltip: string;
}

/**
 * Read-only summary panel below the file tree: watching state, monitored workspace folder and
 * active profile. Every value is derived from `Watcher`/`ConfigManager` on render, so the panel
 * only needs to be told when to repaint.
 */
export class StatusViewProvider implements vscode.TreeDataProvider<StatusRow>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<StatusRow | undefined>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly workspaceRoot: string,
    private readonly configManager: ConfigManager,
    private readonly watcher: Watcher,
  ) {
    this.disposables.push(
      this.watcher.onStateChange(() => this.refresh()),
      this.watcher.onBuildFinished(() => this.refresh()),
      this.configManager.onDidChangeConfig(() => this.refresh()),
    );
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  public getTreeItem(row: StatusRow): vscode.TreeItem {
    const item = new vscode.TreeItem(`${row.label}: ${row.value}`);
    item.id = row.label;
    item.iconPath = new vscode.ThemeIcon(row.icon);
    item.tooltip = row.tooltip;
    return item;
  }

  public getChildren(row?: StatusRow): StatusRow[] {
    if (row) return [];
    return [this.watchingRow(), this.workspaceRow(), this.profileRow()];
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this._onDidChangeTreeData.dispose();
  }

  private watchingRow(): StatusRow {
    const state = this.watcher.state;

    let value: string;
    let icon: string;
    switch (state) {
      case WatcherState.Watching:
        value = 'Watching';
        icon = 'eye';
        break;
      case WatcherState.Debouncing:
        value = 'Changes pending';
        icon = 'clock';
        break;
      case WatcherState.Building:
        value = 'Building';
        icon = 'loading~spin';
        break;
      default:
        value = 'Not watching';
        icon = 'circle-slash';
        break;
    }

    return { label: 'Watching', value, icon, tooltip: `Watcher state: ${state}` };
  }

  private workspaceRow(): StatusRow {
    return {
      label: 'Workspace',
      value: path.basename(this.workspaceRoot),
      icon: 'root-folder',
      tooltip: this.workspaceRoot,
    };
  }

  private profileRow(): StatusRow {
    const profile = this.watcher.currentProfile ?? this.configManager.getActiveProfile();

    if (!profile) {
      return { label: 'Profile', value: 'None', icon: 'list-selection', tooltip: 'No active profile selected' };
    }

    return {
      label: 'Profile',
      value: profile.name,
      icon: 'list-selection',
      tooltip: `Active profile: ${profile.name} | Format: ${profile.options.outputFormat} | Output: ${profile.outputFile}`,
    };
  }
}

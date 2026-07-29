import * as vscode from 'vscode';
import * as path from 'path';
import { Watcher } from '../core/Watcher';
import { ConfigManager } from '../core/ConfigManager';
import { WatcherState } from '../types/state';
import { OutputFormat, FORMAT_EXTENSION_MAP, FORMAT_DESCRIPTIONS } from '../types/config';
import { Logger } from '../utils/Logger';
import * as Notify from './Notify';

export function registerCommands(
  context: vscode.ExtensionContext,
  watcher: Watcher,
  configManager: ConfigManager,
  workspaceRoot: string,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.initConfig', async () => {
      if (await configManager.exists()) {
        const overwrite = await vscode.window.showWarningMessage('Config file already exists. Overwrite?', 'Yes', 'No');
        if (overwrite !== 'Yes') return;
      }
      await configManager.createDefault();
      const doc = await vscode.workspace.openTextDocument(configManager.getConfigPath());
      await vscode.window.showTextDocument(doc);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.selectProfile', async () => {
      try {
        const config = await configManager.load();
        const items = config.profiles
          .filter((p) => !p.hide)
          .map((p) => ({
            label: p.name,
            description: p.description,
            detail: `Format: ${p.options.outputFormat || 'markdown'} | Output: ${p.outputFile}`,
          }));

        if (items.length === 0) {
          Notify.warning('All profiles are hidden. Set "hide": false in context-config.json to show one.');
          return;
        }

        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: 'Select a profile',
        });

        if (selected) {
          await configManager.updateActiveProfile(selected.label);
        }
      } catch (error) {
        Logger.error('Failed to select profile', error);
        Notify.error('Failed to load profiles. Check config.');
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.startWatching', async () => {
      await configManager.setWatcherEnabled(true);
      Notify.info('Context Builder: Watching enabled.');
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.stopWatching', async () => {
      await configManager.setWatcherEnabled(false);
      Notify.info('Context Builder: Watching stopped.');
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.buildOnce', async () => {
      try {
        const config = await configManager.load();
        const profileName = watcher.currentProfile?.name || config.activeProfile;

        const profile = configManager.getProfile(profileName);
        if (!profile) {
          Notify.error(`Profile "${profileName}" not found.`);
          return;
        }

        await watcher.buildOnce(profileName);
        Notify.info('Context Builder: Build complete.');
      } catch (e) {
        Notify.error('Build failed. Check config.');
        Logger.error('Command buildOnce failed', e, true);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.copyOutputPath', async () => {
      const profile = watcher.currentProfile || configManager.getActiveProfile();

      if (!profile) {
        Notify.error('No active profile found.');
        return;
      }

      const absolutePath = path.resolve(workspaceRoot, profile.outputFile);
      await vscode.env.clipboard.writeText(absolutePath);
      Notify.info(`Path copied: ${absolutePath}`);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.openOutputFile', async () => {
      const profile = watcher.currentProfile || configManager.getActiveProfile();

      if (!profile) {
        Notify.error('No active profile found.');
        return;
      }

      const absolutePath = path.resolve(workspaceRoot, profile.outputFile);
      const uri = vscode.Uri.file(absolutePath);

      try {
        await vscode.workspace.fs.stat(uri);
      } catch {
        const answer = await vscode.window.showWarningMessage(
          `Context file not found: ${profile.outputFile}. Build it now?`,
          'Build',
          'Cancel',
        );
        if (answer !== 'Build') return;

        await vscode.commands.executeCommand('context-builder.buildOnce');

        try {
          await vscode.workspace.fs.stat(uri);
        } catch {
          Notify.error(`Context file still not available: ${profile.outputFile}`);
          return;
        }
      }

      try {
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc, { preview: false });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        Notify.error(`Failed to open context file: ${msg}`);
        Logger.error('Open Output File failed', error);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.createProfile', async () => {
      try {
        await configManager.load();

        const nameInput = await vscode.window.showInputBox({
          prompt: 'Enter profile name (leave empty for timestamp)',
          placeHolder: 'e.g., frontend-build',
        });

        if (nameInput === undefined) return;

        let finalName = nameInput.trim();

        if (!finalName) {
          const now = new Date();
          const year = now.getFullYear();
          const month = String(now.getMonth() + 1).padStart(2, '0');
          const day = String(now.getDate()).padStart(2, '0');
          const hours = String(now.getHours()).padStart(2, '0');
          const minutes = String(now.getMinutes()).padStart(2, '0');
          const seconds = String(now.getSeconds()).padStart(2, '0');
          finalName = `${year}${month}${day}_${hours}${minutes}${seconds}`;
        }

        await configManager.addProfile(finalName);

        const selection = await vscode.window.showInformationMessage(
          `Profile "${finalName}" created. Switch to it?`,
          'Yes',
          'No',
        );

        if (selection === 'Yes') {
          await configManager.updateActiveProfile(finalName);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        Notify.error(`Failed to create profile: ${msg}`);
        Logger.error('Create Profile failed', error);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.removeProfile', async () => {
      try {
        const config = await configManager.load();

        if (config.profiles.length <= 1) {
          Notify.warning('Cannot delete the last remaining profile.');
          return;
        }

        const items = config.profiles
          .filter((p) => !p.hide)
          .map((p) => ({
            label: p.name,
            description: p.description,
          }));

        if (items.length === 0) {
          Notify.warning('All profiles are hidden. Nothing to delete.');
          return;
        }

        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: 'Select a profile to delete',
        });

        if (!selected) return;

        const answer = await vscode.window.showWarningMessage(
          `Are you sure you want to delete profile "${selected.label}"?`,
          'Yes',
          'No',
        );

        if (answer === 'Yes') {
          await configManager.removeProfile(selected.label);
          Notify.info(`Profile "${selected.label}" removed.`);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        Notify.error(`Failed to remove profile: ${msg}`);
        Logger.error('Remove Profile failed', error);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.selectFormat', async () => {
      try {
        const config = await configManager.load();
        const profileName = watcher.currentProfile?.name || config.activeProfile;

        if (!profileName) {
          Notify.error('No active profile found.');
          return;
        }

        const profile = configManager.getProfile(profileName);
        const currentFormat = profile?.options.outputFormat || 'markdown';

        const items: (vscode.QuickPickItem & { formatValue: OutputFormat })[] = (
          Object.keys(FORMAT_EXTENSION_MAP) as OutputFormat[]
        ).map((format) => ({
          label: format === currentFormat ? `$(check) ${format}` : format,
          description: FORMAT_DESCRIPTIONS[format],
          picked: format === currentFormat,
          formatValue: format,
        }));

        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: `Select output format for profile "${profileName}"`,
        });

        if (selected) {
          if (selected.formatValue === currentFormat) {
            return;
          }
          await configManager.updateProfileFormat(profileName, selected.formatValue);
          Notify.info(`Output format changed to ${selected.formatValue} for profile "${profileName}".`);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        Notify.error(`Failed to change output format: ${msg}`);
        Logger.error('Select Format failed', error);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.openConfigFile', async () => {
      const configPath = configManager.getConfigPath();

      if (!(await configManager.exists())) {
        const answer = await vscode.window.showWarningMessage(
          'Config file not found. Create a default one?',
          'Create',
          'Cancel',
        );
        if (answer !== 'Create') return;

        try {
          await configManager.createDefault();
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          Notify.error(`Failed to create config file: ${msg}`);
          Logger.error('Open Config File: createDefault failed', error);
          return;
        }
      }

      try {
        const doc = await vscode.workspace.openTextDocument(configPath);
        await vscode.window.showTextDocument(doc, { preview: false });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        Notify.error(`Failed to open config file: ${msg}`);
        Logger.error('Open Config File failed', error);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('context-builder.showMenu', async () => {
      const isIdle = watcher.state === WatcherState.Idle;

      const items: vscode.QuickPickItem[] = [];

      if (isIdle) {
        items.push(
          { label: '$(play) Start Watching', description: 'Enable auto-build on file changes' },
          { label: '$(tools) Build Once', description: 'One-off build without watching' },
          { label: '$(go-to-file) Open Context File', description: 'Open the current output file in the editor' },
          { label: '$(settings-gear) Select Profile', description: 'Choose active profile' },
          { label: '$(code) Select Format', description: 'Change output format' },
          { label: '$(plus) Create Profile', description: 'Add new configuration profile' },
          { label: '$(trash) Delete Profile', description: 'Remove a configuration profile' },
          { label: '$(json) Open Configuration File', description: 'Edit .vscode/context-config.json' },
          { label: '$(file) Init Configuration', description: 'Create default config file' },
          { label: '$(root-folder) Switch Workspace', description: 'Change monitored workspace folder' },
        );
      } else {
        items.push(
          { label: '$(stop) Stop Watching', description: 'Disable auto-build' },
          { label: '$(sync) Build Now', description: 'Force rebuild immediately' },
          { label: '$(go-to-file) Open Context File', description: 'Open the current output file in the editor' },
          { label: '$(clippy) Copy Output Path', description: 'Copy absolute path to clipboard' },
          { label: '$(arrow-swap) Switch Profile', description: 'Change profile and restart watcher' },
          { label: '$(code) Select Format', description: 'Change output format' },
          { label: '$(plus) Create Profile', description: 'Add new configuration profile' },
          { label: '$(trash) Delete Profile', description: 'Remove a configuration profile' },
          { label: '$(json) Open Configuration File', description: 'Edit .vscode/context-config.json' },
          { label: '$(root-folder) Switch Workspace', description: 'Change monitored workspace folder' },
        );
      }

      // Trailing, non-actionable footer showing which workspace this session is bound to.
      // Selecting it falls through the switch below and does nothing.
      const workspaceName =
        vscode.workspace.getWorkspaceFolder(vscode.Uri.file(workspaceRoot))?.name ?? path.basename(workspaceRoot);
      items.push(
        { label: '', kind: vscode.QuickPickItemKind.Separator },
        { label: `$(root-folder-opened) Workspace: ${workspaceName}`, detail: workspaceRoot },
      );

      const selection = await vscode.window.showQuickPick(items, {
        placeHolder: `Context Builder (${isIdle ? 'Idle' : 'Active'})`,
      });

      if (!selection) return;

      const label = selection.label.replace(/\$\([a-z-]+\)\s/, '');

      switch (label) {
        case 'Start Watching':
          vscode.commands.executeCommand('context-builder.startWatching');
          break;
        case 'Stop Watching':
          vscode.commands.executeCommand('context-builder.stopWatching');
          break;
        case 'Build Once':
        case 'Build Now':
          vscode.commands.executeCommand('context-builder.buildOnce');
          break;
        case 'Select Profile':
        case 'Switch Profile':
          vscode.commands.executeCommand('context-builder.selectProfile');
          break;
        case 'Select Format':
          vscode.commands.executeCommand('context-builder.selectFormat');
          break;
        case 'Create Profile':
          vscode.commands.executeCommand('context-builder.createProfile');
          break;
        case 'Delete Profile':
          vscode.commands.executeCommand('context-builder.removeProfile');
          break;
        case 'Open Context File':
          vscode.commands.executeCommand('context-builder.openOutputFile');
          break;
        case 'Copy Output Path':
          vscode.commands.executeCommand('context-builder.copyOutputPath');
          break;
        case 'Open Configuration File':
          vscode.commands.executeCommand('context-builder.openConfigFile');
          break;
        case 'Init Configuration':
          vscode.commands.executeCommand('context-builder.initConfig');
          break;
        case 'Switch Workspace':
          vscode.commands.executeCommand('context-builder.switchWorkspace');
          break;
      }
    }),
  );
}

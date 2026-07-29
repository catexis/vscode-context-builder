import * as vscode from 'vscode';

const CONFIG_SECTION = 'contextBuilder.notifications';

type Severity = 'info' | 'warning' | 'error';

/**
 * Progress notifications render their title as plain text (no codicons and no
 * severity styling), so warnings and errors get a textual prefix instead.
 */
const PREFIXES: Record<Severity, string> = {
  info: '',
  warning: 'Warning: ',
  error: 'Error: ',
};

function autoDismissMs(): number {
  const value = vscode.workspace.getConfiguration(CONFIG_SECTION).get<number>('autoDismissMs', 4000);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function autoDismissErrors(): boolean {
  return vscode.workspace.getConfiguration(CONFIG_SECTION).get<boolean>('autoDismissErrors', false);
}

/**
 * Shows a notification that disappears on its own after the configured delay.
 *
 * VS Code has no API for timed notifications, but a notification-located
 * progress task is dismissed as soon as its task resolves — so the timer is
 * simply how long the task waits before returning.
 */
function showTransient(severity: Severity, message: string, timeoutMs: number): void {
  void vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `${PREFIXES[severity]}${message}`,
      cancellable: false,
    },
    () => new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  );
}

/** Informational message; auto-dismissed unless disabled via settings. */
export function info(message: string): void {
  const timeout = autoDismissMs();
  if (timeout === 0) {
    void vscode.window.showInformationMessage(message);
    return;
  }
  showTransient('info', message, timeout);
}

/** Warning message; auto-dismissed unless disabled via settings. */
export function warning(message: string): void {
  const timeout = autoDismissMs();
  if (timeout === 0) {
    void vscode.window.showWarningMessage(message);
    return;
  }
  showTransient('warning', message, timeout);
}

/**
 * Error message. Sticky by default (errors usually need attention); set
 * `contextBuilder.notifications.autoDismissErrors` to let them fade too.
 */
export function error(message: string): void {
  const timeout = autoDismissMs();
  if (timeout === 0 || !autoDismissErrors()) {
    void vscode.window.showErrorMessage(message);
    return;
  }
  showTransient('error', message, timeout);
}

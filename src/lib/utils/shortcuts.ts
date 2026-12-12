const TOOL_SHORTCUTS_KEY = '900image.toolShortcuts';

export function readToolShortcuts(): boolean {
  try {
    return localStorage.getItem(TOOL_SHORTCUTS_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveToolShortcuts(enabled: boolean): void {
  try {
    localStorage.setItem(TOOL_SHORTCUTS_KEY, enabled ? 'on' : 'off');
  } catch {
    // Keep the current session usable when the browser denies persistence.
  }
}

export function formatShortcut(shortcut: string, platform = navigator.platform): string {
  return /^(Mac|iPhone|iPad|iPod)/.test(platform)
    ? shortcut.replace(/^Ctrl\+Shift\+/, '⌘⇧').replace(/^Ctrl\+/, '⌘')
    : shortcut;
}

export function shortcutKey(event: Pick<KeyboardEvent, 'key' | 'code'>): string {
  // Respect remapped Latin layouts. An Arabic or Devanagari key can produce
  // several code points, so use its physical letter only for those scripts.
  if (/^Key[A-Z]$/.test(event.code) && /^[\p{Script=Arabic}\p{Script=Devanagari}\p{Mark}]+$/u.test(event.key)) {
    return event.code.slice(3).toLowerCase();
  }
  return event.key.toLowerCase();
}

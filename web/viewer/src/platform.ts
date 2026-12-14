/** What the viewer needs from its host beyond the page; a desktop shell supplies its own. */
export interface Platform {
  load(key: string): string | null;
  save(key: string, value: string): void;
  /** Hands a file to the user (a download in the browser). */
  saveFile(name: string, data: Blob): void;
  copyText(text: string): Promise<void>;
}

export const browserPlatform: Platform = {
  load(key) {
    try {
      return localStorage.getItem(`cadrs-viewer:${key}`);
    } catch {
      return null;
    }
  },
  save(key, value) {
    try {
      localStorage.setItem(`cadrs-viewer:${key}`, value);
    } catch {
      // Storage off or full: views then last for the visit only.
    }
  },
  saveFile(name, data) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(data);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  },
  async copyText(text) {
    await navigator.clipboard.writeText(text);
  },
};

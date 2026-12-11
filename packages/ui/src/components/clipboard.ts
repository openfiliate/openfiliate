/**
 * Copies text and reports whether it actually worked. `navigator.clipboard` is missing in
 * non-secure contexts and some in-app browsers (Instagram, TikTok, Facebook), so fall back to a
 * hidden textarea + execCommand, and only then report failure, so the UI never claims "Copied!"
 * when nothing was copied. (Typed loosely so worker builds without DOM typings still compile.)
 */
type LooseEl = { value: string; style: Record<string, string>; setAttribute(k: string, v: string): void; select(): void };
type LooseDoc = {
  createElement(tag: string): LooseEl;
  body: { appendChild(el: LooseEl): void; removeChild(el: LooseEl): void };
  execCommand(cmd: string): boolean;
};

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  const g = globalThis as unknown as {
    navigator?: { clipboard?: { writeText(t: string): Promise<void> } };
    document?: LooseDoc;
  };
  try {
    if (g.navigator?.clipboard?.writeText) {
      await g.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const doc = g.document;
    if (!doc) return false;
    const ta = doc.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    doc.body.appendChild(ta);
    ta.select();
    const ok = doc.execCommand("copy");
    doc.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

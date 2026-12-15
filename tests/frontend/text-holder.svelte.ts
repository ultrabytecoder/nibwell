/**
 * Test fixture: a reactive holder that drives `<TextEditor content=...>` the
 * same way `SessionStore` does in production (a `$state` field that changes
 * from outside the component). The mount proxy cannot be used to set props in
 * this harness, but mutating a shared `$state` object is the proven pattern
 * (see filetree-render.test.ts).
 */
export class TextHolder {
  content = $state("");
  /** Every value the TextEditor reported back via `onUpdate`. */
  calls = $state<string[]>([]);

  constructor(initial: string) {
    this.content = initial;
  }

  /** Simulates SessionStore.applyUpdate: adopt the new text. */
  apply(text: string): void {
    this.content = text;
    this.calls.push(text);
  }
}

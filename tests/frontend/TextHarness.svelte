<script lang="ts">
  // Test harness: renders TextEditor driven by a reactive holder, mirroring
  // how +page.svelte wires `<TextEditor content={tab.content} onUpdate=...>`.
  import TextEditor from "$lib/components/Editor/TextEditor.svelte";
  import type { TextHolder } from "./text-holder.svelte";

  let { holder, tabSize = 4 }: { holder: TextHolder; tabSize?: number } = $props();
</script>

<TextEditor content={holder.content} {tabSize} onUpdate={(t) => holder.apply(t)} />

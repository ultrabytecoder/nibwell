<script lang="ts">
  // Test fixture: renders the active tab's loading/content state the same way
  // the real editor pane branches on it. Used to assert that loading actually
  // flips to content reactively (regression guard for raw-vs-proxied tab
  // mutations that would leave the DOM stuck on "loading").
  import type { SessionStore } from "$lib/stores/session.svelte";

  let { session }: { session: SessionStore } = $props();
</script>

{#if session.active?.loading}
  <span class="state">loading</span>
{:else if session.active}
  <span class="state">{session.active.content}</span>
{/if}

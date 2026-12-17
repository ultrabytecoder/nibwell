<script lang="ts">
  import "../theme.css";
  import "../markdown.css";
  import "../tiptap.css";
  import "../code-theme.css";
  import "../print.css";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();
</script>

{@render children()}

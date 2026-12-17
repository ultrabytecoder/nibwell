<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { open as dialogOpen } from "@tauri-apps/plugin-dialog";
  import { importImageFile, insertClipboardImage } from "$lib/tiptap/extensions/image-local";
  import { CODE_LANGUAGES, normalizeLanguage } from "$lib/tiptap/utils/code-languages";
  import type { RegisteredToolbarButton } from "$lib/plugins/registry.svelte";

  interface Props {
    editor: Editor | null;
    /** Settings: hide the math toolbar buttons (nodes stay registered so
     *  existing math content never renders as lost data). */
    enableMath?: boolean;
    /** Settings: hide the footnote toolbar button. */
    enableFootnotes?: boolean;
    /** Plugin-contributed toolbar buttons. */
    pluginButtons?: RegisteredToolbarButton[];
    /** Export active document to PDF. */
    onExportPdf?: () => void;
  }

  let {
    editor,
    enableMath = true,
    enableFootnotes = true,
    pluginButtons = [],
    onExportPdf,
  }: Props = $props();

  // TipTap state is not reactive by default — bump a rune on every
  // transaction so $derived below re-evaluates.
  let version = $state(0);

  $effect(() => {
    const ed = editor;
    if (!ed) return;
    const bump = () => version++;
    ed.on("transaction", bump);
    ed.on("focus", bump);
    ed.on("blur", bump);
    return () => {
      ed.off("transaction", bump);
      ed.off("focus", bump);
      ed.off("blur", bump);
    };
  });

  const a = $derived.by(() => {
    void version;
    return {
      bold: editor?.isActive("bold") ?? false,
      italic: editor?.isActive("italic") ?? false,
      strike: editor?.isActive("strike") ?? false,
      code: editor?.isActive("code") ?? false,
      h1: editor?.isActive("heading", { level: 1 }) ?? false,
      h2: editor?.isActive("heading", { level: 2 }) ?? false,
      h3: editor?.isActive("heading", { level: 3 }) ?? false,
      bullet: editor?.isActive("bulletList") ?? false,
      ordered: editor?.isActive("orderedList") ?? false,
      task: editor?.isActive("taskList") ?? false,
      quote: editor?.isActive("blockquote") ?? false,
      codeblock: editor?.isActive("codeBlock") ?? false,
      codeLang: normalizeLanguage(
        editor?.getAttributes("codeBlock").language ?? null,
      ),
      table: editor?.isActive("table") ?? false,
      mathInline: editor?.isActive("mathInline") ?? false,
      mathDisplay: editor?.isActive("mathDisplay") ?? false,
      mermaid: editor?.isActive("mermaidDiagram") ?? false,
      footnoteRef: editor?.isActive("footnoteRef") ?? false,
    };
  });

  function toggle(name: "bold" | "italic" | "strike" | "code") {
    const chain = editor?.chain().focus();
    if (!chain) return;
    switch (name) {
      case "bold":
        chain.toggleBold().run();
        break;
      case "italic":
        chain.toggleItalic().run();
        break;
      case "strike":
        chain.toggleStrike().run();
        break;
      case "code":
        chain.toggleCode().run();
        break;
    }
  }

  function toggleHeading(level: 1 | 2 | 3) {
    editor?.chain().focus().toggleHeading({ level }).run();
  }

  function toggleList(name: "bulletList" | "orderedList" | "taskList") {
    const chain = editor?.chain().focus();
    if (!chain) return;
    switch (name) {
      case "bulletList":
        chain.toggleBulletList().run();
        break;
      case "orderedList":
        chain.toggleOrderedList().run();
        break;
      case "taskList":
        chain.toggleTaskList().run();
        break;
    }
  }

  function toggleBlockquote() {
    editor?.chain().focus().toggleBlockquote().run();
  }

  function toggleCodeblock() {
    editor?.chain().focus().toggleCodeBlock().run();
  }

  function setCodeLanguage(lang: string) {
    editor
      ?.chain()
      .focus()
      .updateAttributes("codeBlock", { language: lang || null })
      .run();
  }

  function setHorizontalRule() {
    editor?.chain().focus().setHorizontalRule().run();
  }

  function setLink() {
    const url = window.prompt("Link URL", "https://");
    if (!url) return;
    if (editor?.isActive("link")) {
      if (url === "https://") editor.chain().focus().extendMarkRange("link").unsetLink().run();
      else editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
    } else {
      editor?.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
    }
  }

  async function insertImage() {
    const ed = editor;
    if (!ed) return;
    const res = await dialogOpen({
      multiple: false,
      filters: [
        { name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp"] },
      ],
    });
    if (typeof res !== "string") return;
    await importImageFile(ed, res);
  }

  function insertTable() {
    const rows = Number(window.prompt("Rows", "3"));
    const cols = Number(window.prompt("Columns", "3"));
    if (!rows || !cols || rows < 1 || cols < 1 || rows > 50 || cols > 50) return;
    editor?.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
  }

  function tableCmd(fn: "addRowAfter" | "deleteRow" | "addColumnAfter" | "deleteColumn") {
    const chain = editor?.chain().focus();
    if (!chain) return;
    switch (fn) {
      case "addRowAfter":
        chain.addRowAfter().run();
        break;
      case "deleteRow":
        chain.deleteRow().run();
        break;
      case "addColumnAfter":
        chain.addColumnAfter().run();
        break;
      case "deleteColumn":
        chain.deleteColumn().run();
        break;
    }
  }

  function toggleHeaderRow() {
    editor?.chain().focus().toggleHeaderRow().run();
  }

  function deleteTable() {
    editor?.chain().focus().deleteTable().run();
  }

  function insertMathInline() {
    const latex = window.prompt("LaTeX (inline math)", "E=mc^2");
    if (latex === null || latex.trim() === "") return;
    editor?.chain().focus().insertMathInline(latex.trim()).run();
  }

  function insertMathDisplay() {
    const latex = window.prompt("LaTeX (display math)", "\\int_0^1 x\\,dx");
    if (latex === null || latex.trim() === "") return;
    editor?.chain().focus().insertMathDisplay(latex.trim()).run();
  }

  function insertFootnote() {
    editor?.chain().focus().insertFootnote().run();
  }

  function insertMermaid() {
    editor?.chain().focus().insertMermaidDiagram().run();
  }
</script>

<div class="toolbar">
  <button
    class="tb"
    title="Undo (Ctrl+Z)"
    onclick={() => editor?.chain().focus().undo().run()}
    disabled={!editor?.can().undo()}>↶</button
  >
  <button
    class="tb"
    title="Redo (Ctrl+Y)"
    onclick={() => editor?.chain().focus().redo().run()}
    disabled={!editor?.can().redo()}>↷</button
  >

  <span class="sep"></span>

  <button class="tb h" class:active={a.h1} title="Heading 1" onclick={() => toggleHeading(1)}
    >H1</button
  >
  <button class="tb h" class:active={a.h2} title="Heading 2" onclick={() => toggleHeading(2)}
    >H2</button
  >
  <button class="tb h" class:active={a.h3} title="Heading 3" onclick={() => toggleHeading(3)}
    >H3</button
  >

  <span class="sep"></span>

  <button class="tb b" class:active={a.bold} title="Bold (Ctrl+B)" onclick={() => toggle("bold")}
    >B</button
  >
  <button
    class="tb i"
    class:active={a.italic}
    title="Italic (Ctrl+I)"
    onclick={() => toggle("italic")}>I</button
  >
  <button
    class="tb s"
    class:active={a.strike}
    title="Strikethrough"
    onclick={() => toggle("strike")}>S</button
  >
  <button class="tb c" class:active={a.code} title="Inline code" onclick={() => toggle("code")}
    >&lt;/&gt;</button
  >

  <span class="sep"></span>

  <button
    class="tb"
    class:active={a.bullet}
    title="Bullet list"
    onclick={() => toggleList("bulletList")}>•≡</button
  >
  <button
    class="tb"
    class:active={a.ordered}
    title="Ordered list"
    onclick={() => toggleList("orderedList")}>1≡</button
  >
  <button class="tb" class:active={a.task} title="Task list" onclick={() => toggleList("taskList")}
    >☑</button
  >
  <button class="tb" class:active={a.quote} title="Quote" onclick={toggleBlockquote}>❝</button>
  <button class="tb" class:active={a.codeblock} title="Code block" onclick={toggleCodeblock}
    >{`{}`}</button
  >
  {#if a.codeblock}
    <select
      class="tb-select"
      aria-label="Code block language"
      value={a.codeLang}
      onchange={(e) => setCodeLanguage(e.currentTarget.value)}>
      <option value="">Auto</option>
      {#each CODE_LANGUAGES as lang (lang.value)}
        <option value={lang.value}>{lang.label}</option>
      {/each}
    </select>
  {/if}
  <button class="tb" title="Horizontal rule" onclick={setHorizontalRule}>—</button>

  <span class="sep"></span>

  <button class="tb" title="Link (Ctrl+K)" onclick={setLink}>🔗</button>
  <button class="tb" title="Insert image from disk" onclick={() => void insertImage()}>🖼</button>
  <button
    class="tb"
    title="Insert image from clipboard (Ctrl+Shift+V)"
    onclick={() => {
      if (editor) void insertClipboardImage(editor);
    }}>📋</button
  >
  <button class="tb" class:active={a.table} title="Insert table" onclick={insertTable}>⊞</button>

  {#if a.table}
    <span class="sep"></span>
    <button class="tb" title="Add row below" onclick={() => tableCmd("addRowAfter")}>+⇩</button>
    <button class="tb" title="Delete row" onclick={() => tableCmd("deleteRow")}>−⇩</button>
    <button class="tb" title="Add column right" onclick={() => tableCmd("addColumnAfter")}
      >+⇥</button
    >
    <button class="tb" title="Delete column" onclick={() => tableCmd("deleteColumn")}>−⇥</button>
    <button class="tb" title="Toggle header row" onclick={toggleHeaderRow}>⇱</button>
    <button class="tb" title="Delete table" onclick={deleteTable}>⌫⊞</button>
  {/if}

  {#if enableMath}
    <span class="sep"></span>

    <button
      class="tb m"
      class:active={a.mathInline}
      title="Insert inline math ($...$)"
      onclick={insertMathInline}>√x</button
    >
    <button
      class="tb m"
      class:active={a.mathDisplay}
      title="Insert display math ($$...$$)"
      onclick={insertMathDisplay}>∫</button
    >
  {/if}

  <span class="sep"></span>
  <button class="tb" class:active={a.mermaid} title="Insert Mermaid diagram" onclick={insertMermaid}
    >◈</button
  >

  {#if enableFootnotes}
    <button class="tb" class:active={a.footnoteRef} title="Insert footnote" onclick={insertFootnote}
      >†</button
    >
  {/if}

  {#if onExportPdf}
    <span class="sep"></span>
    <button class="tb" title="Export PDF (Ctrl+Shift+E)" onclick={onExportPdf}>PDF</button>
  {/if}

  {#if pluginButtons.length > 0}
    <span class="sep"></span>
    {#each pluginButtons as btn (btn.fullId)}
      {@const active = (() => {
        void version;
        try {
          return btn.isActive ? btn.isActive() : false;
        } catch {
          return false;
        }
      })()}
      {@const disabled = (() => {
        void version;
        try {
          return btn.isDisabled ? btn.isDisabled() : false;
        } catch {
          return false;
        }
      })()}
      <button
        class="tb tb-plugin"
        class:active
        {disabled}
        title={btn.title ?? btn.label}
        onclick={() => {
          void Promise.resolve()
            .then(() => btn.onClick())
            .catch((e) => console.error(`[plugin:${btn.pluginId}] toolbar button error:`, e));
        }}
      >
        {#if btn.icon}
          <span class="tb-plugin-icon">{btn.icon}</span>
        {/if}
        <span>{btn.label}</span>
      </button>
    {/each}
  {/if}
</div>

<style>
  .toolbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px;
    padding: 4px 8px;
    border-bottom: 1px solid rgba(127, 127, 127, 0.25);
    background: rgba(127, 127, 127, 0.04);
  }

  .sep {
    width: 1px;
    height: 18px;
    margin: 0 4px;
    background: rgba(127, 127, 127, 0.3);
  }

  .tb {
    border: none;
    background: transparent;
    color: inherit;
    min-width: 28px;
    height: 26px;
    padding: 0 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border-radius: 5px;
    cursor: pointer;
    font-size: 13px;
    line-height: 1;
  }

  .tb-plugin {
    font-size: 0.78rem;
    padding: 0 8px;
  }

  .tb:hover:not(:disabled) {
    background: rgba(127, 127, 127, 0.15);
  }

  .tb:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .tb.active {
    background: rgba(37, 99, 235, 0.22);
  }

  .tb-select {
    border: none;
    background: transparent;
    color: inherit;
    height: 26px;
    padding: 0 4px;
    border-radius: 5px;
    cursor: pointer;
    font-size: 12px;
    line-height: 1;
  }

  .tb-select:hover {
    background: rgba(127, 127, 127, 0.15);
  }

  .tb.h {
    font-weight: 700;
    font-size: 12px;
  }

  .tb.b {
    font-weight: 700;
  }

  .tb.i {
    font-style: italic;
  }

  .tb.s {
    text-decoration: line-through;
  }

  .tb.c {
    font-family: ui-monospace, monospace;
    font-size: 11px;
  }

  .tb.m {
    font-family: "KaTeX_Main", Georgia, serif;
    font-size: 12px;
  }
</style>

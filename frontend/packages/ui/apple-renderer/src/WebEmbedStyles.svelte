<!--
  Global embed layout rules the web chat gets from the composer.

  On web these :global(.ProseMirror …) rules (group rows, horizontal card
  scrolling, unified embed sizing) ship with MessageInput, which is always
  mounted next to the chat. The Apple renderer has no composer, so it mounts
  this style-only component once, as GroupedResultPreviewHarness does.
-->
<style>
  @import '../../src/components/enter_message/MessageInput.styles.css';
  @import '../../src/components/enter_message/EmbeddPreview.styles.css';
</style>

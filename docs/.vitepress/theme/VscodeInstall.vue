<script setup lang="ts">
// Buttons that open VS Code on Kofra's extension page. The vscode: link is the one the Marketplace's own
// Install button uses: the browser asks to open VS Code, which shows the extension with its Install button.
const id = "kofra.kofra";
const marketplace = `https://marketplace.visualstudio.com/items?itemName=${id}`;
</script>

<template>
  <div class="kv">
    <div class="kv-row">
      <a class="kv-btn kv-primary" :href="`vscode:extension/${id}`">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
        <span>Install in VS Code</span>
      </a>
      <a class="kv-btn" :href="`vscode-insiders:extension/${id}`">VS Code Insiders</a>
      <a class="kv-btn kv-quiet" :href="marketplace" target="_blank" rel="noreferrer">Marketplace page</a>
    </div>
    <p class="kv-note">Your browser asks to open VS Code, which shows Kofra's extension with its <b>Install</b> button.</p>
  </div>
</template>

<style scoped>
.kv { margin: 16px 0 20px; }
.kv-row { display: flex; flex-wrap: wrap; gap: 10px; }
.kv-btn {
  display: inline-flex; align-items: center; gap: 8px; height: 40px; padding: 0 16px; border-radius: 20px;
  border: 1px solid var(--vp-c-divider); background: var(--vp-c-bg-soft); color: var(--vp-c-text-1);
  font-size: 14px; font-weight: 600; text-decoration: none !important; transition: border-color .2s, background .2s;
}
.kv-btn:hover { border-color: var(--vp-c-brand-1); }
.kv-primary { background: var(--vp-c-brand-3); border-color: var(--vp-c-brand-3); color: #fff; }
.kv-primary:hover { background: var(--vp-c-brand-2); border-color: var(--vp-c-brand-2); }
.kv-quiet { background: transparent; }
.kv-btn svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.kv-note { margin: 10px 0 0 !important; font-size: 13px; color: var(--vp-c-text-2); }
</style>

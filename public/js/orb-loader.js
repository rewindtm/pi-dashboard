// Indicatori di caricamento con le "thinking orbs" (https://github.com/Jakubantalik/thinking-orbs, MIT).
// Si usa il solo motore (orbs.js) con un loop su canvas, senza il componente React: come in POSTE POLIS,
// l'animazione non si ferma con prefers-reduced-motion e non dipende da IntersectionObserver.
//
// orbHtml(testo, stato, size) restituisce l'HTML da mettere in innerHTML: le orb vengono avviate
// da un observer quando il canvas entra nel DOM e fermate quando ne esce.
function orbHtml(label, state, size) {
  const s = size || 20;
  const text = label === undefined ? 'Caricamento…' : label;
  return `<span class="inline-flex items-center gap-2 align-middle text-gray-500 dark:text-gray-400"><canvas data-orb="${state || 'working'}" data-size="${s}" role="img" aria-label="${text || 'Caricamento'}" style="width:${s}px;height:${s}px;display:block"></canvas>${text ? '<span>' + text + '</span>' : ''}</span>`;
}

(function () {
  function mountIn(root) {
    if (!window.ThinkingOrbs || !root.querySelectorAll) return;
    const list = root.matches && root.matches('canvas[data-orb]') ? [root] : root.querySelectorAll('canvas[data-orb]');
    list.forEach((c) => {
      if (c._orbStop) return;
      const dark = document.documentElement.classList.contains('dark');
      c._orbStop = window.ThinkingOrbs.mount(c, { state: c.dataset.orb, size: Number(c.dataset.size) || 20, dark });
    });
  }
  function stopIn(root) {
    if (!root.querySelectorAll) return;
    const list = root.matches && root.matches('canvas[data-orb]') ? [root] : root.querySelectorAll('canvas[data-orb]');
    list.forEach((c) => { if (c._orbStop) { c._orbStop(); c._orbStop = null; } });
  }
  new MutationObserver((muts) => {
    for (const m of muts) {
      m.removedNodes.forEach(stopIn);
      m.addedNodes.forEach(mountIn);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('DOMContentLoaded', () => mountIn(document));
})();

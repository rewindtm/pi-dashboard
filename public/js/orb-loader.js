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

// ---------------------------------------------------------------- modale di caricamento
// Conta le richieste fetch in corso; busyUntilIdle(testo, stato) mostra una finestra con l'orb finché
// le richieste partite dopo il click non sono finite (massimo 20 s), così il cambio pagina si vede.
let pendingFetches = 0;
(function () {
  const realFetch = window.fetch.bind(window);
  window.fetch = function () {
    pendingFetches++;
    const done = () => { pendingFetches = Math.max(0, pendingFetches - 1); };
    const p = realFetch.apply(null, arguments);
    p.then(done, done);
    return p;
  };
})();

let busyEl = null;
let busyToken = 0;

function showBusy(label, state) {
  if (!busyEl) {
    busyEl = document.createElement('div');
    busyEl.className = 'fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-sm';
    busyEl.setAttribute('role', 'status');
    document.body.appendChild(busyEl);
  }
  busyEl.innerHTML = '<div class="flex flex-col items-center gap-3 rounded-xl border border-border-light bg-panel-light px-10 py-7 shadow-2xl dark:border-border-dark dark:bg-panel-dark">'
    + '<canvas data-orb="' + (state || 'working') + '" data-size="64" role="img" aria-label="' + label + '" style="width:64px;height:64px;display:block"></canvas>'
    + '<div class="text-sm font-medium text-gray-600 dark:text-gray-300">' + label + '</div></div>';
  busyEl.style.display = 'flex';
}

function hideBusy() {
  if (busyEl) { busyEl.style.display = 'none'; busyEl.innerHTML = ''; }
}

function busyUntilIdle(label, state) {
  const token = ++busyToken;
  const started = Date.now();
  let shown = false;
  const tick = () => {
    if (token !== busyToken) return;
    const idle = pendingFetches === 0;
    if (!idle && !shown && Date.now() - started > 200) { showBusy(label || 'Caricamento…', state); shown = true; }
    if ((idle && Date.now() - started > 300) || Date.now() - started > 20000) { hideBusy(); return; }
    setTimeout(tick, 120);
  };
  setTimeout(tick, 120);
}

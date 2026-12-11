// Pagina "Cloud (rclone)": remote, rinnovo token OneDrive, sfoglia e mount.
// Usa gli helper di app.js (esc, jsArg, authHeaders, notyf).
let rcHome = '';
let rcRemotes = [];
let rcBrowseState = { remote: '', path: '' };

async function rcApi(method, url, body) {
  const res = await fetch('/api/rclone' + url, {
    method,
    headers: { ...authHeaders(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* risposta non JSON */ }
  if (!res.ok) throw new Error(data.error || 'errore ' + res.status);
  return data;
}

async function loadRclone() {
  await rcLoadRemotes();
  rcLoadMounts();
}

// ---------------------------------------------------------------- remote
async function rcLoadRemotes() {
  const tbody = document.querySelector('#rc-remotes tbody');
  tbody.innerHTML = '<tr><td colspan="4">' + orbHtml() + '</td></tr>';
  try {
    const d = await rcApi('GET', '/remotes');
    rcRemotes = d.remotes;
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="4">Errore: ' + esc(err.message) + '</td></tr>';
    return;
  }
  tbody.innerHTML = rcRemotes.map((r) => `<tr>
      <td class="font-semibold">${esc(r.name)}</td>
      <td>${esc(r.type)}${r.driveType ? ' <span class="text-xs text-gray-500 dark:text-gray-400">(' + esc(r.driveType) + ')</span>' : ''}</td>
      <td id="rc-status-${esc(r.name)}"><span class="badge">Da controllare</span></td>
      <td class="space-x-1 whitespace-nowrap">
        <button class="btn-secondary !px-2 !py-1 text-xs" onclick="rcTest(${jsArg(r.name)})">Testa</button>
        <button class="btn-secondary !px-2 !py-1 text-xs" onclick="rcOpenBrowse(${jsArg(r.name)}, '')">Sfoglia</button>
        ${r.type === 'onedrive' ? `<button class="btn-secondary !px-2 !py-1 text-xs" onclick="rcPrepareRenew(${jsArg(r.name)})">Rinnova token</button>` : ''}
        <button class="btn-danger !px-2 !py-1 text-xs" onclick="rcDeleteRemote(${jsArg(r.name)})">Elimina</button>
      </td>
    </tr>`).join('') || '<tr><td colspan="4">Nessun remote configurato</td></tr>';
  rcFillSelects();
  // controlla lo stato di ciascun remote, uno alla volta (ogni test è una chiamata di rete)
  for (const r of rcRemotes) await rcTest(r.name, true);
}

function rcFillSelects() {
  const opts = rcRemotes.map((r) => `<option value="${esc(r.name)}">${esc(r.name)}</option>`).join('');
  for (const id of ['rc-mount-remote', 'rc-browse-remote']) {
    const el = document.getElementById(id);
    const keep = el.value;
    el.innerHTML = opts;
    if (keep && rcRemotes.some((r) => r.name === keep)) el.value = keep;
  }
}

async function rcTest(name, quiet) {
  const cell = document.getElementById('rc-status-' + name);
  if (cell) cell.innerHTML = '<span class="badge">Controllo...</span>';
  try {
    const d = await rcApi('POST', '/remotes/' + encodeURIComponent(name) + '/test');
    if (cell) cell.innerHTML = d.ok
      ? '<span class="badge badge-ok">Token valido</span>'
      : `<span class="badge badge-alert" title="${esc(d.error)}">${d.expired ? 'Token scaduto o rifiutato' : 'Errore'}</span><div class="mt-1 max-w-xs truncate text-xs text-gray-500 dark:text-gray-400" title="${esc(d.error)}">${esc(d.error)}</div>`;
    if (!quiet) (d.ok ? notyf.success : notyf.error)(d.ok ? name + ': connessione riuscita' : name + ': ' + d.error);
  } catch (err) {
    if (cell) cell.innerHTML = '<span class="badge badge-alert">Errore</span>';
    if (!quiet) notyf.error(err.message);
  }
}

async function rcDeleteRemote(name) {
  if (!confirm('Eliminare il remote "' + name + '" da rclone.conf? Il token andrà perso.')) return;
  try {
    await rcApi('DELETE', '/remotes/' + encodeURIComponent(name));
    notyf.success('Remote eliminato');
    rcLoadRemotes();
  } catch (err) { notyf.error(err.message); }
}

// ---------------------------------------------------------------- OneDrive
function rcPrepareRenew(name) {
  document.getElementById('rc-od-name').value = name;
  document.getElementById('rc-od-token').focus();
  document.getElementById('rc-od-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function rcSaveOnedrive() {
  const out = document.getElementById('rc-od-out');
  const name = document.getElementById('rc-od-name').value.trim();
  const tokenEl = document.getElementById('rc-od-token');
  const driveId = document.getElementById('rc-od-driveid').value.trim();
  const driveType = document.getElementById('rc-od-drivetype').value;
  if (!name || !tokenEl.value.trim()) { out.textContent = 'Inserisci nome e token.'; return; }
  out.textContent = 'Salvataggio e test in corso...';
  try {
    const d = await rcApi('POST', '/remotes/onedrive', { name, token: tokenEl.value, driveId: driveId || undefined, driveType: driveType || undefined });
    tokenEl.value = ''; // il token non resta nella pagina
    out.textContent = (d.renewed ? 'Token rinnovato' : 'Remote creato') + ' (' + d.driveType + '). ' +
      (d.test.ok ? 'Connessione riuscita.' : 'Salvato, ma il test non è riuscito: ' + d.test.error);
    rcLoadRemotes();
  } catch (err) {
    out.textContent = 'Errore: ' + err.message;
  }
}

// ---------------------------------------------------------------- sfoglia
function rcOpenBrowse(remote, path) {
  document.getElementById('rc-browse-remote').value = remote;
  rcBrowse(remote, path);
  document.getElementById('rc-browse-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function rcBrowse(remote, path) {
  remote = remote || document.getElementById('rc-browse-remote').value;
  if (!remote) return;
  rcBrowseState = { remote, path: path || '' };
  const list = document.getElementById('rc-browse-list');
  const crumb = document.getElementById('rc-browse-path');
  crumb.textContent = remote + ':/' + rcBrowseState.path;
  list.innerHTML = '<div class="text-sm text-gray-500 dark:text-gray-400">' + orbHtml() + '</div>';
  try {
    const d = await rcApi('GET', '/browse?remote=' + encodeURIComponent(remote) + '&path=' + encodeURIComponent(rcBrowseState.path));
    const up = rcBrowseState.path ? `<li><button class="text-accent hover:underline" onclick="rcBrowse(${jsArg(remote)}, ${jsArg(rcBrowseState.path.split('/').slice(0, -1).join('/'))})">.. (su)</button></li>` : '';
    list.innerHTML = '<ul class="space-y-1 text-sm">' + up + d.dirs.map((n) => {
      const p = (rcBrowseState.path ? rcBrowseState.path + '/' : '') + n;
      return `<li><button class="hover:text-accent hover:underline" onclick="rcBrowse(${jsArg(remote)}, ${jsArg(p)})">${esc(n)}</button></li>`;
    }).join('') + '</ul>' + (d.dirs.length ? '' : '<div class="text-sm text-gray-500 dark:text-gray-400">Nessuna sottocartella</div>');
  } catch (err) {
    list.innerHTML = '<div class="text-sm text-red-500">Errore: ' + esc(err.message) + '</div>';
  }
}

function rcUseFolder() {
  if (!rcBrowseState.remote) return;
  document.getElementById('rc-mount-remote').value = rcBrowseState.remote;
  document.getElementById('rc-mount-path').value = rcBrowseState.path;
  const mp = document.getElementById('rc-mount-point');
  if (!mp.value) mp.value = (rcHome || '/home/rewi') + '/' + rcBrowseState.remote;
  document.getElementById('rc-mount-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ---------------------------------------------------------------- mount
async function rcLoadMounts() {
  const tbody = document.querySelector('#rc-mounts tbody');
  try {
    const d = await rcApi('GET', '/mounts');
    rcHome = d.home || rcHome;
    tbody.innerHTML = d.mounts.map((m) => {
      const ok = m.mounted && m.active === 'active';
      const badge = ok ? '<span class="badge badge-ok">Montato</span>'
        : m.active === 'failed' ? '<span class="badge badge-alert">Errore</span>'
        : m.active === 'activating' ? '<span class="badge badge-warn">Avvio...</span>'
        : '<span class="badge">Fermo</span>';
      return `<tr>
        <td><div class="font-semibold">${esc(m.remote)}:${esc(m.path)}</div><div class="font-mono text-xs text-gray-500 dark:text-gray-400">${esc(m.opts)}</div></td>
        <td class="font-mono text-xs">${esc(m.mountpoint)}</td>
        <td>${badge}</td>
        <td><label class="flex items-center gap-1.5 text-xs"><input type="checkbox" ${m.enabled ? 'checked' : ''} onchange="rcMountAction(${jsArg(m.id)}, this.checked ? 'enable' : 'disable')"> al boot</label></td>
        <td class="space-x-1 whitespace-nowrap">
          ${ok ? `<button class="btn-secondary !px-2 !py-1 text-xs" onclick="rcMountAction(${jsArg(m.id)}, 'stop')">Ferma</button>`
               : `<button class="btn !px-2 !py-1 text-xs" onclick="rcMountAction(${jsArg(m.id)}, 'start')">Avvia</button>`}
          <button class="btn-secondary !px-2 !py-1 text-xs" onclick="rcMountAction(${jsArg(m.id)}, 'restart')">Riavvia</button>
          <button class="btn-secondary !px-2 !py-1 text-xs" onclick="rcMountLog(${jsArg(m.id)})">Log</button>
          <button class="btn-danger !px-2 !py-1 text-xs" onclick="rcDeleteMount(${jsArg(m.id)})">Elimina</button>
        </td></tr>`;
    }).join('') || '<tr><td colspan="5">Nessun mount configurato</td></tr>';
    const mp = document.getElementById('rc-mount-point');
    if (!mp.value && rcHome) mp.placeholder = rcHome + '/onedrive';
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="5">Errore: ' + esc(err.message) + '</td></tr>';
  }
}

async function rcMountAction(id, action) {
  try {
    await rcApi('POST', '/mounts/' + encodeURIComponent(id) + '/' + action);
    notyf.success('Fatto: ' + action);
  } catch (err) { notyf.error(err.message); }
  setTimeout(rcLoadMounts, action === 'start' || action === 'restart' ? 1500 : 200);
}

async function rcCreateMount() {
  const out = document.getElementById('rc-mount-out');
  const body = {
    remote: document.getElementById('rc-mount-remote').value,
    path: document.getElementById('rc-mount-path').value.trim(),
    mountpoint: document.getElementById('rc-mount-point').value.trim() || document.getElementById('rc-mount-point').placeholder,
    cacheMode: document.getElementById('rc-mount-cache').value,
    allowOther: document.getElementById('rc-mount-allow').checked,
    autostart: document.getElementById('rc-mount-auto').checked,
  };
  if (!body.remote || !body.mountpoint) { out.textContent = 'Scegli remote e cartella di mount.'; return; }
  out.textContent = 'Creazione del mount in corso...';
  try {
    const d = await rcApi('POST', '/mounts', body);
    out.textContent = d.mounted ? 'Mount attivo su ' + body.mountpoint + '.' : 'Servizio creato, ma il mount non è ancora comparso: controlla il Log.';
    rcLoadMounts();
  } catch (err) { out.textContent = 'Errore: ' + err.message; }
}

async function rcMountLog(id) {
  try {
    const d = await rcApi('GET', '/mounts/' + encodeURIComponent(id) + '/log');
    const box = document.getElementById('rc-log-card');
    document.getElementById('rc-log').textContent = d.log || '(nessun log)';
    document.getElementById('rc-log-title').textContent = 'Log: ' + id;
    box.classList.remove('hidden');
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) { notyf.error(err.message); }
}

async function rcDeleteMount(id) {
  if (!confirm('Fermare ed eliminare questo mount? I file sul cloud non vengono toccati.')) return;
  try {
    await rcApi('DELETE', '/mounts/' + encodeURIComponent(id));
    notyf.success('Mount eliminato');
  } catch (err) { notyf.error(err.message); }
  rcLoadMounts();
}

// Pagina "Cluster" (k3s, sola lettura): nodi, workload, pod, servizi e log dei pod.
// Usa gli helper di app.js (esc, jsArg, authHeaders).
let clState = null;
let clTimer = null;

async function clApi(url) {
  const res = await fetch('/api/cluster' + url, { headers: authHeaders() });
  let data = {};
  try { data = await res.json(); } catch { /* risposta non JSON */ }
  if (!res.ok) throw new Error(data.error || 'errore ' + res.status);
  return data;
}

function clBadge(text, kind) {
  return `<span class="badge ${kind}">${esc(text)}</span>`;
}

function clPhaseBadge(phase) {
  if (phase === 'Running' || phase === 'Succeeded') return clBadge(phase, 'badge-ok');
  if (phase === 'Pending' || phase === 'Terminating' || phase === 'ContainerCreating') return clBadge(phase, 'badge-warn');
  return clBadge(phase, 'badge-alert');
}

async function loadCluster() {
  const status = document.getElementById('cl-status');
  status.textContent = 'Caricamento...';
  try {
    clState = await clApi('/overview');
  } catch (err) {
    status.textContent = '';
    document.getElementById('cl-cards').innerHTML = `<div class="card text-sm text-red-500 sm:col-span-2 lg:col-span-4">Cluster non raggiungibile: ${esc(err.message)}</div>`;
    return;
  }
  status.textContent = 'Aggiornato ' + new Date().toLocaleTimeString('it-IT');
  renderCluster();
  // aggiornamento automatico finché la pagina resta aperta
  clearTimeout(clTimer);
  clTimer = setTimeout(() => {
    if (!document.getElementById('cluster-view').classList.contains('hidden')) loadCluster();
  }, 20000);
}

function renderCluster() {
  const { nodes, pods, deployments, services } = clState;
  const nodesReady = nodes.filter((n) => n.ready).length;
  const podsRun = pods.filter((p) => p.phase === 'Running').length;
  const podsBad = pods.filter((p) => !['Running', 'Succeeded'].includes(p.phase)).length;
  const depOk = deployments.filter((d) => d.ready >= d.desired).length;
  const card = (label, value, sub, kind) => `<div class="card">
      <div class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400"><span>${label}</span>${kind ? clBadge(kind === 'badge-ok' ? 'OK' : 'Attenzione', kind) : ''}</div>
      <div class="big-value mt-1">${value}</div><div class="mt-1 text-xs text-gray-500 dark:text-gray-400">${sub}</div></div>`;
  document.getElementById('cl-cards').innerHTML =
    card('Nodi pronti', `${nodesReady}<span class="text-sm font-medium text-gray-500"> / ${nodes.length}</span>`, nodes.map((n) => esc(n.name)).join(' · '), nodesReady === nodes.length ? 'badge-ok' : 'badge-warn') +
    card('Pod in esecuzione', `${podsRun}<span class="text-sm font-medium text-gray-500"> / ${pods.length}</span>`, podsBad ? podsBad + ' non in esecuzione' : 'tutti regolari', podsBad ? 'badge-warn' : 'badge-ok') +
    card('Deployment', `${depOk}<span class="text-sm font-medium text-gray-500"> / ${deployments.length}</span>`, 'completi (repliche pronte)', depOk === deployments.length ? 'badge-ok' : 'badge-warn') +
    card('Servizi', String(services.length), services.filter((s) => s.type === 'NodePort').length + ' esposti con NodePort', '');

  document.querySelector('#cl-nodes tbody').innerHTML = nodes.map((n) => `<tr>
      <td class="font-semibold">${esc(n.name)}</td>
      <td>${n.ready ? clBadge('Pronto', 'badge-ok') : clBadge(n.reason || 'Non pronto', 'badge-alert')}${n.unschedulable ? ' ' + clBadge('Cordon', 'badge-warn') : ''}</td>
      <td>${esc(n.roles.join(', '))}</td>
      <td class="font-mono text-xs">${esc(n.ip)}</td>
      <td>${esc(n.version)}</td>
      <td>${n.usage ? esc(n.usage.cpuPct) + ' CPU · ' + esc(n.usage.memPct) + ' RAM' : '<span class="text-gray-400">n/d</span>'}</td>
      <td>${esc(n.age)}</td></tr>`).join('') || '<tr><td colspan="7">Nessun nodo</td></tr>';

  document.querySelector('#cl-deploys tbody').innerHTML = deployments.map((d) => `<tr>
      <td>${esc(d.namespace)}</td><td class="font-semibold">${esc(d.name)}</td>
      <td>${d.ready >= d.desired ? clBadge(d.ready + '/' + d.desired, 'badge-ok') : clBadge(d.ready + '/' + d.desired, d.ready ? 'badge-warn' : 'badge-alert')}</td>
      <td class="font-mono text-xs">${esc(d.image)}</td><td>${esc(d.age)}</td></tr>`).join('') || '<tr><td colspan="5">Nessun deployment</td></tr>';

  const order = (p) => (p.phase === 'Running' ? 1 : 0);
  document.querySelector('#cl-pods tbody').innerHTML = [...pods].sort((a, b) => order(a) - order(b) || a.namespace.localeCompare(b.namespace)).map((p) => `<tr>
      <td>${esc(p.namespace)}</td><td class="font-semibold">${esc(p.name)}</td>
      <td>${clPhaseBadge(p.phase)}</td><td>${esc(p.ready)}</td><td>${p.restarts}</td>
      <td>${esc(p.node || '—')}</td><td>${esc(p.age)}</td>
      <td><button class="btn-secondary !px-2 !py-1 text-xs" onclick="clLog(${jsArg(p.namespace)}, ${jsArg(p.name)})">Log</button></td></tr>`).join('') || '<tr><td colspan="8">Nessun pod</td></tr>';

  document.querySelector('#cl-services tbody').innerHTML = services.map((s) => `<tr>
      <td>${esc(s.namespace)}</td><td class="font-semibold">${esc(s.name)}</td><td>${esc(s.type)}</td>
      <td class="font-mono text-xs">${esc(s.clusterIP)}</td><td class="font-mono text-xs">${esc(s.ports)}</td></tr>`).join('') || '<tr><td colspan="5">Nessun servizio</td></tr>';
}

async function clLog(ns, name) {
  const box = document.getElementById('cl-log-card');
  box.classList.remove('hidden');
  document.getElementById('cl-log-title').textContent = 'Log · ' + ns + '/' + name;
  const pre = document.getElementById('cl-log');
  pre.textContent = 'Caricamento...';
  try {
    const d = await clApi('/pods/' + encodeURIComponent(ns) + '/' + encodeURIComponent(name) + '/log');
    pre.textContent = d.log || '(nessun log)';
    pre.scrollTop = pre.scrollHeight;
  } catch (err) {
    pre.textContent = 'Errore: ' + err.message;
  }
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ------------------------------------------------ integrazione con i progetti Docker
// Abbina un progetto Compose a un deployment k3s (rewindtm_nome-app -> nome) e mostra se è già attivo.
function clNormName(n) {
  return String(n).toLowerCase().replace(/^rewindtm[_-]/, '').replace(/[-_]app$/, '');
}

async function clMatchProjects() {
  try { return await clApi('/match'); } catch { return null; }
}

function clProjectCell(project, match) {
  if (!match) return '<span class="text-xs text-gray-400">n/d</span>';
  const key = clNormName(project.name);
  const dep = match.deployments.find((d) => d.name === key);
  const dockerUp = /running/i.test(project.status || '');
  if (dep && dep.ready > 0) {
    return clBadge('Attivo su k3s', 'badge-ok') + '<div class="mt-1 text-xs text-gray-500 dark:text-gray-400">' + esc(dep.ready + '/' + dep.desired) + ' · ' + esc(dep.nodes.join(', ') || '—') + '</div>' +
      (dockerUp ? '<div class="mt-1">' + clBadge('Attivo anche in Docker', 'badge-warn') + '</div>' : '');
  }
  if (dep) return clBadge('Su k3s fermo', 'badge-warn') + '<div class="mt-1 text-xs text-gray-500 dark:text-gray-400">' + esc(dep.ready + '/' + dep.desired) + ' repliche</div>';
  if (match.manifests.includes(key)) return clBadge('Manifest disponibile', 'badge');
  return '<span class="text-xs text-gray-400">non su k3s</span>';
}

function clProjectButton(project, match) {
  if (!match) return '';
  const key = clNormName(project.name);
  const dep = match.deployments.find((d) => d.name === key);
  if (dep && dep.ready > 0) return '<button class="btn-secondary !px-2 !py-1 text-xs" disabled title="Già in esecuzione su k3s">Già su k3s</button>';
  if (!dep && !match.manifests.includes(key)) return '';
  const dockerUp = /running/i.test(project.status || '');
  return '<button class="btn-secondary !px-2 !py-1 text-xs" onclick="clStartProject(' + jsArg(key) + ', ' + dockerUp + ')">Avvia su k3s</button>';
}

async function clStartProject(name, dockerUp) {
  if (dockerUp && !confirm('Il progetto è già attivo in Docker. Avviarlo anche su k3s può creare conflitti di porte e dati. Continuare?')) return;
  try {
    const res = await fetch('/api/cluster/start', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || d.message || 'errore ' + res.status);
    notyf.success(name + ': ' + (d.message || 'avviato'));
    setTimeout(loadDockerProjects, 4000);
  } catch (err) {
    notyf.error(err.message);
  }
}

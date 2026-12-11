let TOKEN = localStorage.getItem('pi_dashboard_token') || '';

const notyf = new Notyf({
  duration: 4000,
  position: { x: 'right', y: 'top' },
  dismissible: true,
});

// Escape per tutto ciò che finisce in innerHTML (nomi file, SSID, descrizioni repo, errori...).
function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Argomento stringa sicuro dentro un attributo onclick="fn(...)".
function jsArg(v) {
  return esc(JSON.stringify(String(v == null ? '' : v)));
}

function authHeaders() {
  return { Authorization: 'Bearer ' + TOKEN };
}

async function login() {
  const input = document.getElementById('token-input').value.trim();
  if (!input) return;
  const res = await fetch('/api/login', { headers: { Authorization: 'Bearer ' + input } });
  const data = await res.json();
  if (data.ok) {
    TOKEN = input;
    localStorage.setItem('pi_dashboard_token', TOKEN);
    showApp();
  } else {
    document.getElementById('login-error').textContent = data.error || 'Token non valido';
  }
}

document.getElementById('token-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') login();
});

function logout() {
  localStorage.removeItem('pi_dashboard_token');
  location.reload();
}

function showApp() {
  document.getElementById('login').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  initApp();
}

// --- Tema chiaro/scuro ---
function updateThemeIcon() {
  const isDark = document.documentElement.classList.contains('dark');
  document.getElementById('theme-icon-sun').classList.toggle('hidden', !isDark);
  document.getElementById('theme-icon-moon').classList.toggle('hidden', isDark);
}

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  localStorage.setItem('pi_dashboard_theme', isDark ? 'dark' : 'light');
  updateThemeIcon();
}

updateThemeIcon();

// --- Sidebar mobile ---
function toggleSidebar(open) {
  document.getElementById('sidebar').classList.toggle('-translate-x-full', !open);
  document.getElementById('sidebar-backdrop').classList.toggle('hidden', !open);
}

document.querySelectorAll('#sidebar .side-link').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#sidebar .side-link').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    btn.classList.add('active');
    document.getElementById('hostname').textContent = btn.textContent.trim();
    document.getElementById(btn.dataset.view).classList.remove('hidden');
    toggleSidebar(false);
    busyUntilIdle('Caricamento ' + btn.textContent.trim() + '…', { 'disks-view': 'searching', 'docker-view': 'composing', 'tunnel-view': 'connecting', 'wifi-view': 'listening', 'rclone-view': 'weaving', 'cluster-view': 'connecting' }[btn.dataset.view] || 'working');
    if (btn.dataset.view === 'system-view') loadSystem();
    if (btn.dataset.view === 'services-view') loadServices();
    if (btn.dataset.view === 'files-view') loadFiles('');
    if (btn.dataset.view === 'disks-view') loadDisks();
    if (btn.dataset.view === 'docker-view') loadDocker();
    if (btn.dataset.view === 'wifi-view') loadWifi();
    if (btn.dataset.view === 'updates-view') resetUpdatesView();
    if (btn.dataset.view === 'github-view') loadGithubStatus();
    if (btn.dataset.view === 'tunnel-view') loadTunnel();
    if (btn.dataset.view === 'cluster-view') loadCluster();
    if (btn.dataset.view === 'db-view') loadDbView();
    if (btn.dataset.view === 'rclone-view') loadRclone();
    if (btn.dataset.view === 'terminal-view' && window.fitAddon) setTimeout(() => window.fitAddon.fit(), 50);
  });
});

let initialized = false;
function initApp() {
  if (initialized) return;
  initialized = true;
  initTerminal();
  loadSystem();
  checkRaid();
  setInterval(checkRaid, 60000);
  setInterval(() => {
    if (!document.getElementById('system-view').classList.contains('hidden')) loadSystem();
    if (!document.getElementById('docker-view').classList.contains('hidden')) {
      loadDockerContainers();
      loadDockerProjects();
    }
  }, 5000);
}

function initTerminal() {
  const term = new Terminal({ theme: { background: '#000000' }, fontSize: 14 });
  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(document.getElementById('terminal'));
  fitAddon.fit();
  window.fitAddon = fitAddon;

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(proto + '://' + location.host + '/ws/terminal?token=' + encodeURIComponent(TOKEN));
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'data') term.write(msg.data);
    if (msg.type === 'exit') term.write('\r\n[processo terminato]\r\n');
  };
  term.onData((data) => ws.send(JSON.stringify({ type: 'input', data })));
  const sendResize = () => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
  ws.onopen = sendResize;
  window.addEventListener('resize', () => { fitAddon.fit(); sendResize(); });
}

function fmtBytes(n) {
  if (!n && n !== 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return v.toFixed(1) + ' ' + units[i];
}

const STAT_ICONS = {
  cpu: { bg: 'bg-blue-500', svg: '<path stroke-linecap="round" stroke-linejoin="round" d="M8.25 3v2.25M15.75 3v2.25M8.25 18.75V21M15.75 18.75V21M3 8.25h2.25M3 15.75h2.25M18.75 8.25H21M18.75 15.75H21M5.25 6.75h13.5v10.5H5.25V6.75z" /><path stroke-linecap="round" stroke-linejoin="round" d="M9 9h6v6H9V9z" />' },
  load: { bg: 'bg-accent', svg: '<path stroke-linecap="round" stroke-linejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75Z" />' },
  temp: { bg: 'bg-amber-500', svg: '<path stroke-linecap="round" stroke-linejoin="round" d="M15.362 5.214A8.252 8.252 0 0112 21 8.25 8.25 0 016.038 7.048 8.287 8.287 0 009 9.6a8.983 8.983 0 013.361-6.867 8.21 8.21 0 003 2.48z" /><path stroke-linecap="round" stroke-linejoin="round" d="M12 18a3.75 3.75 0 00.495-7.468 5.99 5.99 0 00-1.925 3.547 5.975 5.975 0 01-2.133-1.001A3.75 3.75 0 0012 18z" />' },
  ram: { bg: 'bg-purple-500', svg: '<path stroke-linecap="round" stroke-linejoin="round" d="M6.75 3v2.25M6.75 3H4.5A2.25 2.25 0 002.25 5.25v13.5A2.25 2.25 0 004.5 21h15a2.25 2.25 0 002.25-2.25V5.25A2.25 2.25 0 0019.5 3h-2.25m-9 0h9m-9 0v2.25m9-2.25v2.25m-9 0h9M6.75 5.25v13.5h10.5V5.25" />' },
  uptime: { bg: 'bg-gray-500', svg: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 6v6l4 2" /><circle cx="12" cy="12" r="9" stroke-linecap="round" stroke-linejoin="round" fill="none" />' },
  os: { bg: 'bg-slate-500', svg: '<path stroke-linecap="round" stroke-linejoin="round" d="M9 17.25v1.007a3 3 0 01-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0115 18.257V17.25m6-12V15a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 15V5.25m18 0A2.25 2.25 0 0018.75 3H5.25A2.25 2.25 0 003 5.25m18 0V12a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 12V5.25" />' },
  disk: { bg: 'bg-indigo-500', svg: '<path stroke-linecap="round" stroke-linejoin="round" d="M20.25 6.375c0 2.278-3.694 4.125-8.25 4.125S3.75 8.653 3.75 6.375m16.5 0c0-2.278-3.694-4.125-8.25-4.125S3.75 4.097 3.75 6.375m16.5 0v11.25c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125V6.375m16.5 5.625c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125" />' },
};

function statCard(key, label, value, sub) {
  const icon = STAT_ICONS[key] || STAT_ICONS.os;
  return `<div class="stat-card !gap-4 !p-5">
    <span class="stat-icon ${icon.bg} !h-11 !w-11 !rounded-[9px]"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" class="h-6 w-6">${icon.svg}</svg></span>
    <div class="min-w-0">
      <div class="text-sm text-gray-500 dark:text-gray-400">${label}</div>
      <div class="truncate text-2xl font-bold leading-tight text-gray-800 dark:text-gray-100">${value}</div>
      ${sub ? `<div class="truncate text-xs text-gray-500 dark:text-gray-400">${sub}</div>` : ''}
    </div>
  </div>`;
}

async function loadPihole() {
  const card = document.getElementById('pihole-card');
  if (!card) return;
  try {
    const res = await fetch('/api/pihole', { headers: authHeaders() });
    if (!res.ok) { card.classList.add('hidden'); return; }
    const d = await res.json();
    const n = (v) => Number(v).toLocaleString('it-IT');
    const pct = Number(d.percentBlocked).toFixed(1).replace('.', ',');
    const on = d.blocking === 'enabled';
    const badge = document.getElementById('pihole-badge');
    badge.className = 'badge ' + (on ? 'badge-ok' : 'badge-warn');
    badge.textContent = on ? 'Blocco attivo' : 'Blocco disattivato';
    // Dietro il tunnel Cloudflare la porta 8081 non è raggiungibile: si usa l'IP Tailscale del Pi.
    const isIp = /^[\d.]+$/.test(location.hostname) || location.hostname === 'localhost';
    document.getElementById('pihole-link').href = 'http://' + (isIp ? location.hostname : (d.adminHost || location.hostname)) + ':8081/admin';
    const tile = (label, value, sub) => `<div class="rounded-lg border border-border-light p-3 dark:border-border-dark">
      <div class="text-xs text-gray-500 dark:text-gray-400">${label}</div>
      <div class="font-display text-2xl font-bold leading-tight">${value}</div>
      ${sub ? `<div class="text-xs text-gray-500 dark:text-gray-400">${sub}</div>` : ''}</div>`;
    const top = d.topBlocked.length
      ? d.topBlocked.map((t) => `<div class="flex items-center justify-between gap-3 text-sm"><span class="truncate font-mono text-xs">${esc(t.domain)}</span><span class="shrink-0 text-gray-500 dark:text-gray-400">${n(t.count)}</span></div>`).join('')
      : '<div class="text-sm text-gray-500 dark:text-gray-400">Nessun dominio bloccato finora</div>';
    document.getElementById('pihole-body').innerHTML = `
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
        ${tile('Richieste (24 h)', n(d.total), n(d.clients) + ' client attivi')}
        ${tile('Bloccate', n(d.blocked), pct + '% del totale')}
        ${tile('Domini nelle liste', n(d.domainsOnLists), 'blocklist attive')}
        ${tile('Dal cache', n(d.cached), n(d.forwarded) + ' inoltrate')}
      </div>
      <div class="mt-4"><div class="mb-1.5 text-xs font-medium text-gray-500 dark:text-gray-400">Domini più bloccati</div><div class="space-y-1">${top}</div></div>`;
    card.classList.remove('hidden');
  } catch {
    card.classList.add('hidden');
  }
}

function fmtUptime(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? d + ' g ' + h + ' h' : h ? h + ' h ' + m + ' min' : m + ' min';
}

async function loadSystem() {
  loadPihole();
  try {
    const res = await fetch('/api/system/stats', { headers: authHeaders() });
    if (!res.ok) throw new Error('errore ' + res.status);
    const d = await res.json();
    document.getElementById('sidebar-host').textContent = d.os.hostname || '';
    const temp = d.cpuTemp && d.cpuTemp.main ? d.cpuTemp.main.toFixed(1).replace('.', ',') + ' °C' : 'n/d';
    const ramPct = d.mem.total ? (d.mem.used / d.mem.total) * 100 : 0;
    document.getElementById('system-subtitle').textContent =
      d.cpu.brand + ' · ' + d.os.distro + ' (' + d.os.arch + ') · Attivo da ' + fmtUptime(d.uptime);
    document.getElementById('system-cards').innerHTML = [
      statCard('load', 'Carico CPU · ' + d.cpu.cores + ' core', d.load.currentLoad.toFixed(0) + '%'),
      statCard('ram', 'RAM utilizzata', fmtBytes(d.mem.used) + ' / ' + fmtBytes(d.mem.total), ramPct.toFixed(0) + '% in uso'),
      statCard('temp', 'Temperatura', temp),
    ].join('');
    document.getElementById('system-fs').innerHTML = d.fs
      .filter((f) => f.size > 0)
      .map((f) => '<tr><td>' + esc(f.fs || f.mount) + '</td><td><span class="font-mono text-xs">' + esc(f.mount) + '</span></td>'
        + '<td>' + fmtBytes(f.used) + ' / ' + fmtBytes(f.size) + '</td>'
        + '<td><div class="flex items-center gap-3"><span class="w-12 text-right">' + Number(f.use).toFixed(1).replace('.', ',') + '%</span>'
        + '<div class="h-1.5 w-24 overflow-hidden rounded bg-gray-200 dark:bg-white/10"><div class="h-full bg-accent" style="width:' + Math.min(100, f.use) + '%"></div></div></div></td></tr>')
      .join('') || '<tr><td colspan="4" class="text-gray-500">Nessun filesystem</td></tr>';
    pushHistoryPoint(d.load.currentLoad, ramPct);
  } catch (err) {
    document.getElementById('system-cards').innerHTML = '<div class="card">Errore: ' + esc(err.message) + '</div>';
  }
}

// --- Grafico storico CPU/RAM ---
const history = { cpu: [], ram: [] };
const HISTORY_MAX = 60;

function pushHistoryPoint(cpu, ram) {
  history.cpu.push(cpu);
  history.ram.push(ram);
  if (history.cpu.length > HISTORY_MAX) { history.cpu.shift(); history.ram.shift(); }
  drawHistoryChart();
}

function drawHistoryChart() {
  const canvas = document.getElementById('history-chart');
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0) return;
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = rect.width;
  const h = rect.height;
  ctx.clearRect(0, 0, w, h);

  const isDark = document.documentElement.classList.contains('dark');
  ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = (h / 4) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  function drawLine(data, color) {
    if (data.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    data.forEach((v, i) => {
      const x = (i / (HISTORY_MAX - 1)) * w;
      const y = h - (Math.min(100, Math.max(0, v)) / 100) * h;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  drawLine(history.cpu, '#1f6feb');
  drawLine(history.ram, '#14b8a6');
}

window.addEventListener('resize', drawHistoryChart);

async function loadServices() {
  const tbody = document.querySelector('#services-table tbody');
  tbody.innerHTML = '<tr><td colspan="5">' + orbHtml() + '</td></tr>';
  try {
    const res = await fetch('/api/services', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    const running = d.services.filter((s) => s.sub === 'running').length;
    const cnt = document.getElementById('services-count');
    if (cnt) cnt.textContent = running + ' in esecuzione';
    tbody.innerHTML = d.services
      .map(
        (s) => `<tr>
          <td class="font-mono text-xs">${esc(s.unit)}</td><td>${esc(s.load)}</td>
          <td><span class="badge ${s.active === 'active' ? 'badge-ok' : s.active === 'failed' ? 'badge-alert' : ''}">${s.active === 'active' ? 'Attiva' : s.active === 'failed' ? 'Fallita' : 'Inattiva'}</span></td><td>${esc(s.sub)}</td>
          <td class="space-x-1">
            <button class="btn-secondary !px-2 !py-1 text-xs" onclick="serviceAction(${jsArg(s.unit)},'start')">start</button>
            <button class="btn-secondary !px-2 !py-1 text-xs" onclick="serviceAction(${jsArg(s.unit)},'stop')">stop</button>
            <button class="btn-secondary !px-2 !py-1 text-xs" onclick="serviceAction(${jsArg(s.unit)},'restart')">restart</button>
          </td>
        </tr>`
      )
      .join('');
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="5">Errore: ' + esc(err.message) + '</td></tr>';
  }
}

async function serviceAction(name, action) {
  await fetch('/api/services/' + encodeURIComponent(name) + '/' + action, { method: 'POST', headers: authHeaders() });
  loadServices();
}

let currentDir = '';
async function loadFiles(dir) {
  currentDir = dir;
  const res = await fetch('/api/files/list?path=' + encodeURIComponent(dir), { headers: authHeaders() });
  const d = await res.json();
  document.getElementById('files-path').textContent = '/' + d.path;
  const tbody = document.querySelector('#files-list tbody');
  const rows = [];
  if (dir) rows.push(`<tr><td><button class="text-gray-200 hover:text-white" onclick="loadFiles(${jsArg(dir.split('/').slice(0, -1).join('/'))})">..</button></td><td></td><td></td></tr>`);
  d.items
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
    .forEach((it) => {
      const p = (dir ? dir + '/' : '') + it.name;
      if (it.isDir) {
        rows.push(`<tr><td><button class="font-semibold text-accent hover:underline" onclick="loadFiles(${jsArg(p)})">${esc(it.name)}</button></td><td></td>
          <td><button class="btn-danger !px-2 !py-1 text-xs" onclick="deleteEntry(${jsArg(p)})">elimina</button></td></tr>`);
      } else {
        rows.push(`<tr><td><button class="hover:text-accent hover:underline" onclick="openFile(${jsArg(p)})">${esc(it.name)}</button></td><td>${fmtBytes(it.size)}</td>
          <td><button class="btn-danger !px-2 !py-1 text-xs" onclick="deleteEntry(${jsArg(p)})">elimina</button></td></tr>`);
      }
    });
  tbody.innerHTML = rows.join('');
}

let currentFile = null;
async function openFile(p) {
  const res = await fetch('/api/files/read?path=' + encodeURIComponent(p), { headers: authHeaders() });
  const d = await res.json();
  if (!res.ok) return notyf.error(d.error);
  currentFile = p;
  document.getElementById('editor-path').textContent = p;
  document.getElementById('file-editor').value = d.content;
}

async function saveFile() {
  if (!currentFile) return notyf.error('Nessun file aperto');
  const content = document.getElementById('file-editor').value;
  const res = await fetch('/api/files/write', {
    method: 'PUT',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: currentFile, content }),
  });
  const d = await res.json();
  if (!res.ok) notyf.error(d.error); else notyf.success('Salvato');
}

async function deleteEntry(p) {
  if (!confirm('Eliminare ' + p + '?')) return;
  const res = await fetch('/api/files/delete?path=' + encodeURIComponent(p), { method: 'DELETE', headers: authHeaders() });
  const d = await res.json();
  if (!res.ok) notyf.error(d.error);
  loadFiles(currentDir);
}

// --- Docker ---
async function dockerApi(path, opts = {}) {
  const res = await fetch('/api/docker/' + path, {
    ...opts,
    headers: { ...authHeaders(), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error || 'errore');
  return d;
}

// Segue un job in background (build, pull, up...) scrivendone l'output man mano.
async function trackDockerJob(jobId, outEl, onDone) {
  outEl.parentElement.classList.remove('hidden');
  for (;;) {
    let j;
    try {
      j = await dockerApi('jobs/' + jobId);
    } catch (err) {
      outEl.textContent += '\n' + err.message;
      break;
    }
    const atBottom = outEl.scrollTop + outEl.clientHeight >= outEl.scrollHeight - 20;
    outEl.textContent = j.output || 'In corso...';
    if (atBottom) outEl.scrollTop = outEl.scrollHeight;
    if (!j.running) {
      if (j.code === 0) notyf.success('Completato: ' + j.label);
      else notyf.error('Fallito (' + j.code + '): ' + j.label);
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (onDone) onDone();
}

function dockerShowOutput(title, text) {
  document.getElementById('docker-out-title').textContent = title;
  document.getElementById('docker-out').textContent = text;
  document.getElementById('docker-out-card').classList.remove('hidden');
}

async function dockerStartJob(path, title, body = {}) {
  try {
    const { job } = await dockerApi(path, { method: 'POST', body: JSON.stringify(body) });
    dockerShowOutput(title, 'In corso...');
    trackDockerJob(job, document.getElementById('docker-out'), loadDocker);
  } catch (err) {
    notyf.error(err.message);
  }
}

const DOCKER_STATE_CLASS = {
  running: 'bg-green-100 text-green-700 dark:bg-green-500/20 dark:text-green-400',
  exited: 'bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300',
};

async function loadDocker() {
  const msg = document.getElementById('docker-msg');
  const main = document.getElementById('docker-main');
  let st;
  try {
    st = await dockerApi('status');
  } catch (err) {
    msg.textContent = 'Errore: ' + err.message;
    msg.classList.remove('hidden');
    main.classList.add('hidden');
    return;
  }
  if (!st.installed || !st.running) {
    msg.textContent = !st.installed ? 'Docker non è installato su questo Pi.' : 'Docker è installato ma non risponde' + (st.error ? ': ' + st.error : '') + '.';
    msg.classList.remove('hidden');
    main.classList.add('hidden');
    return;
  }
  msg.classList.add('hidden');
  main.classList.remove('hidden');

  const df = Object.fromEntries((st.df || []).map((r) => [r.Type, r]));
  const reclaim = (df.Images && df.Images.Reclaimable) || '—';
  document.getElementById('docker-cards').innerHTML = [
    statCard('os', 'Docker', 'v' + esc(st.version) + (st.compose ? ' · Compose ' + esc(st.compose) : '')),
    statCard('load', 'Container attivi', `${esc(st.containersRunning)} / ${esc(st.containers)}`),
    statCard('disk', 'Immagini', `${esc(st.images)} · ${esc((df.Images && df.Images.Size) || '—')}`),
    statCard('ram', 'Recuperabile', esc(reclaim)),
  ].join('');

  loadDockerProjects();
  loadDockerContainers();
  loadDockerImages();
}

async function loadDockerProjects() {
  const tbody = document.querySelector('#docker-projects-table tbody');
  try {
    const [{ projects }, k3s] = await Promise.all([dockerApi('projects'), clMatchProjects()]);
    tbody.innerHTML = projects
      .map((p) => {
        const n = jsArg(p.name);
        const btn = (a, label, cls = 'btn-secondary') => `<button class="${cls} !px-2 !py-1 text-xs" onclick="dockerProjectAction(${n}, '${a}')">${label}</button>`;
        const dir = p.files[0] ? p.files[0].replace(/[^/]+$/, '') : '';
        return `<tr>
          <td>${esc(p.name)}</td>
          <td>${esc(p.status)}</td>
          <td class="font-mono text-xs">${esc(dir)}</td>
          <td>${clProjectCell(p, k3s)}</td>
          <td class="flex flex-wrap gap-1">
            ${btn('up', 'Avvia', 'btn')} ${btn('stop', 'Ferma')} ${btn('restart', 'Riavvia')} ${btn('upbuild', 'Build e avvia')} ${btn('pull', 'Aggiorna immagini')}
            <button class="btn-secondary !px-2 !py-1 text-xs" onclick="dockerProjectLogs(${n})">Log</button>
            ${clProjectButton(p, k3s)}
            ${btn('down', 'Spegni e rimuovi', 'btn-danger')}
          </td>
        </tr>`;
      })
      .join('') || '<tr><td colspan="5" class="text-gray-500 dark:text-gray-400">Nessun progetto Compose</td></tr>';
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="4">Errore: ' + esc(err.message) + '</td></tr>';
  }
}

function dockerProjectAction(name, action) {
  if (action === 'down' && !confirm(`Spegnere e rimuovere i container del progetto "${name}"? I volumi (dati) restano.`)) return;
  dockerStartJob('projects/' + encodeURIComponent(name) + '/' + action, name + ': ' + action);
}

async function dockerProjectLogs(name) {
  try {
    const d = await dockerApi('projects/' + encodeURIComponent(name) + '/logs');
    dockerShowOutput('Log: ' + name, d.logs || '(nessun log)');
  } catch (err) {
    notyf.error(err.message);
  }
}

async function loadDockerContainers() {
  const tbody = document.querySelector('#docker-containers-table tbody');
  try {
    const { containers } = await dockerApi('containers');
    tbody.innerHTML = containers
      .map((c) => {
        const id = jsArg(c.id);
        const running = c.state === 'running';
        const act = (a, label, cls = 'btn-secondary') => `<button class="${cls} !px-2 !py-1 text-xs" onclick="dockerContainerAction(${id}, '${a}', ${jsArg(c.name)})">${label}</button>`;
        return `<tr>
          <td>${esc(c.name)}${c.project ? `<div class="text-xs text-gray-500 dark:text-gray-400">${esc(c.project)}</div>` : ''}</td>
          <td class="text-xs">${esc(c.image)}</td>
          <td><span class="badge ${DOCKER_STATE_CLASS[c.state] || 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400'}">${esc(c.state)}</span><div class="text-xs text-gray-500 dark:text-gray-400">${esc(c.status)}</div></td>
          <td class="text-xs">${esc(c.ports || '—')}</td>
          <td class="text-xs" id="dstat-${esc(c.id)}">${running ? '…' : '—'}</td>
          <td class="flex flex-wrap gap-1">
            ${running ? act('stop', 'Ferma') + ' ' + act('restart', 'Riavvia') : act('start', 'Avvia', 'btn')}
            <button class="btn-secondary !px-2 !py-1 text-xs" onclick="dockerContainerLogs(${id}, ${jsArg(c.name)})">Log</button>
            ${running ? '' : act('remove', 'Rimuovi', 'btn-danger')}
          </td>
        </tr>`;
      })
      .join('') || '<tr><td colspan="6" class="text-gray-500 dark:text-gray-400">Nessun container</td></tr>';
    if (containers.some((c) => c.state === 'running')) loadDockerStats();
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="6">Errore: ' + esc(err.message) + '</td></tr>';
  }
}

async function loadDockerStats() {
  try {
    const { stats } = await dockerApi('stats');
    stats.forEach((s) => {
      const el = document.getElementById('dstat-' + s.id);
      if (el) el.textContent = `${s.cpu} · ${s.mem.split(' / ')[0]}`;
    });
  } catch {}
}

async function dockerContainerAction(id, action, name) {
  if (action === 'remove' && !confirm(`Rimuovere il container "${name}"? I volumi (dati) restano.`)) return;
  try {
    await dockerApi('containers/' + encodeURIComponent(id) + '/' + action, { method: 'POST', body: '{}' });
    notyf.success('Fatto');
  } catch (err) {
    notyf.error(err.message);
  }
  loadDocker();
}

async function dockerContainerLogs(id, name) {
  try {
    const d = await dockerApi('containers/' + encodeURIComponent(id) + '/logs');
    dockerShowOutput('Log: ' + name, d.logs || '(nessun log)');
  } catch (err) {
    notyf.error(err.message);
  }
}

async function loadDockerImages() {
  const tbody = document.querySelector('#docker-images-table tbody');
  try {
    const { images } = await dockerApi('images');
    tbody.innerHTML = images
      .map((i) => `<tr>
        <td>${esc(i.repository)}:${esc(i.tag)}<div class="font-mono text-xs text-gray-500 dark:text-gray-400">${esc(i.id)}</div></td>
        <td>${esc(i.size)}</td>
        <td class="text-xs">${esc(i.created)}</td>
        <td><button class="btn-danger !px-2 !py-1 text-xs" onclick="dockerRemoveImage(${jsArg(i.id)}, ${jsArg(i.repository + ':' + i.tag)})">Rimuovi</button></td>
      </tr>`)
      .join('') || '<tr><td colspan="4" class="text-gray-500 dark:text-gray-400">Nessuna immagine</td></tr>';
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="4">Errore: ' + esc(err.message) + '</td></tr>';
  }
}

async function dockerRemoveImage(id, name) {
  if (!confirm(`Rimuovere l'immagine "${name}"?`)) return;
  try {
    await dockerApi('images/' + encodeURIComponent(id), { method: 'DELETE' });
    notyf.success('Immagine rimossa');
  } catch (err) {
    notyf.error(err.message);
  }
  loadDocker();
}

function dockerPull() {
  const input = document.getElementById('docker-pull-name');
  const name = input.value.trim();
  if (!name) return;
  input.value = '';
  dockerStartJob('images/pull', 'pull ' + name, { name });
}

async function dockerPrune(what) {
  const labels = {
    containers: 'tutti i container fermi',
    images: 'le immagini orfane',
    'images-all': 'TUTTE le immagini non usate da un container (andranno riscaricate o ricostruite)',
    builder: 'la cache di build',
  };
  if (!confirm('Rimuovere ' + labels[what] + '?')) return;
  try {
    const d = await dockerApi('prune', { method: 'POST', body: JSON.stringify({ what }) });
    notyf.success(d.output || 'Fatto');
  } catch (err) {
    notyf.error(err.message);
  }
  loadDocker();
}

// --- Docker nella pagina di dettaglio di una app clonata ---
async function loadAppDocker(id) {
  const box = document.getElementById('app-detail-docker');
  const badge = document.getElementById('app-detail-docker-status');
  document.getElementById('app-detail-docker-out').textContent = '';
  badge.innerHTML = '';
  try {
    const d = await dockerApi('apps/' + encodeURIComponent(id));
    if (currentAppDetailId !== id) return;
    const dz = document.getElementById('app-detail-dockerize');
    if (dz) dz.innerHTML = '';
    if (!d.composeFile) {
      box.innerHTML = `<div class="mb-2">${d.dockerfile
        ? 'Trovato un Dockerfile ma non un docker-compose.yml.'
        : 'Nessun Dockerfile né docker-compose.yml in questa repo.'}</div>
        <button class="btn" onclick="dockerizeOpen(${jsArg(id)})">Converti in Docker</button>`;
      return;
    }
    const st = d.project ? d.project.status : 'non avviato';
    badge.innerHTML = `<span class="badge ${/running/.test(st) ? DOCKER_STATE_CLASS.running : DOCKER_STATE_CLASS.exited}">${esc(st)}</span>`;
    const b = (a, label, cls = 'btn-secondary') => `<button class="${cls}" onclick="appDockerAction(${jsArg(id)}, '${a}')">${label}</button>`;
    box.innerHTML = `<div class="mb-2">File: <span class="font-mono">${esc(d.composeFile)}</span></div>
      <div class="flex flex-wrap gap-2">
        ${b('upbuild', 'Build e avvia', 'btn')} ${b('up', 'Avvia')} ${b('stop', 'Ferma')} ${b('restart', 'Riavvia')} ${b('pull', 'Aggiorna immagini')}
        ${d.project ? `<button class="btn-secondary" onclick="appDockerLogs(${jsArg(d.project.name)})">Log</button>` : ''}
        ${b('down', 'Spegni e rimuovi', 'btn-danger')}
        <button class="btn-secondary" onclick="dockerizeOpen(${jsArg(id)})">Rigenera file Docker</button>
      </div>`;
  } catch (err) {
    box.textContent = 'Errore: ' + err.message;
  }
}

async function appDockerAction(id, action) {
  if (action === 'down' && !confirm('Spegnere e rimuovere i container di questa app? I volumi (dati) restano.')) return;
  const out = document.getElementById('app-detail-docker-out');
  out.textContent = 'In corso...';
  try {
    const { job } = await dockerApi('apps/' + encodeURIComponent(id) + '/' + action, { method: 'POST', body: '{}' });
    await trackDockerJob(job, out);
  } catch (err) {
    out.textContent = '';
    notyf.error(err.message);
  }
  if (currentAppDetailId === id) loadAppDocker(id);
}

// --- Conversione repo -> Docker ---
let dockerizeState = null;

async function dockerizeOpen(id, mode) {
  const box = document.getElementById('app-detail-dockerize');
  box.innerHTML = '<div class="text-sm">Analisi della repo...</div>';
  try {
    const a = await dockerApi('apps/' + encodeURIComponent(id) + '/dockerize' + (mode ? '?mode=' + mode : ''));
    if (currentAppDetailId !== id) return;
    dockerizeState = { id, mode: a.mode, existing: a.existing };
    const warn = a.warnings.map((w) => `<li>${esc(w)}</li>`).join('');
    const ta = (name, text) => `<div><div class="mb-1 font-mono text-xs">${esc(name)}</div>
      <textarea data-dz-file="${esc(name)}" spellcheck="false" rows="${Math.min(18, text.split('\n').length + 1)}" class="w-full rounded-lg border border-gray-300 bg-white p-2 font-mono text-xs dark:border-gray-700 dark:bg-gray-900">${esc(text)}</textarea></div>`;
    box.innerHTML = `<div class="rounded-lg border border-gray-300 p-3 text-sm dark:border-gray-700">
        <div>Rilevato: <b>${esc(a.label)}</b>${a.port ? ` · porta <b>${a.port}</b>` : ''}${a.nodeVersion ? ` · Node ${a.nodeVersion}` : ''}</div>
        <label class="mt-2 flex flex-wrap items-center gap-2">Rete:
          <select class="input" onchange="dockerizeOpen(${jsArg(id)}, this.value)">
            <option value="host" ${a.mode === 'host' ? 'selected' : ''}>host (usa porte e database del Pi)</option>
            <option value="bridge" ${a.mode === 'bridge' ? 'selected' : ''}>isolata (porta solo su 127.0.0.1)</option>
          </select>
        </label>
        ${warn ? `<ul class="mt-2 list-disc space-y-1 pl-5 text-amber-600 dark:text-amber-400">${warn}</ul>` : ''}
      </div>
      ${Object.entries(a.files).map(([n, t]) => ta(n, t)).join('')}
      ${a.existing.length ? `<div class="text-sm text-amber-600 dark:text-amber-400">Esistono già e verranno sovrascritti: ${esc(a.existing.join(', '))}</div>` : ''}
      <div class="flex flex-wrap gap-2">
        <button class="btn" onclick="dockerizeWrite(false)">Crea file</button>
        <button class="btn-secondary" onclick="dockerizeWrite(true)">Crea file, build e avvia</button>
        <button class="btn-secondary" onclick="dockerizeCommit()">Salva nella repo (commit + push)</button>
        <button class="btn-secondary" onclick="document.getElementById('app-detail-dockerize').innerHTML=''">Chiudi</button>
      </div>`;
  } catch (err) {
    box.innerHTML = '';
    notyf.error(err.message);
  }
}

async function dockerizeWrite(andRun) {
  const s = dockerizeState;
  if (!s) return;
  const files = {};
  document.querySelectorAll('#app-detail-dockerize [data-dz-file]').forEach((t) => { files[t.dataset.dzFile] = t.value; });
  try {
    const r = await dockerApi('apps/' + encodeURIComponent(s.id) + '/dockerize', {
      method: 'POST',
      body: JSON.stringify({ mode: s.mode, files, overwrite: true }),
    });
    notyf.success('File creati: ' + r.written.join(', '));
    if (andRun) {
      document.getElementById('app-detail-dockerize').innerHTML = '';
      await loadAppDocker(s.id);
      return appDockerAction(s.id, 'upbuild');
    }
    loadAppDocker(s.id);
  } catch (err) {
    notyf.error(err.message);
  }
}

async function dockerizeCommit() {
  const s = dockerizeState;
  if (!s || !confirm('Fare commit e push di Dockerfile, docker-compose.yml e .dockerignore sulla repo? (il .env non viene mai incluso)')) return;
  try {
    const r = await dockerApi('apps/' + encodeURIComponent(s.id) + '/dockerize/commit', { method: 'POST', body: '{}' });
    notyf.success(r.message);
  } catch (err) {
    notyf.error(err.message);
  }
}

async function appDockerLogs(project) {
  const out = document.getElementById('app-detail-docker-out');
  try {
    const d = await dockerApi('projects/' + encodeURIComponent(project) + '/logs');
    out.textContent = d.logs || '(nessun log)';
  } catch (err) {
    notyf.error(err.message);
  }
}

// --- Avviso RAID: banner in alto se un array è degradato o in ricostruzione ---
async function checkRaid() {
  const el = document.getElementById('raid-banner');
  try {
    const res = await fetch('/api/disks', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error('non disponibile');
    const bad = (d.raids || []).filter((r) => r.degraded || r.members.some((m) => m.failed));
    const syncing = bad.filter((r) => r.sync);
    const broken = bad.filter((r) => !r.sync);
    const cls = 'items-center gap-3 border-b px-4 py-2 text-sm ';
    if (broken.length) {
      el.className = 'flex ' + cls + 'border-red-500/40 bg-red-500/10 text-red-400';
      el.innerHTML = '<b>RAID degradato:</b> ' + broken.map((r) => esc(r.label || r.name) + ' (' + r.working + '/' + r.total + ' membri)').join(', ')
        + ' — un disco non risponde. <button class="underline" onclick="document.querySelector(\'[data-view=disks-view]\').click()">Apri Dischi</button>';
    } else if (syncing.length) {
      el.className = 'flex ' + cls + 'border-amber-500/40 bg-amber-500/10 text-amber-400';
      el.innerHTML = '<b>Ricostruzione RAID in corso:</b> ' + syncing.map((r) => esc(r.label || r.name) + ' ' + r.sync.percent.toFixed(1) + '%').join(', ')
        + ' — non riavviare né scollegare dischi.';
    } else {
      el.className = 'hidden ' + cls;
      el.innerHTML = '';
    }
  } catch { /* offline o non autenticato: nessun avviso */ }
}

// --- Dischi ---
let diskFormatTools = {};
const DISK_FS_LABELS = {
  ext4: 'ext4 (Linux, consigliato per uso solo col Pi)',
  exfat: 'exFAT (Windows, Mac e Linux)',
  ntfs: 'NTFS (Windows)',
};

async function loadDisks() {
  const list = document.getElementById('disks-list');
  if (!list.children.length) list.innerHTML = '<div class="card text-sm">' + orbHtml() + '</div>';
  try {
    const res = await fetch('/api/disks', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    document.getElementById('disks-setup').classList.toggle('hidden', d.helperInstalled);
    diskFormatTools = d.formatTools || {};
    const raids = d.raids || [];
    list.innerHTML = (raids.length ? '<h2 class="font-display text-2xl font-bold">Volumi RAID</h2><div class="grid gap-4 lg:grid-cols-2">' + raids.map(raidCard).join('') + '</div>' : '')
      + '<h2 class="mt-2 font-display text-2xl font-bold">Dischi fisici</h2>'
      + (d.disks.map(diskCard).join('') || '<div class="card text-sm">Nessun disco trovato</div>');
    d.disks.filter((x) => /^(sd|nvme)/.test(x.name)).forEach((x) => loadSmart(x));
  } catch (err) {
    list.innerHTML = '<div class="card text-sm">Errore: ' + esc(err.message) + '</div>';
  }
}

async function loadSmart(disk, fresh) {
  const box = document.getElementById('smart-' + disk.name);
  const badge = document.getElementById('smartbadge-' + disk.name);
  if (!box) return;
  box.classList.remove('hidden');
  if (!box.innerHTML) box.innerHTML = '<span class="text-xs text-gray-400">SMART: lettura in corso…</span>';
  try {
    const res = await fetch('/api/disks/smart?device=' + encodeURIComponent(disk.path) + (fresh ? '&fresh=1' : ''), { headers: authHeaders() });
    const s = await res.json();
    if (!res.ok) throw new Error(s.error || 'errore');
    const V = {
      ok: ['Salute OK', 'bg-green-100 text-green-700 dark:bg-green-500/20 dark:text-green-400'],
      warn: ["Da tenere d'occhio", 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400'],
      bad: ['Disco a rischio', 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-400'],
    }[s.verdict];
    if (badge) badge.innerHTML = '<span class="badge ' + V[1] + '">SMART ' + (s.verdict === 'ok' ? 'ok' : s.verdict === 'warn' ? 'attenzione' : 'rischio') + '</span>';
    const item = (label, value, flag) => (value == null ? '' : '<div><div class="text-xs text-gray-500 dark:text-gray-400">' + label + '</div><div class="font-semibold ' + (flag ? 'text-amber-500' : '') + '">' + value + '</div></div>');
    const bad = s.uncorrectable ?? s.mediaErrors;
    box.innerHTML = '<div class="flex flex-wrap items-center gap-x-6 gap-y-2">'
      + '<span class="badge ' + V[1] + '">' + V[0] + '</span>'
      + item('Autovalutazione', s.passed == null ? null : s.passed ? 'PASSED' : 'FAILED', s.passed === false)
      + item('Vita residua', s.lifeLeft == null ? null : s.lifeLeft + '%', s.lifeLeft != null && s.lifeLeft < 30)
      + item('Temperatura', s.temp == null ? null : s.temp + ' °C', s.temp >= 60)
      + item('Ore accesi', s.hours == null ? null : s.hours.toLocaleString('it-IT') + ' h')
      + item('Settori riallocati', s.reallocated, s.reallocated > 0)
      + item('In attesa', s.pending, s.pending > 0)
      + item('Non correggibili', bad, bad > 0)
      + item('Errori CRC', s.crc, s.crc > 0)
      + '<button class="btn-secondary !px-2 !py-1 text-xs" onclick="loadSmart({ name: ' + jsArg(disk.name) + ', path: ' + jsArg(disk.path) + ' }, true)">Rileggi</button>'
      + '</div>';
  } catch (err) {
    if (badge) badge.innerHTML = '';
    box.innerHTML = '<span class="text-xs text-gray-500 dark:text-gray-400">SMART non disponibile: ' + esc(err.message) + '</span>';
  }
}

const ICON_STACK = '<svg class="h-7 w-7 shrink-0 text-gray-500 dark:text-gray-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 16 9 5 9-5"/></svg>';
const ICON_DRIVE = '<svg class="h-6 w-6 shrink-0 text-gray-500 dark:text-gray-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M4 14h16v5H4zM4 14l2.5-8h11L20 14"/><circle cx="17" cy="16.5" r=".8" fill="currentColor"/></svg>';
const ICON_SD = '<svg class="h-6 w-6 shrink-0 text-gray-500 dark:text-gray-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M8 3h8l3 3v15H5V6l3-3Z"/><path d="M9 7v3M12 7v3M15 7v3"/></svg>';
const ICON_CLOCK = '<svg class="h-4 w-4 shrink-0 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
const ICON_SPEED = '<svg class="h-4 w-4 shrink-0 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 18a8 8 0 1 1 16 0"/><path d="m12 18 4-6"/></svg>';
const ICON_MEMBERS = '<svg class="h-4 w-4 shrink-0 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/></svg>';
const ICON_MOUNT = '<svg class="h-4 w-4 shrink-0 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 14h16v5H4zM4 14l2.5-8h11L20 14"/></svg>';
const ICON_FS = '<svg class="h-4 w-4 shrink-0 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/></svg>';

function fmtEta(min) {
  if (min == null) return null;
  return min >= 60 ? Math.floor(min / 60) + ' h ' + Math.round(min % 60) + ' min' : Math.round(min) + ' min';
}

function raidCard(a) {
  const bad = a.degraded || a.members.some((m) => m.failed);
  const pill = a.sync
    ? ['border-amber-500/60 bg-amber-500/10 text-amber-500', ICON_SYNC(), a.sync.action === 'check' ? 'Verifica in corso' : 'Ricostruzione in corso']
    : bad
      ? ['border-red-500/60 bg-red-500/10 text-red-500', '', 'Degradato']
      : ['border-green-500/60 bg-green-500/10 text-green-500', '<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>', 'Sano'];
  const stat = (icon, text) => `<div class="flex items-center gap-2 text-sm">${icon}<span>${text}</span></div>`;
  const eta = a.sync ? fmtEta(a.sync.finishMin) : null;
  const left = a.sync
    ? `<div class="flex items-center gap-5">
        <div class="font-display text-5xl font-bold leading-none">${a.sync.percent.toFixed(1).replace('.', ',')}%</div>
        <div class="space-y-1.5 border-l border-gray-200 pl-5 dark:border-white/10">
          ${eta ? stat(ICON_CLOCK, eta + ' rimanenti') : ''}
          ${a.sync.speedKB ? stat(ICON_SPEED, (a.sync.speedKB / 1024).toFixed(0) + ' MB/s') : ''}
          ${a.total != null ? stat(ICON_MEMBERS, `${a.working}/${a.total} membri attivi`) : ''}
        </div></div>
      <div class="mt-3 h-1.5 w-full overflow-hidden rounded bg-gray-200 dark:bg-white/10"><div class="h-full bg-accent" style="width:${Math.max(a.sync.percent, 1).toFixed(0)}%"></div></div>
      <div class="mt-2 text-xs text-gray-500 dark:text-gray-400">Non riavviare né scollegare dischi finché non è completata.</div>`
    : `<div class="space-y-1.5">${a.total != null ? stat(ICON_MEMBERS, `${a.working}/${a.total} membri attivi`) : ''}
        ${a.used != null ? stat(ICON_MOUNT, `${fmtBytes(a.used)} usati · ${fmtBytes(a.avail)} liberi`) : ''}</div>
       ${a.used != null && a.size ? `<div class="mt-3 h-1.5 w-full overflow-hidden rounded bg-gray-200 dark:bg-white/10"><div class="h-full bg-accent" style="width:${Math.min(100, (a.used / a.size) * 100).toFixed(0)}%"></div></div>` : ''}`;
  const members = a.members.map((m) => `<span class="badge ${m.failed ? 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-400' : ''}">${esc(m.name)}${m.failed ? ' (guasto)' : ''}</span>`).join(' ');
  return `<div class="card flex flex-col">
    <div class="flex items-start justify-between gap-3">
      <div class="flex items-center gap-3">${ICON_STACK}
        <div><div class="font-display text-xl font-bold">${esc(a.label || a.name)}</div>
          <div class="font-mono text-xs text-gray-500 dark:text-gray-400">${esc(a.path)} · ${esc((a.level || '').replace('raid', 'RAID '))}</div></div></div>
      <span class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1 text-sm font-semibold ${pill[0]}">${pill[1]}${pill[2]}</span>
    </div>
    <div class="mt-4 flex-1">${left}</div>
    <div class="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-gray-200 pt-3 text-xs text-gray-500 dark:border-white/10 dark:text-gray-400">
      <span class="flex items-center gap-1.5">${ICON_MOUNT}Montato su: <span class="font-mono text-gray-700 dark:text-gray-200">${esc(a.mountpoint || '—')}</span></span>
      <span class="flex items-center gap-1.5">${ICON_FS}Filesystem: <span class="font-mono text-gray-700 dark:text-gray-200">${esc(a.fstype || '—')}</span></span>
      <span class="flex items-center gap-1.5">Membri: ${members}</span>
    </div>
  </div>`;
}

function ICON_SYNC() {
  return '<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14-4M4 4v4h4M4 13a8 8 0 0 0 14 4M20 20v-4h-4"/></svg>';
}

const diskOpen = {};
function diskCard(disk) {
  const tags = [
    disk.system ? '<span class="badge bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400">sistema</span>' : '',
    disk.transport ? `<span class="badge bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300">${esc(disk.transport)}</span>` : '',
  ].join(' ');
  const rows = disk.partitions
    .map((p) => {
      const pct = p.used != null && p.size ? Math.min(100, (p.used / p.size) * 100) : null;
      const usage = pct == null
        ? '<span class="text-xs text-gray-400">—</span>'
        : `<div class="h-1.5 w-32 overflow-hidden rounded bg-gray-200 dark:bg-white/10"><div class="h-full bg-accent" style="width:${pct.toFixed(0)}%"></div></div>
           <div class="mt-1 text-xs text-gray-500 dark:text-gray-400">${fmtBytes(p.used)} usati · ${fmtBytes(p.avail)} liberi</div>`;
      const dev = jsArg(p.path);
      const actions = disk.system || p.raid
        ? `<span class="text-xs text-gray-400">${p.raid ? 'membro RAID ' + esc(p.raid) : 'protetto'}</span>`
        : [
            p.mountpoint
              ? `<button class="btn-secondary !px-2 !py-1 text-xs" onclick="diskAction('unmount', ${dev})">Smonta</button>`
              : p.mountable ? `<button class="btn !px-2 !py-1 text-xs" onclick="diskAction('mount', ${dev})">Monta</button>` : '',
            p.mountable
              ? `<label class="ml-2 inline-flex items-center gap-1 text-xs"><input type="checkbox" ${p.automount ? 'checked' : ''} onchange="diskAutomount(${dev}, this.checked)" /> all'avvio</label>`
              : '<span class="text-xs text-gray-400">filesystem non supportato</span>',
          ].join(' ');
      return `<tr>
        <td>${esc(p.name)}<div class="text-xs text-gray-500 dark:text-gray-400">${esc(p.label || '')}</div></td>
        <td>${esc(p.fstype || '—')}</td>
        <td>${fmtBytes(p.size)}</td>
        <td>${p.mountpoint ? `<span class="font-mono text-xs">${esc(p.mountpoint)}</span>${p.readOnly ? ' <span class="badge">sola lettura</span>' : ''}` : p.raid ? `<span class="text-xs text-gray-400">in uso da ${esc(p.raid)}</span>` : '<span class="text-xs text-gray-400">non montato</span>'}</td>
        <td>${usage}</td>
        <td>${actions}</td>
      </tr>`;
    })
    .join('') || '<tr><td colspan="6" class="text-gray-500 dark:text-gray-400">Nessuna partizione</td></tr>';
  const eject = disk.canEject
    ? `<button class="btn-danger !px-2 !py-1 text-xs" onclick="diskAction('eject', ${jsArg(disk.path)})">Rimuovi in sicurezza</button>`
    : '';
  const format = disk.system
    ? ''
    : `<button class="btn-secondary !px-2 !py-1 text-xs" onclick="toggleDiskFormat(${jsArg(disk.name)})">Formatta</button>`;
  const fsOptions = Object.keys(DISK_FS_LABELS)
    .map((k) => `<option value="${k}" ${diskFormatTools[k] ? '' : 'disabled'}>${esc(DISK_FS_LABELS[k])}${diskFormatTools[k] ? '' : ' — strumento non installato'}</option>`)
    .join('');
  const formatPanel = disk.system
    ? ''
    : `<div id="fmt-${esc(disk.name)}" class="hidden border-t border-red-500/40 bg-red-500/5 p-4 text-sm">
        <p class="mb-3 font-semibold text-red-500">Attenzione: questo cancella tutti i dati di ${esc(disk.model || disk.name)} (${fmtBytes(disk.size)}). Non è reversibile.</p>
        <div class="flex flex-wrap items-end gap-3">
          <label class="text-xs">Filesystem<br><select id="fmt-fs-${esc(disk.name)}" class="input">${fsOptions}</select></label>
          <label class="text-xs">Etichetta (opzionale)<br><input id="fmt-label-${esc(disk.name)}" class="input w-40" maxlength="15" placeholder="es. Dati" /></label>
          <label class="text-xs">Per confermare scrivi <b>${esc(disk.name)}</b><br>
            <input id="fmt-confirm-${esc(disk.name)}" class="input w-32" autocomplete="off" oninput="document.getElementById('fmt-go-${esc(disk.name)}').disabled = this.value !== ${jsArg(disk.name)}" /></label>
          <button id="fmt-go-${esc(disk.name)}" class="btn-danger" disabled onclick="runDiskFormat(${jsArg(disk.path)}, ${jsArg(disk.name)})">Formatta disco</button>
        </div>
      </div>`;
  const isRaid = disk.partitions.some((p) => p.raid);
  const open = diskOpen[disk.name] ?? !isRaid;
  const tag = (t) => `<span class="badge">${esc(t)}</span>`;
  const chevron = '<svg class="chev h-5 w-5 shrink-0 text-gray-400 transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>';
  const icon = disk.name.startsWith('mmc') ? ICON_SD : ICON_DRIVE;
  return `<details class="disk-card card !p-0 overflow-hidden" ${open ? 'open' : ''} ontoggle="diskOpen[${jsArg(disk.name)}] = this.open">
    <summary class="flex cursor-pointer list-none items-center gap-3 p-4 [&::-webkit-details-marker]:hidden">
      ${icon}
      <span class="min-w-0 flex-1 truncate font-display text-lg font-bold">${esc(disk.model || (disk.name.startsWith('mmc') ? 'microSD' : disk.name))}</span>
      <span class="hidden font-mono text-sm text-gray-500 dark:text-gray-400 sm:inline">${esc(disk.path)}</span>
      <span class="hidden text-sm text-gray-500 dark:text-gray-400 sm:inline">${fmtBytes(disk.size)}</span>
      <span class="flex items-center gap-1.5">${tags}<span id="smartbadge-${esc(disk.name)}"></span></span>
      ${chevron}
    </summary>
    <div class="border-t border-gray-200 dark:border-white/10">
      <div class="flex justify-end gap-2 p-3 pb-0 empty:hidden">${format} ${eject}</div>
      ${formatPanel}
      <div id="smart-${esc(disk.name)}" class="hidden border-b border-gray-200 px-4 py-3 text-sm dark:border-white/10"></div>
      <div class="overflow-x-auto">
        <table class="table-base">
          <thead><tr><th>Partizione</th><th>Filesystem</th><th>Dimensione</th><th>Montato su</th><th>Spazio</th><th>Azioni</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  </details>`;
}

async function diskPost(path, body) {
  const status = document.getElementById('disks-status');
  status.textContent = 'Operazione in corso...';
  try {
    const res = await fetch('/api/disks/' + path, {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    notyf.success(d.output || 'Fatto');
  } catch (err) {
    notyf.error(err.message);
  }
  status.textContent = '';
  loadDisks();
}

function diskAction(action, device) {
  if (action === 'eject' && !confirm('Scollegare il disco? Dopo potrai staccarlo in sicurezza.')) return;
  diskPost(action, { device });
}

function toggleDiskFormat(name) {
  document.getElementById('fmt-' + name).classList.toggle('hidden');
}

async function runDiskFormat(device, name) {
  const fstype = document.getElementById('fmt-fs-' + name).value;
  const label = document.getElementById('fmt-label-' + name).value.trim();
  const confirm = document.getElementById('fmt-confirm-' + name).value;
  const go = document.getElementById('fmt-go-' + name);
  go.disabled = true;
  go.textContent = 'Formattazione in corso...';
  await diskPost('format', { device, fstype, label, confirm });
}

function diskAutomount(device, enabled) {
  diskPost('automount', { device, enabled });
}

// --- WiFi ---
async function loadWifi() {
  const statusEl = document.getElementById('wifi-status');
  statusEl.textContent = 'Caricamento...';
  try {
    const res = await fetch('/api/wifi/status', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    const on = !!d.connection;
    statusEl.innerHTML = `<div class="panel-head"><h2 class="font-display text-xl font-bold">Interfaccia ${esc(d.device)}</h2><span class="badge ${on ? 'badge-ok' : ''}">${on ? 'Connessa' : 'Disconnessa'}</span></div>` +
      `<div class="big-value">${on ? esc(d.connection) : 'Offline'}</div>` +
      `<p class="mt-1 text-sm text-gray-500 dark:text-gray-400">${d.ip ? 'Indirizzo IP · ' + esc(d.ip) : 'Nessuna rete collegata'} · stato ${esc(d.state)}</p>` +
      (on ? '<button class="btn-secondary mt-3" onclick="fetch(\'/api/wifi/disconnect\',{method:\'POST\',headers:authHeaders()}).then(loadWifi)">Disconnetti</button>' : '');
  } catch (err) {
    statusEl.textContent = 'Errore: ' + err.message;
  }
  scanWifi();
}

async function scanWifi() {
  const tbody = document.querySelector('#wifi-table tbody');
  tbody.innerHTML = '<tr><td colspan="4">Scansione in corso...</td></tr>';
  try {
    const res = await fetch('/api/wifi/scan', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    tbody.innerHTML = d.networks
      .map(
        (n) => `<tr>
          <td>${esc(n.ssid)}${n.inUse ? ' <span class="badge badge-ok">in uso</span>' : ''}</td>
          <td>${esc(n.signal)}%</td>
          <td>${esc(n.security || 'aperta')}</td>
          <td><button class="btn-secondary !px-2 !py-1 text-xs" onclick="promptConnect(${jsArg(n.ssid)})">connetti</button></td>
        </tr>`
      )
      .join('') || '<tr><td colspan="4">Nessuna rete trovata</td></tr>';
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="4">Errore: ' + esc(err.message) + '</td></tr>';
  }
}

function promptConnect(ssid) {
  document.getElementById('wifi-connect-ssid').value = ssid;
  document.getElementById('wifi-connect-password').value = '';
  document.getElementById('wifi-connect-password').focus();
}

async function connectWifi() {
  const ssid = document.getElementById('wifi-connect-ssid').value.trim();
  const password = document.getElementById('wifi-connect-password').value;
  const out = document.getElementById('wifi-connect-out');
  if (!ssid) return;
  out.textContent = 'Connessione a ' + ssid + '...';
  const res = await fetch('/api/wifi/connect', {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ssid, password }),
  });
  const d = await res.json();
  out.textContent = d.ok ? 'Connesso a ' + ssid : 'Errore: ' + (d.stderr || d.error || 'connessione fallita');
  loadWifi();
}

// --- Updates ---
function resetUpdatesView() {
  document.getElementById('updates-out').textContent = '';
  document.getElementById('updates-table').querySelector('tbody').innerHTML = '';
  document.getElementById('updates-summary').textContent = 'Premi "Controlla" per cercare aggiornamenti';
}

async function checkUpdates() {
  const summary = document.getElementById('updates-summary');
  const tbody = document.querySelector('#updates-table tbody');
  summary.textContent = 'Controllo in corso (apt-get update)...';
  tbody.innerHTML = '';
  try {
    const res = await fetch('/api/updates/check', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    summary.textContent = d.count > 0
      ? `${d.count} pacchetti aggiornabili`
      : 'Sistema aggiornato';
    document.getElementById('upgrade-btn').classList.toggle('hidden', d.count === 0);
    tbody.innerHTML = d.packages
      .map((p) => `<tr><td>${esc(p.package)}</td><td>${esc(p.currentVersion)}</td><td>${esc(p.newVersion)}</td><td>${esc(p.repo)}</td></tr>`)
      .join('');
  } catch (err) {
    summary.textContent = 'Errore: ' + err.message;
  }
}

async function upgradeAll() {
  if (!confirm('Avviare apt-get upgrade -y? Potrebbe richiedere alcuni minuti.')) return;
  const out = document.getElementById('updates-out');
  out.textContent = 'Aggiornamento in corso, attendere...';
  const res = await fetch('/api/updates/upgrade', { method: 'POST', headers: authHeaders() });
  const d = await res.json();
  out.textContent = (d.stdout || '') + (d.stderr ? '\n[stderr]\n' + d.stderr : '');
  checkUpdates();
}

// --- Power ---
async function powerAction(action) {
  const label = action === 'reboot' ? 'riavviare' : 'spegnere';
  if (!confirm('Confermi di voler ' + label + ' il Raspberry Pi?')) return;
  await fetch('/api/power/' + action, { method: 'POST', headers: authHeaders() });
  notyf.success('Comando inviato. La dashboard potrebbe diventare irraggiungibile.');
}

// --- GitHub ---
let githubRepos = [];
let githubApps = [];

async function loadGithubStatus() {
  const res = await fetch('/api/github/status', { headers: authHeaders() });
  const d = await res.json();
  const connectBox = document.getElementById('github-connect');
  const connectedBox = document.getElementById('github-connected');
  if (d.connected) {
    connectBox.classList.add('hidden');
    connectedBox.classList.remove('hidden');
    document.getElementById('github-avatar').src = d.user.avatarUrl || '';
    document.getElementById('github-login').textContent = d.user.login;
    await loadApps();
    loadRepos();
  } else {
    connectBox.classList.remove('hidden');
    connectedBox.classList.add('hidden');
  }
}

async function connectGithub() {
  const input = document.getElementById('github-token-input');
  const out = document.getElementById('github-connect-out');
  const token = input.value.trim();
  if (!token) return;
  out.textContent = 'Verifica in corso...';
  const res = await fetch('/api/github/token', {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const d = await res.json();
  if (!res.ok) {
    out.textContent = 'Errore: ' + (d.error || 'token non valido');
    return;
  }
  input.value = '';
  out.textContent = '';
  loadGithubStatus();
}

async function disconnectGithub() {
  if (!confirm('Disconnettere GitHub? Il token verrà rimosso dal Pi (le app già clonate restano).')) return;
  await fetch('/api/github/token', { method: 'DELETE', headers: authHeaders() });
  loadGithubStatus();
}

// Mostra subito le repo dalla cache del server, poi chiede in background la lista
// fresca da GitHub e ridisegna la tabella solo se è cambiato qualcosa.
let reposRefreshing = false;

function setReposRefreshing(on) {
  reposRefreshing = on;
  const el = document.getElementById('repos-refresh-status');
  if (el) el.textContent = on ? 'Aggiornamento da GitHub in background...' : '';
}

async function loadRepos() {
  const tbody = document.querySelector('#repos-table tbody');
  if (!githubRepos.length) tbody.innerHTML = '<tr><td colspan="5">' + orbHtml() + '</td></tr>';
  try {
    const res = await fetch('/api/github/repos', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    githubRepos = d.repos;
    renderRepos();
    refreshInstalledUpdateBadges();
    // Se i dati arrivano dalla cache il server sta già (o deve) aggiornarli: li prendiamo senza bloccare la pagina.
    if (d.stale || d.refreshing) refreshReposInBackground();
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="5">Errore: ' + esc(err.message) + '</td></tr>';
  }
}

async function refreshReposInBackground() {
  if (reposRefreshing) return;
  setReposRefreshing(true);
  try {
    const res = await fetch('/api/github/repos?wait=1', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    if (JSON.stringify(d.repos) !== JSON.stringify(githubRepos)) {
      githubRepos = d.repos;
      renderRepos();
      refreshInstalledUpdateBadges();
    }
  } catch (err) {
    // La cache già mostrata resta valida: l'errore non deve rompere la pagina.
    console.warn('Aggiornamento repo GitHub fallito:', err.message);
  } finally {
    setReposRefreshing(false);
  }
}

// Controlla in locale (senza contattare GitHub) se le repo installate hanno
// aggiornamenti non ancora scaricati, riusando la cache già popolata da
// "Controlla aggiornamenti"/git fetch nella pagina di dettaglio.
async function refreshInstalledUpdateBadges() {
  const installedIds = githubApps.filter((a) => githubRepos.some((r) => r.fullName === a.fullName)).map((a) => a.id);
  await Promise.all(
    installedIds.map(async (id) => {
      try {
        const res = await fetch('/api/apps/' + id + '/git', { headers: authHeaders() });
        const d = await res.json();
        if (res.ok) gitInfoCache[id] = d;
      } catch {}
    })
  );
  renderRepos();
}

function renderRepos() {
  const filter = (document.getElementById('repos-filter').value || '').toLowerCase();
  const tbody = document.querySelector('#repos-table tbody');
  const rows = githubRepos
    .filter((r) => r.fullName.toLowerCase().includes(filter))
    .map((r) => ({ r, clonedApp: githubApps.find((a) => a.fullName === r.fullName) }))
    // Le repo installate sempre in cima, poi ordine originale (per data aggiornamento).
    .sort((a, b) => (b.clonedApp ? 1 : 0) - (a.clonedApp ? 1 : 0))
    .map(({ r, clonedApp }) => {
      const visBadge = r.private
        ? '<span class="badge badge-warn">Privata</span>'
        : '<span class="badge">Pubblica</span>';
      const updateInfo = clonedApp ? gitInfoCache[clonedApp.id] : null;
      const needsUpdate = updateInfo && updateInfo.hasUpstream && updateInfo.behind > 0;
      const updateBadge = needsUpdate
        ? `<span class="badge bg-accent/15 text-accent" title="${updateInfo.behind} aggiornament${updateInfo.behind > 1 ? 'i' : 'o'} disponibil${updateInfo.behind > 1 ? 'i' : 'e'}">⬆️ aggiornamento disponibile</span>`
        : '';
      const statusBadge = clonedApp
        ? `<span class="badge badge-ok">${clonedApp.status === 'running' ? 'Installata · attiva' : 'Installata'}</span> ${updateBadge}`
        : '<span class="badge">Disponibile</span>';
      const action = clonedApp
        ? `<button class="btn-secondary !px-2 !py-1 text-xs" onclick="openAppDetail(${jsArg(clonedApp.id)})">Gestisci</button>`
        : `<button class="btn-secondary !px-2 !py-1 text-xs" onclick="cloneRepo(${jsArg(r.fullName)},${jsArg(r.cloneUrl)})">Clona</button>`;
      return `<tr>
        <td>
          <a href="${esc(r.htmlUrl)}" target="_blank" rel="noopener" class="text-accent hover:underline">${esc(r.fullName)}</a>
          ${r.description ? `<div class="text-xs text-gray-500 dark:text-gray-400">${esc(r.description)}</div>` : ''}
        </td>
        <td>${new Date(r.updatedAt).toLocaleDateString()}</td>
        <td>${visBadge}</td>
        <td>${statusBadge}</td>
        <td>${action}</td>
      </tr>`;
    })
    .join('');
  tbody.innerHTML = rows || '<tr><td colspan="5">Nessuna repository trovata</td></tr>';
}

async function cloneRepo(fullName, cloneUrl) {
  const res = await fetch('/api/apps/clone', {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName, cloneUrl }),
  });
  const d = await res.json();
  if (!res.ok) return notyf.error('Errore clone: ' + (d.error || d.detail || 'sconosciuto'));
  await loadApps();
  renderRepos();
  notyf.success(d.envSeeded ? `Clonata. Trovato ${d.envSeeded}: copiato come .env, puoi modificarlo da "Gestisci".` : 'Repository clonata');
}

async function loadApps() {
  const res = await fetch('/api/apps', { headers: authHeaders() });
  const d = await res.json();
  githubApps = d.apps || [];
}

// --- Info git (branch, ultimo commit, aggiornamenti disponibili) ---
const gitInfoCache = {};

function gitInfoHtml(id) {
  const info = gitInfoCache[id];
  if (!info) return '<span class="text-xs text-gray-500 dark:text-gray-400">Verifica repo locale...</span>';
  if (info.error) return `<span class="text-xs text-red-500">${esc(info.error)}</span>`;
  const parts = [];
  if (info.branch) parts.push(`<span class="text-xs text-gray-500 dark:text-gray-400">branch <b class="text-gray-700 dark:text-gray-200">${esc(info.branch)}</b></span>`);
  if (info.commit) parts.push(`<span class="text-xs text-gray-500 dark:text-gray-400" title="${esc(info.commit.date)}">${esc(info.commit.short)} — ${esc(info.commit.message)}</span>`);
  if (info.hasUpstream && info.behind > 0) {
    parts.push(`<span class="badge bg-accent/15 text-accent">${info.behind} aggiornament${info.behind > 1 ? 'i' : 'o'} disponibil${info.behind > 1 ? 'i' : 'e'}</span>`);
  } else if (info.hasUpstream) {
    parts.push('<span class="badge bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300">aggiornata</span>');
  }
  return parts.join(' ');
}

async function refreshGitInfo(id, doFetch) {
  try {
    const res = await fetch('/api/apps/' + id + (doFetch ? '/fetch' : '/git'), {
      method: doFetch ? 'POST' : 'GET',
      headers: authHeaders(),
    });
    const d = await res.json();
    gitInfoCache[id] = res.ok ? d : { error: d.error || 'errore' };
  } catch (err) {
    gitInfoCache[id] = { error: err.message };
  }
  const el = document.getElementById('gitinfo-' + id);
  if (el) el.innerHTML = gitInfoHtml(id);
}

async function pullApp(id) {
  const res = await fetch('/api/apps/' + id + '/pull', { method: 'POST', headers: authHeaders() });
  const d = await res.json();
  if (d.ok) notyf.success('Aggiornata dall\'ultima versione su GitHub');
  else notyf.error('Errore: ' + (d.stderr || d.error || 'sconosciuto'));
  await refreshGitInfo(id, false);
}

async function deleteApp(id) {
  if (!id) return;
  if (!confirm('Eliminare la app e la cartella clonata? Non è reversibile.')) return;
  await fetch('/api/apps/' + id, { method: 'DELETE', headers: authHeaders() });
  delete gitInfoCache[id];
  await loadApps();
  renderRepos();
  if (currentAppDetailId === id) closeAppDetail();
}

// --- Pagina dedicata per gestire una app clonata (.env, git, processo, log) ---
let currentAppDetailId = null;
let detailLogsTimer = null;
let detailSysTimer = null;

async function openAppDetail(id) {
  currentAppDetailId = id;
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  document.getElementById('app-detail-view').classList.remove('hidden');
  document.getElementById('app-detail-install-out').textContent = '';
  document.getElementById('app-detail-git').innerHTML = gitInfoHtml(id);
  document.getElementById('app-detail-logs').textContent = '';
  document.getElementById('app-detail-sys').innerHTML = '<div class="text-sm text-gray-500 dark:text-gray-400">' + orbHtml() + '</div>';

  await loadApps();
  if (currentAppDetailId !== id) return;
  const app = githubApps.find((a) => a.id === id);
  document.getElementById('app-detail-title').textContent = app ? app.fullName : id;
  updateDetailProcessUI();
  loadAppEnv();
  loadAppDocker(id);
  currentAppFile = null;
  document.getElementById('app-detail-file-editor-wrap').classList.add('hidden');
  loadAppFiles('');

  await refreshGitInfo(id, false);
  if (currentAppDetailId === id) document.getElementById('app-detail-git').innerHTML = gitInfoHtml(id);
}

function closeAppDetail() {
  currentAppDetailId = null;
  clearTimeout(detailLogsTimer);
  clearTimeout(detailSysTimer);
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  document.getElementById('github-view').classList.remove('hidden');
}

async function refreshDetailProcessStats() {
  const id = currentAppDetailId;
  if (!id) return;
  try {
    const res = await fetch('/api/apps/' + id + '/resources', { headers: authHeaders() });
    const d = await res.json();
    if (currentAppDetailId === id) {
      const container = document.getElementById('app-detail-sys');
      if (!d.running) {
        container.innerHTML = '<div class="text-sm text-gray-500 dark:text-gray-400">Processo non in esecuzione</div>';
      } else {
        const cells = [
          ['Carico CPU', d.cpu.toFixed(1) + ' %'],
          ['RAM', fmtBytes(d.memBytes)],
          ['Processi', String(d.processCount)],
        ];
        container.innerHTML = cells
          .map(([k, v]) => `<div><div class="text-xs text-gray-500 dark:text-gray-400">${k}</div><div class="text-sm font-semibold text-gray-800 dark:text-gray-100">${v}</div></div>`)
          .join('');
      }
    }
  } catch {}
  clearTimeout(detailSysTimer);
  if (currentAppDetailId === id) detailSysTimer = setTimeout(refreshDetailProcessStats, 5000);
}

function updateDetailProcessUI() {
  const app = githubApps.find((a) => a.id === currentAppDetailId);
  if (!app) return;
  const running = app.status === 'running';
  document.getElementById('app-detail-status').innerHTML =
    `<span class="h-2.5 w-2.5 rounded-full ${running ? 'bg-green-500' : 'bg-gray-400'}"></span>` +
    `<span class="text-sm text-gray-600 dark:text-gray-300">${running ? 'in esecuzione' : 'ferma'}</span>`;
  document.getElementById('app-detail-start-btn').classList.toggle('hidden', running);
  document.getElementById('app-detail-stop-btn').classList.toggle('hidden', !running);
  document.getElementById('app-detail-restart-btn').classList.toggle('hidden', !running);
  document.getElementById('app-detail-cmd').value = app.startCommand || '';
  document.getElementById('app-detail-autostart').checked = !!app.autostart;
  if (running) {
    refreshDetailLogs();
    refreshDetailProcessStats();
  } else {
    clearTimeout(detailLogsTimer);
    clearTimeout(detailSysTimer);
    document.getElementById('app-detail-sys').innerHTML = '<div class="text-sm text-gray-500 dark:text-gray-400">Processo non in esecuzione</div>';
    document.getElementById('app-detail-logs').textContent = '(processo non in esecuzione)';
  }
}

async function saveDetailStartCommand() {
  const id = currentAppDetailId;
  if (!id) return;
  const value = document.getElementById('app-detail-cmd').value;
  await fetch('/api/apps/' + id, {
    method: 'PUT',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ startCommand: value }),
  });
  await loadApps();
  if (currentAppDetailId === id) updateDetailProcessUI();
}

async function saveDetailAutostart(checked) {
  const id = currentAppDetailId;
  if (!id) return;
  const res = await fetch('/api/apps/' + id, {
    method: 'PUT',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ autostart: checked }),
  });
  if (!res.ok) {
    notyf.error('Errore nel salvataggio');
    document.getElementById('app-detail-autostart').checked = !checked;
    return;
  }
  await loadApps();
}

async function installApp() {
  const id = currentAppDetailId;
  if (!id) return;
  const out = document.getElementById('app-detail-install-out');
  out.textContent = 'Installazione dipendenze in corso (npm install)...';
  const res = await fetch('/api/apps/' + id + '/install', { method: 'POST', headers: authHeaders() });
  const d = await res.json();
  if (currentAppDetailId !== id) return;
  out.textContent = (d.stdout || '') + (d.stderr ? '\n[stderr]\n' + d.stderr : '') + (d.error ? '\nErrore: ' + d.error : '');
}

async function startDetailApp() {
  const id = currentAppDetailId;
  if (!id) return;
  const res = await fetch('/api/apps/' + id + '/start', { method: 'POST', headers: authHeaders() });
  const d = await res.json();
  if (!res.ok) notyf.error('Errore: ' + (d.error || 'sconosciuto'));
  await loadApps();
  if (currentAppDetailId === id) updateDetailProcessUI();
}

async function stopDetailApp() {
  const id = currentAppDetailId;
  if (!id) return;
  await fetch('/api/apps/' + id + '/stop', { method: 'POST', headers: authHeaders() });
  await loadApps();
  if (currentAppDetailId === id) updateDetailProcessUI();
}

async function restartDetailApp() {
  const id = currentAppDetailId;
  if (!id) return;
  const res = await fetch('/api/apps/' + id + '/restart', { method: 'POST', headers: authHeaders() });
  const d = await res.json();
  if (!res.ok) notyf.error('Errore: ' + (d.error || 'sconosciuto'));
  await loadApps();
  if (currentAppDetailId === id) updateDetailProcessUI();
}

async function refreshDetailLogs() {
  const id = currentAppDetailId;
  if (!id) return;
  try {
    const res = await fetch('/api/apps/' + id + '/logs', { headers: authHeaders() });
    const d = await res.json();
    if (currentAppDetailId === id) {
      const el = document.getElementById('app-detail-logs');
      el.textContent = d.logs || '(nessun output ancora)';
      el.scrollTop = el.scrollHeight;
      if (!d.running) return;
    }
  } catch {}
  clearTimeout(detailLogsTimer);
  if (currentAppDetailId === id) detailLogsTimer = setTimeout(refreshDetailLogs, 2000);
}

function copyDetailLogs(btn) {
  copyText(document.getElementById('app-detail-logs').textContent || '', btn);
}

function checkDetailUpdates() {
  const id = currentAppDetailId;
  if (!id) return;
  document.getElementById('app-detail-git').innerHTML = '<span class="text-xs text-gray-500 dark:text-gray-400">Controllo aggiornamenti su GitHub...</span>';
  refreshGitInfo(id, true).then(() => {
    if (currentAppDetailId === id) document.getElementById('app-detail-git').innerHTML = gitInfoHtml(id);
  });
}

async function pullDetailApp() {
  const id = currentAppDetailId;
  if (!id) return;
  await pullApp(id);
  if (currentAppDetailId === id) document.getElementById('app-detail-git').innerHTML = gitInfoHtml(id);
}

async function loadAppEnv() {
  const id = currentAppDetailId;
  if (!id) return;
  const out = document.getElementById('app-detail-env-out');
  out.textContent = 'Caricamento...';
  try {
    const res = await fetch('/api/apps/' + id + '/env', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    if (currentAppDetailId === id) {
      document.getElementById('app-detail-env').value = d.content;
      out.textContent = '';
    }
  } catch (err) {
    out.textContent = 'Errore: ' + err.message;
  }
}

async function saveAppEnv() {
  const id = currentAppDetailId;
  if (!id) return;
  const content = document.getElementById('app-detail-env').value;
  const out = document.getElementById('app-detail-env-out');
  out.textContent = 'Salvataggio...';
  const res = await fetch('/api/apps/' + id + '/env', {
    method: 'PUT',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  const d = await res.json();
  out.textContent = res.ok ? 'Salvato' : 'Errore: ' + (d.error || 'sconosciuto');
}

// --- File del progetto (nella pagina di gestione app) ---
let currentAppFilesDir = '';
let currentAppFile = null;

async function loadAppFiles(dir) {
  const id = currentAppDetailId;
  if (!id) return;
  currentAppFilesDir = dir;
  const res = await fetch('/api/apps/' + id + '/files/list?path=' + encodeURIComponent(dir), { headers: authHeaders() });
  const d = await res.json();
  if (currentAppDetailId !== id) return;
  if (!res.ok) {
    document.getElementById('app-detail-files-path').textContent = 'Errore: ' + (d.error || 'sconosciuto');
    document.getElementById('app-detail-files-list').innerHTML = '';
    return;
  }
  document.getElementById('app-detail-files-path').textContent = '/' + (d.path || '');
  const rows = [];
  if (dir) rows.push(`<tr><td colspan="3"><button class="text-gray-700 hover:text-gray-900 dark:text-gray-200 dark:hover:text-white" onclick="loadAppFiles(${jsArg(dir.split('/').slice(0, -1).join('/'))})">..</button></td></tr>`);
  (d.items || [])
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
    .forEach((it) => {
      const p = (dir ? dir + '/' : '') + it.name;
      if (it.isDir) {
        rows.push(`<tr><td colspan="2"><button class="text-gray-700 hover:text-gray-900 dark:text-gray-200 dark:hover:text-white" onclick="loadAppFiles(${jsArg(p)})">📁 ${esc(it.name)}</button></td><td><button class="btn-danger !px-2 !py-1 text-xs" onclick="deleteAppFile(${jsArg(p)}, true)">Elimina</button></td></tr>`);
      } else {
        rows.push(`<tr><td><button class="text-gray-700 hover:text-gray-900 dark:text-gray-200 dark:hover:text-white" onclick="openAppFile(${jsArg(p)})">📄 ${esc(it.name)}</button></td><td>${fmtBytes(it.size)}</td><td><button class="btn-danger !px-2 !py-1 text-xs" onclick="deleteAppFile(${jsArg(p)}, false)">Elimina</button></td></tr>`);
      }
    });
  document.getElementById('app-detail-files-list').innerHTML = rows.join('') || '<tr><td colspan="3" class="text-gray-500 dark:text-gray-400">Cartella vuota</td></tr>';
}

async function openAppFile(p) {
  const id = currentAppDetailId;
  if (!id) return;
  const res = await fetch('/api/apps/' + id + '/files/read?path=' + encodeURIComponent(p), { headers: authHeaders() });
  const d = await res.json();
  if (currentAppDetailId !== id) return;
  if (!res.ok) return notyf.error(d.error);
  currentAppFile = p;
  document.getElementById('app-detail-file-editor-path').textContent = p;
  document.getElementById('app-detail-file-editor').value = d.content;
  document.getElementById('app-detail-file-out').textContent = '';
  document.getElementById('app-detail-file-editor-wrap').classList.remove('hidden');
}

async function saveAppFile() {
  const id = currentAppDetailId;
  if (!id || !currentAppFile) return;
  const content = document.getElementById('app-detail-file-editor').value;
  const out = document.getElementById('app-detail-file-out');
  out.textContent = 'Salvataggio...';
  const res = await fetch('/api/apps/' + id + '/files/write', {
    method: 'PUT',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: currentAppFile, content }),
  });
  const d = await res.json();
  out.textContent = res.ok ? 'Salvato' : 'Errore: ' + (d.error || 'sconosciuto');
}

async function deleteAppFile(p, isDir) {
  const id = currentAppDetailId;
  if (!id) return;
  if (!confirm(`Eliminare ${isDir ? 'la cartella' : 'il file'} "${p}"? Non è reversibile.`)) return;
  const res = await fetch('/api/apps/' + id + '/files/delete?path=' + encodeURIComponent(p), {
    method: 'DELETE',
    headers: authHeaders(),
  });
  const d = await res.json();
  if (!res.ok) return notyf.error('Errore: ' + (d.error || 'sconosciuto'));
  if (currentAppFile === p) {
    currentAppFile = null;
    document.getElementById('app-detail-file-editor-wrap').classList.add('hidden');
  }
  loadAppFiles(currentAppFilesDir);
}

// --- Tunnel Cloudflare ---
let tunnelRules = [];
let tunnelMeta = {};

async function loadTunnel() {
  loadTunnelStatus();
  const rulesOut = document.getElementById('tunnel-rules-out');
  rulesOut.textContent = '';
  try {
    const res = await fetch('/api/tunnel/rules', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    tunnelRules = d.rules || [];
    tunnelMeta = { tunnel: d.tunnel, credentialsFile: d.credentialsFile };
    renderTunnelRules();
    document.getElementById('tunnel-meta').innerHTML =
      `Tunnel ID: <span class="font-mono">${esc(tunnelMeta.tunnel || 'n/d')}</span><br>` +
      `File credenziali: <span class="font-mono">${esc(tunnelMeta.credentialsFile || 'n/d')}</span>`;
  } catch (err) {
    document.getElementById('tunnel-rules').innerHTML = '';
    rulesOut.textContent = 'Errore: ' + err.message;
  }
}

async function loadTunnelStatus() {
  const dot = document.getElementById('tunnel-status-dot');
  const text = document.getElementById('tunnel-status-text');
  try {
    const res = await fetch('/api/tunnel/status', { headers: authHeaders() });
    const d = await res.json();
    if (!d.installed) {
      dot.className = 'h-2.5 w-2.5 shrink-0 rounded-full bg-gray-400';
      text.textContent = 'cloudflared non è installato su questo Pi';
      return;
    }
    text.className = 'badge ' + (d.active ? 'badge-ok' : 'badge-alert');
    text.textContent = d.active ? 'Tunnel attivo' : 'Tunnel non attivo';
  } catch (err) {
    dot.className = 'h-2.5 w-2.5 shrink-0 rounded-full bg-gray-400';
    text.textContent = 'Errore: ' + err.message;
  }
}

function renderTunnelRules() {
  const container = document.getElementById('tunnel-rules');
  if (!tunnelRules.length) {
    container.innerHTML = '<div class="text-sm text-gray-500 dark:text-gray-400">Nessuna regola. Aggiungine una.</div>';
    return;
  }
  container.innerHTML = tunnelRules
    .map(
      (r, i) => `<div class="flex flex-wrap items-center gap-2">
        <input class="input max-w-xs" placeholder="hostname (es. app.tuodominio.dev)" value="${esc(r.hostname || '')}" oninput="tunnelRules[${i}].hostname = this.value" />
        <input class="input max-w-xs" placeholder="servizio (es. http://localhost:3000)" value="${esc(r.service || '')}" oninput="tunnelRules[${i}].service = this.value" />
        <button class="btn-danger !px-2 !py-1 text-xs" onclick="removeTunnelRuleRow(${i})">Rimuovi</button>
      </div>`
    )
    .join('');
}

function addTunnelRuleRow() {
  tunnelRules.push({ hostname: '', service: '' });
  renderTunnelRules();
}

function removeTunnelRuleRow(i) {
  tunnelRules.splice(i, 1);
  renderTunnelRules();
}

function dnsSummary(d) {
  const results = d.dnsResults || [];
  const ok = results.filter((r) => r.ok).map((r) => r.hostname);
  const failed = results.filter((r) => !r.ok);
  let msg = '';
  if (ok.length) msg += ' DNS creato per: ' + ok.join(', ') + '.';
  if (failed.length) msg += ' Errore DNS per: ' + failed.map((r) => r.hostname + ' (' + r.error + ')').join(', ') + '.';
  return msg;
}

async function saveTunnelRules() {
  const out = document.getElementById('tunnel-rules-out');
  out.textContent = 'Salvataggio in corso...';
  let d;
  try {
    const res = await fetch('/api/tunnel/rules', {
      method: 'PUT',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ rules: tunnelRules }),
    });
    d = await res.json();
    if (!res.ok) {
      out.textContent = 'Errore: ' + (d.error || 'sconosciuto');
      return;
    }
  } catch (err) {
    out.textContent = 'Errore di rete durante il salvataggio: ' + err.message;
    return;
  }

  // Se stai usando la dashboard proprio attraverso questo tunnel, la connessione cade
  // per qualche secondo mentre cloudflared si riavvia: aspetta che torni raggiungibile
  // prima di procedere, invece di dare per scontato che sia già di nuovo su.
  out.textContent = 'Salvato. Riavvio del tunnel in corso (può richiedere circa 30 secondi)...' + dnsSummary(d);
  const backUp = await waitForTunnelBackUp();
  if (!backUp) {
    out.textContent = 'Salvato, ma non riesco a confermare che il tunnel sia tornato attivo. Controlla lo stato e riprova.' + dnsSummary(d);
    loadTunnelStatus();
    return;
  }
  loadTunnelStatus();
  out.textContent = 'Tunnel riavviato.' + dnsSummary(d);
}

// cloudflared impiega ~30 s a spegnersi (chiusura ordinata delle connessioni) prima di ripartire:
// 20 tentativi da 1 s non bastavano e la pagina mostrava un falso "non riesco a confermare".
async function waitForTunnelBackUp(maxAttempts = 75) {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const res = await fetch('/api/tunnel/status', { headers: authHeaders() });
      if (res.ok) {
        const d = await res.json();
        if (d.active) return true;
      }
    } catch {}
  }
  return false;
}

async function restartTunnel() {
  if (!confirm('Riavviare il tunnel Cloudflare?')) return;
  try {
    const res = await fetch('/api/tunnel/restart', { method: 'POST', headers: authHeaders() });
    if (!res.ok) {
      const d = await res.json();
      notyf.error('Errore: ' + (d.stderr || d.error || 'sconosciuto'));
      return;
    }
  } catch (err) {
    notyf.error('Errore di rete: ' + err.message);
    return;
  }
  notyf.success('Riavvio avviato...');
  const backUp = await waitForTunnelBackUp();
  if (backUp) notyf.success('Tunnel riavviato');
  else notyf.error('Non riesco a confermare che il tunnel sia tornato attivo');
  loadTunnelStatus();
}

// --- Database ---
async function loadDbView() {
  const res = await fetch('/api/db/status', { headers: authHeaders() });
  const d = await res.json();
  document.getElementById('db-not-installed').classList.toggle('hidden', d.installed);
  document.getElementById('db-installed').classList.toggle('hidden', !d.installed);
  if (!d.installed) return;

  const dot = document.getElementById('db-status-dot');
  const text = document.getElementById('db-status-text');
  text.className = 'badge ' + (d.active ? 'badge-ok' : 'badge-alert');
  text.textContent = d.active ? 'PostgreSQL attivo' : 'PostgreSQL non attivo';

  const remoteStatus = document.getElementById('db-remote-status');
  const remoteBtn = document.getElementById('db-enable-remote-btn');
  remoteStatus.innerHTML = '<span class="badge ' + (d.remoteAccess ? 'badge-ok' : '') + '">' + (d.remoteAccess ? 'Abilitato sulla rete Tailscale' : 'Non abilitato') + '</span>';
  remoteBtn.classList.toggle('hidden', d.remoteAccess);

  const appSelect = document.getElementById('db-new-app');
  appSelect.innerHTML = '<option value="">— per quale app (opzionale) —</option>' +
    githubApps.map((a) => `<option value="${esc(a.fullName)}">${esc(a.fullName)}</option>`).join('');

  loadDatabases();
}

async function enableRemoteAccess() {
  if (!confirm('PostgreSQL verrà riavviato per applicare la modifica. Continuare?')) return;
  const status = document.getElementById('db-remote-status');
  status.textContent = 'Abilitazione in corso...';
  const res = await fetch('/api/db/enable-remote', { method: 'POST', headers: authHeaders() });
  const d = await res.json();
  if (!res.ok) {
    status.textContent = 'Errore: ' + (d.detail || d.error || 'sconosciuto');
    return;
  }
  loadDbView();
}

async function installPostgres() {
  const out = document.getElementById('db-install-out');
  out.textContent = 'Installazione in corso, può richiedere qualche minuto...';
  const res = await fetch('/api/db/install', { method: 'POST', headers: authHeaders() });
  const d = await res.json();
  if (!res.ok) {
    out.textContent = 'Errore: ' + (d.detail || d.error || 'sconosciuto');
    return;
  }
  out.textContent = '';
  loadDbView();
}

let currentDbs = [];
const expandedDbTables = new Set();
const dbTablesCache = {};

async function loadDatabases() {
  const tbody = document.querySelector('#db-table tbody');
  tbody.innerHTML = '<tr><td colspan="4">' + orbHtml() + '</td></tr>';
  try {
    const res = await fetch('/api/db', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'errore');
    currentDbs = d.databases;
    renderDatabases();
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="4">Errore: ' + esc(err.message) + '</td></tr>';
  }
}

function renderDatabases() {
  const tbody = document.querySelector('#db-table tbody');
  tbody.innerHTML = currentDbs
    .map((db) => {
      const mainRow = `<tr>
          <td>${esc(db.dbName)}${db.exists ? '' : ' <span class="badge badge-alert">Non trovato su Postgres</span>'}</td>
          <td>${esc(db.forApp || '—')}</td>
          <td class="space-y-1">
            <div><code class="text-xs">${'•'.repeat(12)}</code> <span class="text-xs text-gray-500 dark:text-gray-400">locale</span>
              <button class="btn-secondary !px-2 !py-1 text-xs" onclick="copyText(${jsArg(db.connectionString)}, this)">Copia</button>
            </div>
            ${db.connectionStringRemote
              ? `<div><code class="text-xs">${'•'.repeat(12)}</code> <span class="text-xs text-gray-500 dark:text-gray-400">remota (Tailscale)</span>
                  <button class="btn-secondary !px-2 !py-1 text-xs" onclick="copyText(${jsArg(db.connectionStringRemote)}, this)">Copia</button>
                </div>`
              : '<div class="text-xs text-gray-400 dark:text-gray-500">remota non disponibile — abilita l\'accesso remoto sopra</div>'}
          </td>
          <td>
            ${db.exists ? `<button class="btn-secondary !px-2 !py-1 text-xs" onclick="toggleDbTables(${jsArg(db.dbName)})">${expandedDbTables.has(db.dbName) ? 'Nascondi tabelle' : 'Tabelle'}</button>` : ''}
            <button class="btn-danger !px-2 !py-1 text-xs" onclick="deleteDatabase(${jsArg(db.dbName)})">Elimina</button>
          </td>
        </tr>`;
      const tablesRow = expandedDbTables.has(db.dbName)
        ? `<tr><td colspan="4">${dbTablesHtml(db.dbName)}</td></tr>`
        : '';
      return mainRow + tablesRow;
    })
    .join('') || '<tr><td colspan="4">Nessun database creato dalla dashboard</td></tr>';
}

function dbTablesHtml(dbName) {
  const tables = dbTablesCache[dbName];
  if (!tables) return '<span class="text-xs text-gray-500 dark:text-gray-400">Caricamento tabelle...</span>';
  if (tables.error) return `<span class="text-xs text-red-500">${esc(tables.error)}</span>`;
  if (!tables.length) return '<span class="text-xs text-gray-500 dark:text-gray-400">Nessuna tabella nello schema public</span>';
  return `<div class="space-y-2">${tables
    .map(
      (t) => `<div class="rounded-lg border border-border-light p-2 dark:border-border-dark">
        <div class="text-sm font-semibold">${esc(t.name)} <span class="text-xs font-normal text-gray-500 dark:text-gray-400">(${esc(t.rowCount ?? '?')} righe)</span></div>
        <div class="text-xs text-gray-500 dark:text-gray-400">${t.columns.map((c) => `${esc(c.name)} <span class="text-gray-400 dark:text-gray-500">${esc(c.type)}</span>`).join(', ')}</div>
      </div>`
    )
    .join('')}</div>`;
}

async function toggleDbTables(dbName) {
  if (expandedDbTables.has(dbName)) {
    expandedDbTables.delete(dbName);
    renderDatabases();
    return;
  }
  expandedDbTables.add(dbName);
  renderDatabases();
  try {
    const res = await fetch('/api/db/' + encodeURIComponent(dbName) + '/tables', { headers: authHeaders() });
    const d = await res.json();
    dbTablesCache[dbName] = res.ok ? d.tables : { error: d.error || 'errore' };
  } catch (err) {
    dbTablesCache[dbName] = { error: err.message };
  }
  renderDatabases();
}

async function createDatabase() {
  const name = document.getElementById('db-new-name').value.trim();
  const forApp = document.getElementById('db-new-app').value || null;
  const out = document.getElementById('db-create-out');
  if (!name) return;
  out.textContent = 'Creazione in corso...';
  const res = await fetch('/api/db/create', {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, forApp }),
  });
  const d = await res.json();
  if (!res.ok) {
    out.textContent = 'Errore: ' + (d.detail || d.error || 'sconosciuto');
    return;
  }
  document.getElementById('db-new-name').value = '';
  out.textContent = 'Creato. Connection string: ' + d.database.connectionString;
  loadDatabases();
}

async function deleteDatabase(name) {
  if (!confirm(`Eliminare il database e l'utente "${name}"? Non è reversibile.`)) return;
  await fetch('/api/db/' + encodeURIComponent(name), { method: 'DELETE', headers: authHeaders() });
  expandedDbTables.delete(name);
  delete dbTablesCache[name];
  loadDatabases();
}

async function copyText(text, btn) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    const original = btn.textContent;
    btn.textContent = 'Copiato!';
    setTimeout(() => (btn.textContent = original), 1500);
  } catch (err) {
    notyf.error('Impossibile copiare: ' + err.message);
  }
}

if (TOKEN) {
  fetch('/api/login', { headers: authHeaders() }).then((r) => r.json()).then((d) => {
    if (d.ok) showApp();
  });
}

// Filtro righe per i campi di ricerca (data-filter = id della tabella)
document.addEventListener('input', (e) => {
  const id = e.target && e.target.dataset && e.target.dataset.filter;
  if (!id) return;
  const q = e.target.value.toLowerCase();
  document.querySelectorAll('#' + id + ' tbody tr').forEach((tr) => {
    tr.style.display = !q || tr.textContent.toLowerCase().includes(q) ? '' : 'none';
  });
});
// data-filter-init

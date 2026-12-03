// Gestione di rclone dalla dashboard: remote (con test e rinnovo token OneDrive), sfoglia e mount
// come servizi systemd *utente* (si avviano al boot grazie al lingering, senza sudo).
//
// Sicurezza: i token OAuth vivono solo in rclone.conf (permessi 600). Non vengono mai restituiti
// dalle API né scritti nei log, e gli errori di rclone sono ripuliti prima di essere mostrati.
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const router = express.Router();

const HOME = os.homedir();
// preferisce un rclone aggiornato in ~/.local/bin (quello di sistema 1.60 non scarica da OneDrive personale)
const LOCAL_RCLONE = path.join(HOME, '.local', 'bin', 'rclone');
const RCLONE = process.env.RCLONE_BIN || (fs.existsSync(LOCAL_RCLONE) ? LOCAL_RCLONE : '/usr/bin/rclone');
const FUSERMOUNT = process.env.FUSERMOUNT_BIN || '/usr/bin/fusermount3';
const CONF_PATH = process.env.RCLONE_CONFIG || path.join(HOME, '.config', 'rclone', 'rclone.conf');
const UNIT_DIR = path.join(HOME, '.config', 'systemd', 'user');
const UNIT_PREFIX = 'rclone-mount-';
const UNIT_MARK = '# pi-dashboard rclone mount';

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
// sottocartella dentro il remote: niente caratteri speciali per shell/systemd, niente ".."
const SUBPATH_RE = /^[^\0\r\n"'\\$`%:]{0,300}$/;

function scrub(text) {
  return String(text || '')
    .replace(/"(access_token|refresh_token|id_token)"\s*:\s*"[^"]*"/g, '"$1":"***"')
    .replace(/(token\s*=\s*)\{.*\}/g, '$1***')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer ***');
}

function run(cmd, args, { timeout = 20000, env = {} } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, env: { ...process.env, ...env }, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: scrub(stderr || (err ? err.message : '')) });
    });
  });
}

function userEnv() {
  const uid = process.getuid();
  return { XDG_RUNTIME_DIR: `/run/user/${uid}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus` };
}
const sctl = (args, opts = {}) => run('systemctl', ['--user', ...args], { timeout: 30000, ...opts, env: userEnv() });

// ---------------------------------------------------------------- rclone.conf
function readConf() {
  let text = '';
  try { text = fs.readFileSync(CONF_PATH, 'utf8'); } catch { return []; }
  const sections = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\[(.+)\]\s*$/.exec(line);
    if (m) { cur = { name: m[1], lines: [] }; sections.push(cur); continue; }
    if (cur) cur.lines.push(line);
  }
  return sections.map((s) => {
    const kv = {};
    for (const l of s.lines) {
      const i = l.indexOf('=');
      if (i > 0) kv[l.slice(0, i).trim()] = l.slice(i + 1).trim();
    }
    return { name: s.name, kv, lines: s.lines };
  });
}

function writeConf(sections) {
  const text = sections
    .map((s) => `[${s.name}]\n` + Object.entries(s.kv).map(([k, v]) => `${k} = ${v}`).join('\n') + '\n')
    .join('\n');
  fs.mkdirSync(path.dirname(CONF_PATH), { recursive: true });
  const tmp = CONF_PATH + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, CONF_PATH);
}

function findRemote(name) {
  return readConf().find((s) => s.name === name) || null;
}

// ---------------------------------------------------------------- remote
router.get('/remotes', (req, res) => {
  const remotes = readConf().map((s) => ({ name: s.name, type: s.kv.type || '?', hasToken: !!s.kv.token, driveType: s.kv.drive_type || null }));
  res.json({ remotes });
});

// Il test è l'unico modo affidabile per sapere se il token è valido: la scadenza dell'access token
// non conta (rclone lo rinnova da solo con il refresh token), conta se rclone riesce a collegarsi.
router.post('/remotes/:name/test', async (req, res) => {
  const name = req.params.name;
  if (!NAME_RE.test(name) || !findRemote(name)) return res.status(404).json({ error: 'remote non trovato' });
  const r = await run(RCLONE, ['lsd', name + ':', '--max-depth', '1', '--contimeout', '10s', '--timeout', '20s', '--low-level-retries', '1', '--retries', '1'], { timeout: 40000 });
  if (r.ok) return res.json({ ok: true, folders: r.stdout.split('\n').filter(Boolean).length });
  const msg = r.stderr.split('\n').filter(Boolean).slice(-1)[0] || 'errore sconosciuto';
  res.json({ ok: false, error: msg.slice(0, 300), expired: /invalid_grant|token|expired|unauthori[sz]ed|AADSTS/i.test(msg) });
});

router.get('/browse', async (req, res) => {
  const remote = String(req.query.remote || '');
  const sub = String(req.query.path || '').replace(/^\/+|\/+$/g, '');
  if (!NAME_RE.test(remote) || !findRemote(remote)) return res.status(404).json({ error: 'remote non trovato' });
  if (!SUBPATH_RE.test(sub) || sub.split('/').includes('..')) return res.status(400).json({ error: 'percorso non valido' });
  const r = await run(RCLONE, ['lsjson', `${remote}:${sub}`, '--dirs-only', '--no-modtime', '--no-mimetype', '--contimeout', '10s', '--timeout', '25s', '--retries', '1', '--low-level-retries', '1'], { timeout: 45000 });
  if (!r.ok) return res.status(502).json({ error: (r.stderr.split('\n').filter(Boolean).slice(-1)[0] || 'errore').slice(0, 300) });
  let items = [];
  try { items = JSON.parse(r.stdout); } catch { /* vuoto */ }
  const dirs = items.filter((i) => i.IsDir).map((i) => i.Name).sort((a, b) => a.localeCompare(b));
  res.json({ remote, path: sub, dirs });
});

// Estrae il JSON del token dal testo incollato (anche l'intero output di `rclone authorize`).
function parseToken(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const t = JSON.parse(s.slice(a, b + 1));
    if (typeof t.access_token !== 'string' || typeof t.refresh_token !== 'string') return null;
    return t;
  } catch { return null; }
}

async function graphDrive(accessToken) {
  const r = await fetch('https://graph.microsoft.com/v1.0/me/drive', {
    headers: { Authorization: 'Bearer ' + accessToken },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error('Microsoft Graph ha risposto ' + r.status);
  const d = await r.json();
  if (!d.id) throw new Error('drive non trovato');
  return { id: d.id, type: d.driveType || 'personal' };
}

// Crea il remote OneDrive o ne rinnova il token (stesso nome => si mantengono drive_id/drive_type).
router.post('/remotes/onedrive', express.json({ limit: '64kb' }), async (req, res) => {
  const { name, token, driveId, driveType } = req.body || {};
  if (!NAME_RE.test(String(name || ''))) return res.status(400).json({ error: 'nome non valido (lettere, numeri, - e _; max 32)' });
  const tk = parseToken(token);
  if (!tk) return res.status(400).json({ error: 'token non valido: incolla il JSON stampato da "rclone authorize onedrive" (deve contenere access_token e refresh_token)' });
  if (driveId && !/^[A-Za-z0-9!_.-]{3,200}$/.test(String(driveId))) return res.status(400).json({ error: 'driveId non valido' });
  if (driveType && !['personal', 'business', 'documentLibrary'].includes(driveType)) return res.status(400).json({ error: 'driveType non valido' });

  const sections = readConf();
  const existing = sections.find((s) => s.name === name);
  if (existing && existing.kv.type !== 'onedrive') return res.status(409).json({ error: `esiste già un remote "${name}" di tipo ${existing.kv.type}` });

  let id = driveId || (existing && existing.kv.drive_id) || null;
  let type = driveType || (existing && existing.kv.drive_type) || null;
  if (!id || !type) {
    try {
      const d = await graphDrive(tk.access_token);
      id = id || d.id;
      type = type || d.type;
    } catch (err) {
      return res.status(502).json({ error: 'non riesco a rilevare il drive (' + scrub(err.message) + '). Se è una libreria SharePoint indica driveId e tipo "documentLibrary".' });
    }
  }

  const kv = { type: 'onedrive', token: JSON.stringify(tk), drive_id: id, drive_type: type };
  if (existing) existing.kv = { ...existing.kv, ...kv };
  else sections.push({ name, kv, lines: [] });
  try { writeConf(sections); } catch (err) { return res.status(500).json({ error: 'scrittura rclone.conf fallita: ' + scrub(err.message) }); }

  const r = await run(RCLONE, ['lsd', name + ':', '--max-depth', '1', '--contimeout', '10s', '--timeout', '20s', '--retries', '1', '--low-level-retries', '1'], { timeout: 40000 });
  res.json({ ok: true, renewed: !!existing, driveType: type, test: r.ok ? { ok: true } : { ok: false, error: (r.stderr.split('\n').filter(Boolean).slice(-1)[0] || '').slice(0, 300) } });
});

router.delete('/remotes/:name', async (req, res) => {
  const name = req.params.name;
  if (!NAME_RE.test(name)) return res.status(400).json({ error: 'nome non valido' });
  if ((await listMounts()).some((m) => m.remote === name)) return res.status(409).json({ error: 'il remote è usato da un mount: eliminalo prima' });
  const sections = readConf();
  if (!sections.some((s) => s.name === name)) return res.status(404).json({ error: 'remote non trovato' });
  writeConf(sections.filter((s) => s.name !== name));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- mount (systemd --user)
function unitId(remote, mountpoint) {
  return UNIT_PREFIX + remote + '-' + path.basename(mountpoint).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
}

function validMountpoint(raw) {
  const mp = path.resolve(String(raw || ''));
  if (!mp.startsWith(HOME + path.sep) || mp === HOME) return { error: 'il punto di mount deve stare dentro ' + HOME };
  const rel = path.relative(HOME, mp).split(path.sep);
  if (rel.some((p) => p.startsWith('.'))) return { error: 'il punto di mount non può stare in cartelle nascoste' };
  if (/["'\\$`%\r\n\0]/.test(mp)) return { error: 'il percorso contiene caratteri non ammessi' };
  if (['pi-dashboard', 'pi-dashboard-apps'].includes(rel[0])) return { error: 'cartella riservata' };
  return { mp };
}

function parseUnit(file) {
  let text;
  try { text = fs.readFileSync(path.join(UNIT_DIR, file), 'utf8'); } catch { return null; }
  if (!text.startsWith(UNIT_MARK)) return null;
  const meta = /^# remote=(\S+) path=(.*) mountpoint=(.+) opts=(\S*)$/m.exec(text);
  if (!meta) return null;
  return { id: file.replace(/\.service$/, ''), remote: meta[1], path: meta[2], mountpoint: meta[3], opts: meta[4] };
}

function mountedPoints() {
  try {
    return new Set(fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n')
      .map((l) => l.split(' '))
      .filter((p) => p.length > 9 && /fuse\.rclone|fuse/.test(p[p.indexOf('-') + 1] || ''))
      .map((p) => p[4].replace(/\\040/g, ' ')));
  } catch { return new Set(); }
}

async function listMounts() {
  let files = [];
  try { files = fs.readdirSync(UNIT_DIR).filter((f) => f.startsWith(UNIT_PREFIX) && f.endsWith('.service')); } catch { /* nessuna */ }
  const mounted = mountedPoints();
  const out = [];
  for (const f of files) {
    const u = parseUnit(f);
    if (!u) continue;
    const [act, en] = await Promise.all([sctl(['is-active', f]), sctl(['is-enabled', f])]);
    out.push({
      ...u,
      active: act.stdout.trim() || 'inactive',
      enabled: en.stdout.trim() === 'enabled',
      mounted: mounted.has(u.mountpoint),
    });
  }
  return out;
}

router.get('/mounts', async (req, res) => {
  res.json({ mounts: await listMounts(), home: HOME });
});

router.post('/mounts', express.json({ limit: '8kb' }), async (req, res) => {
  const { remote, path: sub = '', mountpoint, autostart = true, cacheMode = 'writes', allowOther = true } = req.body || {};
  if (!NAME_RE.test(String(remote || '')) || !findRemote(remote)) return res.status(400).json({ error: 'remote non trovato' });
  const subpath = String(sub).replace(/^\/+|\/+$/g, '');
  if (!SUBPATH_RE.test(subpath) || subpath.split('/').includes('..')) return res.status(400).json({ error: 'cartella del remote non valida' });
  if (!['off', 'minimal', 'writes', 'full'].includes(cacheMode)) return res.status(400).json({ error: 'cache non valida' });
  const v = validMountpoint(mountpoint);
  if (v.error) return res.status(400).json({ error: v.error });
  const mp = v.mp;

  const id = unitId(remote, mp);
  if (fs.existsSync(path.join(UNIT_DIR, id + '.service'))) return res.status(409).json({ error: 'esiste già un mount con questo remote e questa cartella' });
  if ((await listMounts()).some((m) => m.mountpoint === mp)) return res.status(409).json({ error: 'cartella già usata da un altro mount' });
  if (mountedPoints().has(mp)) return res.status(409).json({ error: 'la cartella è già un punto di mount' });
  if (fs.existsSync(mp) && (!fs.statSync(mp).isDirectory() || fs.readdirSync(mp).length)) return res.status(409).json({ error: 'la cartella esiste e non è vuota' });

  if (allowOther) {
    let conf = '';
    try { conf = fs.readFileSync('/etc/fuse.conf', 'utf8'); } catch { /* assente */ }
    if (!/^\s*user_allow_other\s*$/m.test(conf)) return res.status(412).json({ error: '--allow-other richiede "user_allow_other" in /etc/fuse.conf (una riga, con sudo)' });
  }

  const opts = [`--vfs-cache-mode ${cacheMode}`, '--dir-cache-time 5m', '--log-level NOTICE'];
  if (allowOther) opts.push('--allow-other');
  const target = `${remote}:${subpath}`;
  const unit = `${UNIT_MARK}
# remote=${remote} path=${subpath} mountpoint=${mp} opts=${cacheMode}${allowOther ? '+allow-other' : ''}
[Unit]
Description=rclone mount ${target} su ${mp}
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
ExecStartPre=/bin/mkdir -p "${mp}"
ExecStart=${RCLONE} mount "${target}" "${mp}" ${opts.join(' ')}
# rclone si smonta da solo con SIGTERM; dopo l'uscita si ripulisce un eventuale mount rimasto appeso
ExecStopPost=-${FUSERMOUNT} -uz "${mp}"
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`;
  try {
    fs.mkdirSync(UNIT_DIR, { recursive: true });
    fs.mkdirSync(mp, { recursive: true });
    fs.writeFileSync(path.join(UNIT_DIR, id + '.service'), unit, { mode: 0o644 });
  } catch (err) { return res.status(500).json({ error: 'creazione servizio fallita: ' + scrub(err.message) }); }

  await sctl(['daemon-reload']);
  const r = await sctl([autostart ? 'enable' : 'start', ...(autostart ? ['--now'] : []), id + '.service'], { timeout: 60000 });
  if (!r.ok) return res.status(500).json({ error: 'avvio fallito: ' + (r.stderr.split('\n').filter(Boolean).slice(-1)[0] || '').slice(0, 300), id });
  // attende che il mount compaia davvero
  for (let i = 0; i < 15 && !mountedPoints().has(mp); i++) await new Promise((r2) => setTimeout(r2, 1000));
  res.json({ ok: true, id, mounted: mountedPoints().has(mp) });
});

function mountFile(req, res) {
  const id = req.params.id;
  if (!/^rclone-mount-[A-Za-z0-9_-]+$/.test(id)) { res.status(400).json({ error: 'id non valido' }); return null; }
  const u = parseUnit(id + '.service');
  if (!u) { res.status(404).json({ error: 'mount non trovato' }); return null; }
  return u;
}

for (const action of ['start', 'stop', 'restart', 'enable', 'disable']) {
  router.post('/mounts/:id/' + action, async (req, res) => {
    const u = mountFile(req, res);
    if (!u) return;
    const r = await sctl([action, u.id + '.service'], { timeout: 60000 });
    if (!r.ok) return res.status(500).json({ error: (r.stderr.split('\n').filter(Boolean).slice(-1)[0] || 'errore').slice(0, 300) });
    res.json({ ok: true });
  });
}

router.get('/mounts/:id/log', async (req, res) => {
  const u = mountFile(req, res);
  if (!u) return;
  const r = await run('journalctl', ['--user', '-u', u.id + '.service', '-n', '40', '--no-pager', '-o', 'cat'], { env: userEnv() });
  res.json({ log: scrub(r.stdout || r.stderr) });
});

router.delete('/mounts/:id', async (req, res) => {
  const u = mountFile(req, res);
  if (!u) return;
  await sctl(['disable', '--now', u.id + '.service'], { timeout: 60000 });
  try { fs.unlinkSync(path.join(UNIT_DIR, u.id + '.service')); } catch { /* già tolto */ }
  await sctl(['daemon-reload']);
  try { fs.rmdirSync(u.mountpoint); } catch { /* non vuota o non esiste: si lascia */ }
  res.json({ ok: true });
});

module.exports = router;

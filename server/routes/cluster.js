// Cluster k3s: nodi, workload, pod e servizi (lettura) più avvio di un deployment del namespace apps.
// Le uniche modifiche consentite sono lo scale a 1 di un deployment esistente e l'apply di un manifest noto.
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const router = express.Router();

const KUBECTL = process.env.KUBECTL_BIN || '/usr/local/bin/kubectl';
const KUBECONFIG = process.env.KUBECONFIG || '/etc/rancher/k3s/k3s.yaml';
// nomi Kubernetes (RFC 1123): niente caratteri speciali negli argomenti passati a kubectl
const K8S_NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

function kubectl(args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(KUBECTL, args, { timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, KUBECONFIG } }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '').slice(0, 500) });
    });
  });
}

function ageOf(ts) {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'g';
}

function podPhase(p) {
  if (p.metadata.deletionTimestamp) return 'Terminating';
  const cs = (p.status.containerStatuses || []);
  for (const c of cs) {
    const w = c.state && c.state.waiting;
    if (w && w.reason) return w.reason;
    const t = c.state && c.state.terminated;
    if (t && t.reason && t.reason !== 'Completed') return t.reason;
  }
  return p.status.phase || 'Unknown';
}

router.get('/overview', async (req, res) => {
  const r = await kubectl(['get', 'nodes,pods,deployments,services', '-A', '-o', 'json']);
  if (!r.ok) return res.status(502).json({ error: 'kubectl non risponde: ' + r.err });
  let items;
  try { items = JSON.parse(r.out).items; } catch { return res.status(502).json({ error: 'risposta kubectl non valida' }); }

  const top = {};
  const t = await kubectl(['top', 'nodes', '--no-headers'], 10000);
  if (t.ok) {
    for (const line of t.out.split('\n').filter(Boolean)) {
      const c = line.trim().split(/\s+/);
      if (c[2] && c[2] !== '<unknown>') top[c[0]] = { cpu: c[1], cpuPct: c[2], mem: c[3], memPct: c[4] };
    }
  }

  const nodes = items.filter((i) => i.kind === 'Node').map((n) => {
    const ready = (n.status.conditions || []).find((c) => c.type === 'Ready');
    const addr = (n.status.addresses || []).find((a) => a.type === 'InternalIP');
    const roles = Object.keys(n.metadata.labels || {}).filter((k) => k.startsWith('node-role.kubernetes.io/')).map((k) => k.split('/')[1]);
    return {
      name: n.metadata.name,
      ready: !!ready && ready.status === 'True',
      reason: ready ? ready.reason : '',
      roles: roles.length ? roles : ['worker'],
      ip: addr ? addr.address : '',
      version: n.status.nodeInfo.kubeletVersion,
      cpu: n.status.capacity.cpu,
      memory: n.status.capacity.memory,
      unschedulable: !!n.spec.unschedulable,
      age: ageOf(n.metadata.creationTimestamp),
      usage: top[n.metadata.name] || null,
    };
  });

  const pods = items.filter((i) => i.kind === 'Pod').map((p) => {
    const cs = p.status.containerStatuses || [];
    return {
      namespace: p.metadata.namespace,
      name: p.metadata.name,
      phase: podPhase(p),
      ready: cs.filter((c) => c.ready).length + '/' + (p.spec.containers || []).length,
      restarts: cs.reduce((a, c) => a + (c.restartCount || 0), 0),
      node: p.spec.nodeName || '',
      ip: p.status.podIP || '',
      age: ageOf(p.metadata.creationTimestamp),
    };
  });

  const deployments = items.filter((i) => i.kind === 'Deployment').map((d) => ({
    namespace: d.metadata.namespace,
    name: d.metadata.name,
    desired: d.spec.replicas || 0,
    ready: d.status.readyReplicas || 0,
    available: d.status.availableReplicas || 0,
    image: ((d.spec.template.spec.containers || [])[0] || {}).image || '',
    age: ageOf(d.metadata.creationTimestamp),
  }));

  const services = items.filter((i) => i.kind === 'Service').map((s) => ({
    namespace: s.metadata.namespace,
    name: s.metadata.name,
    type: s.spec.type,
    clusterIP: s.spec.clusterIP,
    ports: (s.spec.ports || []).map((p) => (p.nodePort ? `${p.port}:${p.nodePort}` : String(p.port)) + '/' + p.protocol).join(', '),
  }));

  res.json({ nodes, pods, deployments, services });
});

router.get('/pods/:ns/:name/log', async (req, res) => {
  const { ns, name } = req.params;
  if (!K8S_NAME.test(ns) || !K8S_NAME.test(name)) return res.status(400).json({ error: 'nome non valido' });
  const r = await kubectl(['logs', '-n', ns, name, '--tail=200', '--all-containers=true'], 15000);
  res.json({ ok: r.ok, log: (r.ok ? r.out : r.err).slice(-60000) });
});

// ------------------------------------------------ avvio di un'app su k3s
// Le app del cluster vivono nel namespace "apps". "Avvia" porta a 1 le repliche di un deployment
// esistente; se il deployment non esiste ma c'è un manifest in ~/k3s-migrazione (NN-nome.yaml) lo applica.
const NAMESPACE = 'apps';
const MANIFEST_DIR = process.env.K3S_MANIFEST_DIR || path.join(os.homedir(), 'k3s-migrazione');

function manifestFor(name) {
  try {
    return fs.readdirSync(MANIFEST_DIR).find((f) => f.replace(/^\d+-/, '') === name + '.yaml') || null;
  } catch { return null; }
}

// Deployment del namespace apps con repliche pronte e nodi, più i manifest disponibili.
router.get('/match', async (req, res) => {
  const r = await kubectl(['get', 'deployments,pods', '-n', NAMESPACE, '-o', 'json']);
  if (!r.ok) return res.status(502).json({ error: 'kubectl non risponde: ' + r.err });
  let items;
  try { items = JSON.parse(r.out).items; } catch { return res.status(502).json({ error: 'risposta kubectl non valida' }); }
  const pods = items.filter((i) => i.kind === 'Pod');
  const deployments = items.filter((i) => i.kind === 'Deployment').map((d) => {
    const app = ((d.spec.selector || {}).matchLabels || {}).app;
    const nodes = pods.filter((p) => p.metadata.labels && p.metadata.labels.app === app && p.status.phase === 'Running' && !p.metadata.deletionTimestamp).map((p) => p.spec.nodeName);
    return { name: d.metadata.name, desired: d.spec.replicas || 0, ready: d.status.readyReplicas || 0, nodes: [...new Set(nodes)], manifest: manifestFor(d.metadata.name) };
  });
  let manifests = [];
  try { manifests = fs.readdirSync(MANIFEST_DIR).filter((f) => /^\d+-[a-z0-9-]+\.yaml$/.test(f)).map((f) => f.replace(/^\d+-/, '').replace(/\.yaml$/, '')); } catch { /* cartella assente */ }
  res.json({ deployments, manifests });
});

router.post('/start', express.json({ limit: '2kb' }), async (req, res) => {
  const name = req.body && req.body.name;
  if (typeof name !== 'string' || !K8S_NAME.test(name)) return res.status(400).json({ error: 'nome non valido' });
  const get = await kubectl(['get', 'deployment', name, '-n', NAMESPACE, '-o', 'json'], 10000);
  if (get.ok) {
    const d = JSON.parse(get.out);
    if ((d.status.readyReplicas || 0) > 0) return res.json({ ok: true, already: true, message: 'già attivo su k3s' });
    const r = await kubectl(['scale', 'deployment', name, '-n', NAMESPACE, '--replicas=1'], 15000);
    return res.status(r.ok ? 200 : 502).json({ ok: r.ok, message: r.ok ? 'repliche portate a 1' : r.err });
  }
  const file = manifestFor(name);
  if (!file) return res.status(404).json({ error: 'nessun deployment né manifest in ' + MANIFEST_DIR + ' per "' + name + '"' });
  const r = await kubectl(['apply', '-f', path.join(MANIFEST_DIR, file)], 30000);
  res.status(r.ok ? 200 : 502).json({ ok: r.ok, message: r.ok ? 'manifest applicato: ' + file : r.err });
});

module.exports = router;

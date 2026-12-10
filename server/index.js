require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');

const { httpAuth, loginHandler } = require('./auth');
const { attachTerminalServer } = require('./terminal');
const systemRoutes = require('./routes/system');
const servicesRoutes = require('./routes/services');
const filesRoutes = require('./routes/files');
const wifiRoutes = require('./routes/wifi');
const updatesRoutes = require('./routes/updates');
const powerRoutes = require('./routes/power');
const githubRoutes = require('./routes/github');
const appsRoutes = require('./routes/apps');
const tunnelRoutes = require('./routes/tunnel');
const dbRoutes = require('./routes/db');
const disksRoutes = require('./routes/disks');
const dockerRoutes = require('./routes/docker');
const piholeRoutes = require('./routes/pihole');
const rcloneRoutes = require('./routes/rclone');
const clusterRoutes = require('./routes/cluster');

if (!process.env.DASHBOARD_TOKEN) {
  console.error('DASHBOARD_TOKEN non impostato. Copia .env.example in .env e imposta un token.');
  process.exit(1);
}

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
// no-cache: il browser (e Cloudflare) rivalidano sempre, così gli aggiornamenti si vedono subito
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
}));

app.get('/', (req, res) => {
  const ver = Math.floor(require('fs').statSync(path.join(__dirname, '..', 'public', 'js', 'app.js')).mtimeMs);
  res.setHeader('Cache-Control', 'no-store');
  res.render('index', { ver });
});

app.get('/api/login', loginHandler);

app.use('/api/system', httpAuth, systemRoutes);
app.use('/api/services', httpAuth, servicesRoutes);
app.use('/api/files', httpAuth, filesRoutes);
app.use('/api/wifi', httpAuth, wifiRoutes);
app.use('/api/updates', httpAuth, updatesRoutes);
app.use('/api/power', httpAuth, powerRoutes);
app.use('/api/github', httpAuth, githubRoutes);
app.use('/api/apps', httpAuth, appsRoutes);
app.use('/api/tunnel', httpAuth, tunnelRoutes);
app.use('/api/db', httpAuth, dbRoutes);
app.use('/api/disks', httpAuth, disksRoutes);
app.use('/api/docker', httpAuth, dockerRoutes);
app.use('/api/pihole', httpAuth, piholeRoutes);
app.use('/api/rclone', httpAuth, rcloneRoutes);
app.use('/api/cluster', httpAuth, clusterRoutes);

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/terminal' });
attachTerminalServer(wss);

const PORT = process.env.PORT || 7890;
server.listen(PORT, () => {
  console.log(`Pi Dashboard in ascolto su http://0.0.0.0:${PORT}`);
  appsRoutes.startAutostartApps();
});

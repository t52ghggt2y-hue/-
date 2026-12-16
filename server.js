const express = require('express');
const http = require('http');
const path = require('path');
const { randomInt } = require('crypto');
const { WebSocketServer } = require('ws');

const app = express();
for (const file of ['index.html', 'app.js', 'style.css']) {
  app.get('/' + file, (_, res) =>
    res.sendFile(path.join(__dirname, file)));
}
app.get('/', (_, res) =>
  res.sendFile(path.join(__dirname, 'index.html')));
app.get('/health', (_, res) => res.send('ok'));

const server = http.createServer(app);
const wss = new WebSocketServer({
  server, maxPayload: 65536
});
const rooms = new Map();

function send(ws, data) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(data));
  }
}

wss.on('connection', ws => {
  ws.on('error', () => {});
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); }
    catch { return; }
    if (!m || typeof m !== 'object') return;

    if (m.type === 'ping') return;

    if (m.type === 'create' && !ws.room) {
      let code;
      do {
        code = String(randomInt(100000, 1000000));
      } while (rooms.has(code));

      rooms.set(code, {
        sender: ws, receiver: null
      });
      ws.room = code;
      ws.role = 'sender';
      send(ws, { type: 'created', code });

    } else if (m.type === 'join' && !ws.room) {
      const room = rooms.get(String(m.code));

      if (!room || room.receiver) {
        return send(ws, {
          type: 'error',
          message: 'رمز الاتصال غير صحيح أو مستخدم'
        });
      }

      room.receiver = ws;
      ws.room = String(m.code);
      ws.role = 'receiver';

      send(ws, { type: 'joined' });
      send(room.sender, { type: 'peer-joined' });

    } else if (['offer', 'answer', 'ice'].includes(m.type)) {
      const room = rooms.get(ws.room);
      if (!room) return;

      send(ws.role === 'sender'
        ? room.receiver : room.sender, m);
    }
  });

  ws.on('close', () => {
    const room = rooms.get(ws.room);
    if (!room) return;

    if (ws.role === 'sender') {
      send(room.receiver, { type: 'peer-left' });
      rooms.delete(ws.room);
    } else {
      room.receiver = null;
      send(room.sender, { type: 'peer-left' });
    }
  });
});

server.listen(process.env.PORT || 3000, '0.0.0.0');

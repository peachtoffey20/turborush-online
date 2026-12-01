const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { randomBytes } = require('crypto');

const app = express();
app.disable('x-powered-by');
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, '..', 'index.html')));
app.get('/health', (_req, res) => res.json({ ok: true, game: 'TURBO RUSH', rooms: rooms.size }));
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingInterval: 20000, pingTimeout: 30000,
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 16 * 1024
});
const rooms = new Map();
const MAX_PLAYERS = 7, MAX_TRACK = 7, MAX_CAR = 7;
const makeCode = () => randomBytes(3).toString('hex').toUpperCase();
const cleanName = v => String(v || 'Piloto').trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, 16) || 'Piloto';
const intIn = (v, max) => Math.max(0, Math.min(max, Number(v) | 0));
const num = (v, lim) => Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0;
function publicRoom(room) {
  return { code: room.code, hostId: room.hostId, started: room.started, track: room.track,
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, car: p.car, state: p.state })) };
}
function sendRoom(room) { io.to(room.code).emit('room:update', publicRoom(room)); }
function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.data.roomCode = null;
  if (!room) return;
  room.players.delete(socket.id);
  socket.leave(code);
  if (!room.players.size) rooms.delete(code);
  else {
    if (room.hostId === socket.id) room.hostId = room.players.keys().next().value;
    sendRoom(room);
    io.to(code).emit('player:left', { id: socket.id });
  }
}
function enterRoom(socket, room, name, car) {
  room.players.set(socket.id, { id: socket.id, name: cleanName(name), car: intIn(car, MAX_CAR), state: null, lastStateAt: 0 });
  socket.data.roomCode = room.code;
  socket.join(room.code);
  socket.emit('room:joined', publicRoom(room));
  sendRoom(room);
}
io.on('connection', socket => {
  socket.data.roomCode = null;
  socket.on('room:create', (data = {}, reply = () => {}) => {
    if (typeof reply !== 'function') reply = () => {};
    leaveRoom(socket);
    let code; do { code = makeCode(); } while (rooms.has(code));
    const room = { code, hostId: socket.id, started: false, track: intIn(data.track, MAX_TRACK), players: new Map(), createdAt: Date.now() };
    rooms.set(code, room);
    enterRoom(socket, room, data.name, data.car);
    reply({ ok: true, room: publicRoom(room) });
  });
  socket.on('room:join', (data = {}, reply = () => {}) => {
    if (typeof reply !== 'function') reply = () => {};
    const code = String(data.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return reply({ ok: false, error: 'Sala não encontrada.' });
    if (room.started) return reply({ ok: false, error: 'A corrida já começou.' });
    if (room.players.size >= MAX_PLAYERS) return reply({ ok: false, error: 'Sala cheia: máximo de 7 jogadores.' });
    leaveRoom(socket);
    enterRoom(socket, room, data.name, data.car);
    reply({ ok: true, room: publicRoom(room) });
  });
  socket.on('room:track', (data = {}, reply = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return reply?.({ ok: false, error: 'Você não está em uma sala.' });
    if (room.hostId !== socket.id) return reply?.({ ok: false, error: 'Somente o anfitrião escolhe o mapa.' });
    if (room.started) return reply?.({ ok: false, error: 'A corrida já começou.' });
    room.track = intIn(data.track, MAX_TRACK);
    sendRoom(room); reply?.({ ok: true, room: publicRoom(room) });
  });
  socket.on('player:car', (data = {}, reply = () => {}) => {
    const room = rooms.get(socket.data.roomCode); const p = room?.players.get(socket.id);
    if (!p) return reply?.({ ok: false, error: 'Você não está em uma sala.' });
    if (room.started) return reply?.({ ok: false, error: 'A corrida já começou.' });
    p.car = intIn(data.car, MAX_CAR);
    sendRoom(room); reply?.({ ok: true });
  });
  socket.on('race:start', (reply = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return reply?.({ ok: false, error: 'Você não está em uma sala.' });
    if (room.hostId !== socket.id) return reply?.({ ok: false, error: 'Somente o anfitrião pode iniciar.' });
    if (room.started) return reply?.({ ok: false, error: 'A corrida já começou.' });
    if (room.players.size < 1 || room.players.size > MAX_PLAYERS) return reply?.({ ok: false, error: 'Quantidade de jogadores inválida.' });
    room.started = true;
    io.to(room.code).emit('race:start', publicRoom(room));
    reply?.({ ok: true });
  });
  socket.on('player:state', state => {
    const room = rooms.get(socket.data.roomCode); const p = room?.players.get(socket.id);
    if (!room || !room.started || !p || !state || typeof state !== 'object') return;
    const now = Date.now();
    if (now - p.lastStateAt < 35) return; // cap at ~28 updates/second per client
    p.lastStateAt = now;
    p.state = {
      x: num(state.x, 5000), y: num(state.y, 500), z: num(state.z, 5000), h: num(state.h, 100),
      vx: num(state.vx, 250), vz: num(state.vz, 250), sp: num(state.sp, 250), vl: num(state.vl, 100),
      nit: num(state.nit, 100), boost: num(state.boost, 30), sup: num(state.sup, 30), spin: num(state.spin, 30), sh: num(state.sh, 30),
      dr: !!state.dr, nt: !!state.nt, idx: num(state.idx, 10000), lap: num(state.lap, 1000),
      item: String(state.item || '').slice(0, 12), ammo: intIn(state.ammo, 99), fin: !!state.fin, car: p.car
    };
    socket.to(room.code).volatile.emit('player:state', { id: socket.id, name: p.name, state: p.state });
  });
  socket.on('race:leave', () => leaveRoom(socket));
  socket.on('disconnect', () => leaveRoom(socket));
});
const port = process.env.PORT || 3000;
server.listen(port, '0.0.0.0', () => console.log(`TURBO RUSH multiplayer listening on ${port}`));

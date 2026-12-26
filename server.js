const DATA_FILE = path.join(DATA_DIR, 'board.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

let board = fs.existsSync(DATA_FILE)
  ? JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
  : { revision: 0, objects: [] };
const clients = new Set();

function sendJSON(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
function save() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(board), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}
function broadcast(message) {
  const chunk = `data: ${JSON.stringify(message)}\n\n`;
  for (const client of clients) client.write(chunk);
}
function changed(event) {
  board.revision++;
  save();
  broadcast({ ...event, revision: board.revision });
}
function validPoint(p) {
  return p && Number.isFinite(p.x) && Number.isFinite(p.y)
    && Math.abs(p.x) < 1e7 && Math.abs(p.y) < 1e7;
}
function validObject(o) {
  if (!o || typeof o !== 'object') return false;
  if (o.kind === 'stroke') {
    return ['pen', 'line'].includes(o.tool)
      && Array.isArray(o.points) && o.points.length >= 1
      && o.points.length <= 12000 && o.points.every(validPoint);
  }
  if (o.kind === 'image') {
    return typeof o.src === 'string'
      && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(o.src)
      && o.src.length <= 9_000_000
      && validPoint(o) && Number.isFinite(o.width) && Number.isFinite(o.height)
      && o.width > 0 && o.height > 0 && o.width <= 10000 && o.height <= 10000;
  }
  return false;
}
async function readJSON(req) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 10_000_000) throw new Error('Слишком большой файл (максимум около 6 МБ на изображение)');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  try {
    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
      return;
    }
    if (req.method === 'GET' && pathname === '/api/state') {
      return sendJSON(res, 200, board);
    }
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write(': connected\n\n');
      clients.add(res);
      broadcast({ type: 'presence', online: clients.size });
      const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 20000);
      req.on('close', () => {
        clearInterval(heartbeat);
        clients.delete(res);
        broadcast({ type: 'presence', online: clients.size });
      });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/objects') {
      const input = await readJSON(req);
      if (!validObject(input)) return sendJSON(res, 400, { error: 'Неверные данные объекта' });
      if (board.objects.length >= 10000) return sendJSON(res, 507, { error: 'Доска переполнена' });
      const object = input.kind === 'stroke'
        ? { id: randomUUID(), kind: 'stroke', tool: input.tool, points: input.points }
        : { id: randomUUID(), kind: 'image', src: input.src,
            x: input.x, y: input.y, width: input.width, height: input.height };
      board.objects.push(object);
      changed({ type: 'add', object });
      return sendJSON(res, 201, object);
    }
    const move = pathname.match(/^\/api\/objects\/([a-f0-9-]+)\/move$/);
    if (req.method === 'POST' && move) {
      const pos = await readJSON(req);
      if (!validPoint(pos)) return sendJSON(res, 400, { error: 'Некорректные координаты' });
      const object = board.objects.find(o => o.id === move[1]);
      if (!object || object.kind !== 'image') return sendJSON(res, 404, { error: 'Изображение не найдено' });
      object.x = pos.x;
      object.y = pos.y;
      changed({ type: 'move', id: object.id, x: object.x, y: object.y });
      return sendJSON(res, 200, { ok: true });
    }
    const remove = pathname.match(/^\/api\/objects\/([a-f0-9-]+)$/);
    if (req.method === 'DELETE' && remove) {
      const index = board.objects.findIndex(o => o.id === remove[1]);
      if (index < 0) return sendJSON(res, 404, { error: 'Объект не найден' });
      board.objects.splice(index, 1);
      changed({ type: 'delete', id: remove[1] });
      return sendJSON(res, 200, { ok: true });
    }
    return sendJSON(res, 404, { error: 'Не найдено' });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) sendJSON(res, 400, { error: error.message || 'Ошибка сервера' });
  }
});
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Тетрадь запущена: http://localhost:${PORT}`);
});

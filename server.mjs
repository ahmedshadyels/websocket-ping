import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const port = Number(process.env.PORT ?? 8080);
const maxConnections = Number(process.env.MAX_CONNECTIONS ?? 1024);
const allowedOrigins = new Set((process.env.ALLOWED_ORIGINS ?? '*').split(',').map(origin => origin.trim()));

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error('PORT must be an integer from 0 to 65535');
}
if (!Number.isSafeInteger(maxConnections) || maxConnections < 1) {
  throw new Error('MAX_CONNECTIONS must be a positive integer');
}

const httpHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Timing-Allow-Origin': '*',
  'Cache-Control': 'no-store',
};

const server = createServer({ headersTimeout: 5000, requestTimeout: 5000, connectionsCheckingInterval: 1000 }, (request, response) => {
  const path = request.url.split('?', 1)[0];

  if (path === '/ws') {
    response.writeHead(426, { ...httpHeaders, Upgrade: 'websocket' }).end();
    return;
  }

  if (path !== '/' && path !== '/ping' && path !== '/healthz') {
    response.writeHead(404, httpHeaders).end();
    return;
  }

  const methods = 'GET, HEAD, OPTIONS';
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      ...httpHeaders,
      'Access-Control-Allow-Methods': methods,
      'Access-Control-Allow-Headers': '*',
    }).end();
    return;
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { ...httpHeaders, Allow: methods }).end();
    return;
  }

  if (path === '/healthz') {
    response.writeHead(200, { ...httpHeaders, 'Content-Type': 'text/plain; charset=utf-8' }).end('ok\n');
    return;
  }

  response.writeHead(200, {
    ...httpHeaders,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': '0',
  }).end();
});

const websockets = new WebSocketServer({
  noServer: true,
  maxPayload: 16,
  maxFragments: 8,
  perMessageDeflate: false,
});

function rejectUpgrade(socket, status) {
  socket.on('error', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

server.on('upgrade', (request, socket, head) => {
  if (request.url.split('?', 1)[0] !== '/ws') {
    rejectUpgrade(socket, '404 Not Found');
    return;
  }
  if (!allowedOrigins.has('*') && !allowedOrigins.has(request.headers.origin)) {
    rejectUpgrade(socket, '403 Forbidden');
    return;
  }
  if (websockets.clients.size >= maxConnections) {
    rejectUpgrade(socket, '503 Service Unavailable');
    return;
  }

  websockets.handleUpgrade(request, socket, head, client => {
    websockets.emit('connection', client);
  });
});

websockets.on('connection', socket => {
  const lifetime = setTimeout(() => socket.terminate(), 30_000);
  let probes = 0;
  socket.once('close', () => clearTimeout(lifetime));
  socket.on('error', () => {
    // ws handles protocol errors and sends the corresponding close frame.
  });
  socket.on('message', (message, isBinary) => {
    if (isBinary || message.toString() !== 'ping') {
      socket.close(1008, 'Expected text ping');
      return;
    }
    if (++probes > 100) {
      socket.close(1008, 'Probe limit reached');
      return;
    }
    socket.send('pong');
  });
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Latency server listening on port ${server.address().port}`);
});

function shutdown() {
  server.close();
  for (const socket of websockets.clients) socket.close(1001, 'Server shutting down');
  websockets.close();
  setTimeout(() => {
    for (const socket of websockets.clients) socket.terminate();
    server.closeAllConnections();
  }, 3000).unref();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

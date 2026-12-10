function measureWebSocket(url, sampleCount, timeoutMs) {
  const started = performance.now();
  const socket = new WebSocket(url);
  const samplesMs = [];
  let connectMs;
  let sentAt;
  let timer;

  return new Promise((resolve, reject) => {
    function setDeadline(step) {
      clearTimeout(timer);
      timer = setTimeout(() => reject(new Error(`WebSocket ${step} timed out`)), timeoutMs);
    }

    function sendPing() {
      setDeadline('probe');
      sentAt = performance.now();
      socket.send('ping');
    }

    setDeadline('connection');
    socket.onopen = () => {
      connectMs = performance.now() - started;
      sendPing();
    };
    socket.onmessage = event => {
      if (event.data !== 'pong') {
        reject(new Error('Expected a WebSocket pong'));
        return;
      }

      samplesMs.push(performance.now() - sentAt);
      if (samplesMs.length === sampleCount) resolve({ transport: 'websocket', connectMs, samplesMs });
      else sendPing();
    };
    socket.onerror = () => reject(new Error('WebSocket connection failed'));
    socket.onclose = () => reject(new Error('WebSocket closed before the test finished'));
  }).finally(() => {
    clearTimeout(timer);
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
  });
}

async function measureHttp(url, sampleCount, timeoutMs) {
  async function probe() {
    const started = performance.now();
    const response = await fetch(url, {
      cache: 'no-store',
      credentials: 'omit',
      mode: 'cors',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`HTTP latency endpoint returned ${response.status}`);
    await response.arrayBuffer();
    return performance.now() - started;
  }

  await probe(); // Warm up the HTTP connection before collecting samples.
  const samplesMs = [];
  for (let i = 0; i < sampleCount; i++) samplesMs.push(await probe());
  return { transport: 'http', connectMs: null, samplesMs };
}

export async function measureLatency({ websocketUrl, httpUrl, samples = 5, timeoutMs = 3000 }) {
  if (!Number.isInteger(samples) || samples < 1 || samples > 20) {
    throw new RangeError('samples must be an integer from 1 to 20');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new RangeError('timeoutMs must be an integer from 1 to 30000');
  }

  let result;
  try {
    result = await measureWebSocket(websocketUrl, samples, timeoutMs);
  } catch (websocketError) {
    if (!httpUrl) throw websocketError;
    try {
      result = await measureHttp(httpUrl, samples, timeoutMs);
    } catch (httpError) {
      throw new AggregateError([websocketError, httpError], 'Both latency checks failed');
    }
  }

  const sorted = [...result.samplesMs].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const medianMs = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { ...result, medianMs };
}

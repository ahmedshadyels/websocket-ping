# WebSocket latency server

Run the Docker Compose stack in each region you want to measure. The user's browser connects to a regional hostname and measures how long each `ping` takes to return.

| Endpoint | Response |
| --- | --- |
| `GET /ws` with a WebSocket upgrade | Send the text `ping` and receive the text `pong` on the same connection |
| `GET /ping` or `GET /` | `200 OK`, an empty body, `Access-Control-Allow-Origin: *`, and `Cache-Control: no-store` |
| `GET /healthz` | `200 OK` with `ok` for health checks |

The HTTP fallback also answers `HEAD` and CORS `OPTIONS` requests. Fetch it without credentials. Each WebSocket accepts up to 100 text probes and stays open for up to 30 seconds.

## Install with HTTPS

On a Linux host with Git, Docker Engine, and Docker Compose, point each hostname's DNS records to the server and make TCP ports 80 and 443 reachable from the internet. Those ports must be available to Docker on the host. For the private repository, configure a GitHub SSH key with read access on the server. [Docker Compose installation](https://docs.docker.com/compose/install/) · [GitHub deploy keys](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys)

Replace the example hostnames and run this one line from the directory where you want the project installed.

```sh
git clone git@github.com:ahmedshadyels/websocket-ping.git && cd websocket-ping && printf '%s\n' 'PING_DOMAINS="ping-lon.example.com ping-uk.example.net"' > .env && docker compose up -d --build --wait
```

Caddy listens on the host's public interfaces, obtains and renews certificates automatically, and redirects HTTP requests for configured hostnames to HTTPS. The `caddy_data` volume preserves certificates and keys across container restarts and replacements. Keep it when updating or restarting the stack. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https) · [Caddy Docker image](https://hub.docker.com/_/caddy)

Once Caddy has issued the certificates, `curl -i https://ping-lon.example.com/ping` should return `200 OK` with an empty body and `Access-Control-Allow-Origin: *`. Check issuance with `docker compose logs caddy`.

## Add or change domains

Point each new hostname at this server, then update the space-separated `PING_DOMAINS` value in `.env` and run `docker compose up -d --wait`. Every listed hostname serves the same `/ws`, `/ping`, `/`, and `/healthz` endpoints. For multiple regions, point each region's hostname at its own server. Configure any proxy or CDN in the path to bypass caching for `/ping` and `/`.

With `PING_DOMAINS` empty, the service is available at `http://SERVER_IP/ping` and `ws://SERVER_IP/ws`. Use hostnames with HTTPS for an HTTPS website. [WebSocket browser guidance](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API/Writing_WebSocket_client_applications) · [Mixed content](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Mixed_content)

`MAX_CONNECTIONS` defaults to 1024 concurrent WebSockets. `ALLOWED_ORIGINS` defaults to `*` and accepts a comma-separated list of exact website origins to restrict WebSocket connections. The HTTP fallback still allows every origin.

## Connect your website

Copy `latency-client.mjs` into your website and import it from a module. If your website sets a Content Security Policy, add the regional `wss://` and `https://` origins to its `connect-src` directive. [Browser `connect-src` reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/connect-src)

```js
import { measureLatency } from './latency-client.mjs';

const latency = await measureLatency({
  websocketUrl: 'wss://ping-lon.example.com/ws',
  httpUrl: 'https://ping-lon.example.com/ping',
});

console.log(latency.transport, latency.medianMs);
```

The helper takes five samples by default and returns `transport`, `samplesMs`, `medianMs`, and `connectMs`. WebSocket samples measure the round trip after the connection opens, and `connectMs` measures connection setup separately. If a WebSocket connection or probe fails, the helper starts over using HTTP, sends a warm-up request, and then times the empty HTTP responses. Display the transport alongside the result because HTTP samples include request and response processing. Handle a rejected promise by marking that region unavailable.

## Local development

```sh
npm ci
npm test
npm start
```

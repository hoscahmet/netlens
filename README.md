# netlens

[![npm](https://img.shields.io/npm/v/netlens-devtools)](https://www.npmjs.com/package/netlens-devtools) [![GitHub](https://img.shields.io/badge/GitHub-hoscahmet%2Fnetlens-181717?logo=github)](https://github.com/hoscahmet/netlens)

Live network inspector for **React Native, Expo, web and Node**. It captures every `fetch` / `XMLHttpRequest` your app makes and streams it to a browser UI that flags the problems for you:

- **Duplicates**: the same method + URL + body sent again within 2 s (double `useEffect`, re-render, missing cache)
- **N+1 bursts**: 5+ calls to one endpoint with different ids within 1 s (a list fetching item by item)
- **Slow** (>1 s) and **very slow** (>3 s) responses, **4xx / 5xx**, network failures, responses over 1 MB, plain `http`
- **Canceled** requests (AbortController, long-polls closing) are shown in grey and never counted as errors or slow
- **Endpoints** view: calls, errors, duplicates, avg and p95 per endpoint (`/users/42` and `/users/43` group as `/users/:id`)
- **Screens** view: which screen triggered which requests, with errors, duplicates and slow calls per screen (see [Screen tracking](#screen-tracking))
- **Hosts** bar: hide third-party hosts (Google, analytics) with one click, or Alt-click to see only one; remembered between sessions
- **Graph** view: app → screen → endpoint (or app → host → endpoint), colored by health; hover a screen to light up exactly what it calls; a dot flies out for each request and back for each response
- **Claude / MCP**: let an AI assistant read the capture and find problems for you (see [Use with Claude](#use-with-claude-mcp))
- Request / response bodies (collapsible JSON, expand by level), headers, timing, **Copy as cURL**
- Keyboard: `/` search, `↑` `↓` move, `Esc` close

## Install

```bash
npm i -D netlens-devtools
```

## Use

1. Start the UI (opens in your browser):

```bash
npx netlens
```

2. Connect your app as early as possible, before any request is made.

**Expo / React Native** (top of `index.js` or the root `_layout.tsx`):

```ts
import Constants from 'expo-constants';

if (__DEV__) {
  const host = Constants.expoConfig?.hostUri?.split(':')[0] ?? 'localhost';
  require('netlens-devtools').connect({ host });
}
```

Without Expo, pass `host` yourself: `localhost` on the iOS simulator, `10.0.2.2` on the Android emulator, your computer's LAN IP on a real device, which also needs `npx netlens --lan` (see [Security](#security)). On Android, `adb reverse tcp:8098 tcp:8098` lets a USB phone keep `localhost` without `--lan`.

**Web**

```ts
if (import.meta.env.DEV) import('netlens-devtools').then((m) => m.connect());
```

**Node 22+** (Node 18–21: install `ws` and set `globalThis.WebSocket = (await import('ws')).WebSocket` first)

```ts
import { connect } from 'netlens-devtools';
connect({ name: 'api-worker' });
```

## Screen tracking

Call `setScreen(name)` when the route changes; every request started after that is tagged with it.

**Expo Router**: render this once, high in the root layout (above the screens):

```tsx
import { useSegments } from 'expo-router';
import { setScreen } from 'netlens-devtools';

export function NetlensScreen() {
  const segments = useSegments() as string[];
  // during render, not in an effect: effects run child-first, so the new screen's requests would start before it
  setScreen(segments.filter((s) => !s.startsWith('(')).join('/') || 'home');
  return null;
}
// in app/_layout.tsx: {__DEV__ && <NetlensScreen />}
```

**React Navigation**: `onStateChange={() => setScreen(navigationRef.getCurrentRoute()?.name)}` on the `NavigationContainer`.

## Use with Claude (MCP)

`netlens mcp` is an MCP server that reads the running inspector, so you can ask Claude things like *"which screen sends duplicate requests?"* or *"why is the wallet slow?"*.

Claude Code:

```bash
claude mcp add netlens -- npx -y netlens-devtools mcp
```

Claude Desktop / other clients (`claude_desktop_config.json`):

```json
{ "mcpServers": { "netlens": { "command": "npx", "args": ["-y", "netlens-devtools", "mcp"] } } }
```

Keep `npx netlens` running while you use the app. Tools: `netlens_summary` (stats, issues, endpoints, screens), `netlens_requests` (filter by problem, host, screen, text), `netlens_request` (one request in full). Authorization, cookie and API-key headers are redacted before they reach the model; bodies are not, so don't use it with production data you can't share. Different port: add `--port 9000` after `mcp`.

## Options

| option | default | |
|---|---|---|
| `host` | `'localhost'` | machine running `npx netlens` |
| `port` | `8098` | also `npx netlens --port 9000` |
| `name` | auto | label in the UI when several apps connect |
| `maxBodySize` | `200000` | longer bodies are truncated |
| `ignore` | `[]` | strings or RegExps; matching URLs are not captured |

`connect()` returns a function that restores the original `fetch` / `XMLHttpRequest`.

CLI: `npx netlens [--port 8098] [--no-open] [--lan]` · `npx netlens mcp [--port 8098]`

The server also serves the raw capture as JSON at `http://localhost:8098/api/requests`.

## Try it without an app

```bash
npx netlens
npm run demo   # in this repo: a fake API with duplicates, N+1, slow and failing calls
```

## How it works

`src/client.js` patches `XMLHttpRequest` and `fetch` (React Native's `fetch` is built on XHR, so only XHR is patched there) and sends events over a WebSocket to `src/server.js`, which keeps the last 5000 requests and pushes them to the UI (`ui/index.html`, no build step). The detection rules live in `src/analyze.js` (`RULES`), tested with `npm test`.

## Security

Captured traffic contains auth tokens and personal data, so the server is locked down by default:

- Only **this computer** can connect: simulators and emulators work, other devices on your network are refused. `--lan` lifts this for testing on a real phone; use it only on a network you trust.
- Other **websites** open in your browser can't read the capture: the UI socket only accepts netlens's own page (Origin check), and requests with a foreign `Host` header are refused (DNS rebinding).
- Messages over 8 MB are refused.
- `netlens mcp` redacts `authorization`, `cookie` and API-key headers; bodies are passed as-is.

Use netlens in development only; keep `connect()` behind `__DEV__`.

## Limits

- Only the global `fetch` and `XMLHttpRequest` are captured. A `fetch` imported directly (`import { fetch } from 'expo/fetch'`) and native SDKs (Crashlytics, native Firebase, image loading) are not. The Firebase JS SDK is captured.
- Binary response bodies are shown as their content type only.
- Use only in development: bodies and headers (including auth tokens) are sent to the netlens server in plain text.

## Contributing

Issues and pull requests are welcome at [github.com/hoscahmet/netlens](https://github.com/hoscahmet/netlens).

## License

MIT

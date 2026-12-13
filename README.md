# netlens

[![npm](https://img.shields.io/npm/v/netlens-devtools)](https://www.npmjs.com/package/netlens-devtools) [![GitHub](https://img.shields.io/badge/GitHub-hoscahmet%2Fnetlens-181717?logo=github)](https://github.com/hoscahmet/netlens)

Live network inspector for **React Native, Expo, web and Node**. It captures every `fetch` / `XMLHttpRequest` your app makes and streams it to a browser UI that flags the problems for you:

- **Duplicates**: the same method + URL + body sent again within 2 s (double `useEffect`, re-render, missing cache)
- **N+1 bursts**: 5+ calls to one endpoint with different ids within 1 s (a list fetching item by item)
- **Slow** (>1 s) and **very slow** (>3 s) responses, **4xx / 5xx**, network failures, responses over 1 MB, plain `http`
- **Endpoints** view: calls, errors, duplicates, avg and p95 per endpoint (`/users/42` and `/users/43` group as `/users/:id`)
- **Graph** view: app → host → endpoint, colored by health, with a dot flying out for each request and back for each response
- Request / response bodies (pretty JSON), headers, timing, **Copy as cURL**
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

Without Expo, pass `host` yourself: `localhost` on the iOS simulator, `10.0.2.2` on the Android emulator, your computer's LAN IP (printed by `npx netlens`) on a real device. Or run `adb reverse tcp:8098 tcp:8098` and keep `localhost`.

**Web**

```ts
if (import.meta.env.DEV) import('netlens-devtools').then((m) => m.connect());
```

**Node 22+** (Node 18–21: install `ws` and set `globalThis.WebSocket = (await import('ws')).WebSocket` first)

```ts
import { connect } from 'netlens-devtools';
connect({ name: 'api-worker' });
```

## Options

| option | default | |
|---|---|---|
| `host` | `'localhost'` | machine running `npx netlens` |
| `port` | `8098` | also `npx netlens --port 9000` |
| `name` | auto | label in the UI when several apps connect |
| `maxBodySize` | `200000` | longer bodies are truncated |
| `ignore` | `[]` | strings or RegExps; matching URLs are not captured |

`connect()` returns a function that restores the original `fetch` / `XMLHttpRequest`.

CLI: `npx netlens [--port 8098] [--no-open]`

## Try it without an app

```bash
npx netlens
npm run demo   # in this repo: a fake API with duplicates, N+1, slow and failing calls
```

## How it works

`src/client.js` patches `XMLHttpRequest` and `fetch` (React Native's `fetch` is built on XHR, so only XHR is patched there) and sends events over a WebSocket to `bin/netlens.js`, which keeps the last 5000 requests and pushes them to the UI (`ui/index.html`, no build step). The detection rules live in `src/analyze.js` (`RULES`), tested with `npm test`.

## Limits

- Only the global `fetch` and `XMLHttpRequest` are captured. A `fetch` imported directly (`import { fetch } from 'expo/fetch'`) and native SDKs (Crashlytics, native Firebase, image loading) are not. The Firebase JS SDK is captured.
- Binary response bodies are shown as their content type only.
- Use only in development: bodies and headers (including auth tokens) are sent to the netlens server in plain text.

## Contributing

Issues and pull requests are welcome at [github.com/hoscahmet/netlens](https://github.com/hoscahmet/netlens).

## License

MIT

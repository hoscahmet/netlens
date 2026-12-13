export interface ConnectOptions {
  /** Machine running `npx netlens`. Android emulator: '10.0.2.2'. Physical device: your computer's LAN IP. Default 'localhost'. */
  host?: string;
  /** Default 8098. */
  port?: number;
  /** Shown in the UI when several apps are connected. */
  name?: string;
  /** Bodies longer than this many characters are truncated. Default 200000. */
  maxBodySize?: number;
  /** URLs containing a string, or matching a RegExp, are not captured. */
  ignore?: (string | RegExp)[];
}
/** Starts capturing fetch / XMLHttpRequest. Returns a function that restores the originals. */
export function connect(options?: ConnectOptions): () => void;
/** Tags every request started from now on with this screen/route name. Call it on navigation, before the new screen's effects run. */
export function setScreen(name: string | null | undefined): void;
declare const _default: { connect: typeof connect; setScreen: typeof setScreen };
export default _default;

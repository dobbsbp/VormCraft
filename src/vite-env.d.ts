/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** VormCraft's Google client for signing in with a phone (TVs and devices without a keyboard). */
  readonly VITE_GOOGLE_DEVICE_CLIENT_ID?: string;
  readonly VITE_GOOGLE_DEVICE_CLIENT_SECRET?: string;
}

/** The app's version from package.json (set by Vite). */
declare const __APP_VERSION__: string;

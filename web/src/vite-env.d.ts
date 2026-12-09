/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_MOCK?: string;
  /** e2e build against a real service: exposes window.__amemoMap (never set in releases). */
  readonly VITE_E2E_HANDLE?: string;
}

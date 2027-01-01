/// <reference types="electron-vite/node" />
/** Sign-in client ids, given by the build environment (MAIN_VITE_... variables). None is kept in the repository. */
interface ImportMetaEnv {
  readonly MAIN_VITE_GOOGLE_CLIENT_ID?: string;
  readonly MAIN_VITE_GOOGLE_CLIENT_SECRET?: string;
  readonly MAIN_VITE_MICROSOFT_CLIENT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

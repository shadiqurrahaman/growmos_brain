import type { GrowmosApi } from "@growmos/shared";

declare global {
  interface Window {
    growmos: GrowmosApi;
  }
}

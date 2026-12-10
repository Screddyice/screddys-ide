import { useSyncExternalStore } from "react";

const KEY = "screddys-ide:banners-silent";
const CHANGE = "screddys-ide:banners-silent-change";

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE, onChange);
  };
}

export function setBannersSilent(silent: boolean) {
  try {
    if (silent) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: silent mode cannot be remembered.
  }
  window.dispatchEvent(new Event(CHANGE));
}

/** Silent mode hides the floating due banner and the Mission Control card. */
export function useBannersSilent(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}

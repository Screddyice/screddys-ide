import { toastManager } from "../components/ui/toast";

let navigate: (() => Promise<void>) | undefined;
let ready = false;
const waiting = new Set<(ok: boolean) => void>();
let queue = Promise.resolve();

export function configureDiaLinks(show: () => Promise<void>) {
  navigate = show;
}

export function setDiaReady(value: boolean, failed = false) {
  ready = value;
  if (value || failed) {
    for (const resolve of waiting) resolve(value);
    waiting.clear();
  }
}

// Keep destinations out of route history. A cold launch must wait for the dedicated window.
export function openDiaLink(raw: string): boolean {
  const open = window.desktopBridge?.openInDia;
  const show = navigate;
  if (!open || !show || !window.desktopBridge?.diaPane || !/^https?:\/\//i.test(raw)) return false;
  const url = URL.parse(raw);
  if (!url || url.username || url.password || /[\u0000-\u001f\u007f]/.test(raw)) return false;
  const fail = () => {
    toastManager.add({ type: "error", title: "Couldn’t open this link in Dia" });
  };
  queue = queue
    .then(async () => {
      await show();
      if (!ready) {
        const available = await new Promise<boolean>((resolve) => {
          const finish = (ok: boolean) => {
            window.clearTimeout(timeout);
            waiting.delete(finish);
            resolve(ok);
          };
          const timeout = window.setTimeout(() => finish(false), 15000);
          waiting.add(finish);
        });
        if (!available) return fail();
      }
      if (!(await open(url.href))) fail();
    })
    .catch(fail);
  return true;
}

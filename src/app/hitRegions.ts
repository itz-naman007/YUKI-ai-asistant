// Tells the native side which parts of the transparent window should catch the mouse:
// the character's silhouette (head, hair, body boxes) plus any visible panel marked data-hit.
// Everything else passes clicks through to the apps behind Yuki.
import { useEffect } from "react";
import { api } from "../lib/ipc";
import { useStore } from "./store";

const PAD = 4;

function collect(): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  const push = (r: DOMRect, pad = PAD) => {
    if (r.width > 0 && r.height > 0) out.push([r.left - pad, r.top - pad, r.width + pad * 2, r.height + pad * 2]);
  };
  // modal dialogs cover the whole window
  if (document.querySelector("[data-modal]")) {
    out.push([0, 0, window.innerWidth, window.innerHeight]);
    return out;
  }
  for (const part of ["head", "body", "hairBack"]) {
    const el = document.querySelector(`[data-part="${part}"]`);
    if (el) {
      const r = el.getBoundingClientRect();
      // the long back hair is wide at the bottom; only its upper two thirds are worth grabbing
      push(part === "hairBack" ? new DOMRect(r.left + r.width * 0.12, r.top, r.width * 0.76, r.height * 0.66) : r);
    }
  }
  document.querySelectorAll("[data-avatar-hit], canvas").forEach((el) => push(el.getBoundingClientRect()));
  document.querySelectorAll("[data-hit]").forEach((el) => push(el.getBoundingClientRect(), 2));
  return out;
}

let pending = 0;
let lastJson = "";
export function syncHitRegions() {
  if (pending) return;
  pending = window.setTimeout(() => {
    pending = 0;
    const regions = collect();
    const json = JSON.stringify(regions.map((r) => r.map(Math.round)));
    if (json !== lastJson) {
      lastJson = json;
      void api.setHitRegions(regions).catch(() => {});
    }
  }, 120);
}

export function useHitRegions() {
  useEffect(() => {
    syncHitRegions();
    const unsub = useStore.subscribe(syncHitRegions);
    const ro = new ResizeObserver(syncHitRegions);
    ro.observe(document.body);
    window.addEventListener("resize", syncHitRegions);
    // panels animate in; re-sync shortly after any change, and every few seconds as a safety net
    const iv = window.setInterval(syncHitRegions, 3000);
    return () => {
      unsub();
      ro.disconnect();
      window.removeEventListener("resize", syncHitRegions);
      clearInterval(iv);
    };
  }, []);
}

import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./app/App";
import { init } from "./brain/assistant";
import { inTauri, api } from "./lib/ipc";
import * as assistant from "./brain/assistant";
import { useStore } from "./app/store";
import { speaker } from "./voice/speaker";

// Dev-only hook for automated UI checks over the DevTools protocol.
if (import.meta.env.DEV) Object.assign(window, { __yuki: { store: useStore, assistant, api, speaker } });

const root = createRoot(document.getElementById("root")!);
root.render(<App />);

if (inTauri) {
  init().catch((e) => {
    console.error(e);
    root.render(<div className="shell grid h-full place-items-center rounded-[18px] p-6 text-center text-sm text-rose">Yuki failed to start: {String(e)}</div>);
  });
} else {
  root.render(<div className="shell grid h-full place-items-center p-6 text-center text-sm text-muted">Open Yuki through the desktop app (npm run tauri dev).</div>);
}

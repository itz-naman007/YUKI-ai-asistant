import { memo, useMemo } from "react";
import { Marked, Renderer } from "marked";
import DOMPurify from "dompurify";
import { api } from "../lib/ipc";
import { requestTyping } from "../brain/assistant";
import { useStore } from "../app/store";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function render(md: string): { html: string; codes: string[] } {
  const codes: string[] = [];
  const renderer = new Renderer();
  renderer.code = ({ text, lang }) => {
    const i = codes.push(text) - 1;
    return `<div class="code"><div class="code-bar"><span>${esc(lang || "code")}</span><button data-act="copy" data-i="${i}">Copy</button><button data-act="type" data-i="${i}">Type</button></div><pre><code>${esc(text)}</code></pre></div>`;
  };
  renderer.link = ({ text }) => `<span class="underline decoration-dotted">${text}</span>`; // no navigation from the assistant
  renderer.image = ({ text }) => esc(text || "");
  const m = new Marked({ renderer, gfm: true, breaks: true, async: false });
  const html = DOMPurify.sanitize(m.parse(md) as string, { ADD_ATTR: ["data-act", "data-i"] });
  return { html, codes };
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const { html, codes } = useMemo(() => render(text), [text]);
  const onClick = async (e: React.MouseEvent) => {
    const b = (e.target as HTMLElement).closest("button[data-act]") as HTMLElement | null;
    if (!b) return;
    const code = codes[Number(b.dataset.i)];
    if (b.dataset.act === "copy") {
      await api.clipboardCopy(code);
      useStore.getState().showToast("Code copied.");
    } else void requestTyping(code, "Type this code?");
  };
  return <div className="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
});

import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useStore } from "../app/store";
import { api, type Card, type Material, type UsageRow } from "../lib/ipc";
import { handleInput } from "../brain/assistant";
import { Icon } from "./icons";

function Flashcards() {
  const [due, setDue] = useState<Card[]>([]);
  const [all, setAll] = useState<Card[]>([]);
  const [flipped, setFlipped] = useState(false);
  const [done, setDone] = useState(0);
  const load = useCallback(async () => {
    setDue(await api.cardsDue(50));
    setAll(await api.cardsAll());
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const card = due[0];
  const answer = async (correct: boolean) => {
    if (!card) return;
    await api.cardReview(card.id, correct);
    setFlipped(false);
    setDone((d) => d + 1);
    setDue((d) => (correct ? d.slice(1) : [...d.slice(1), d[0]]));
  };
  return (
    <section className="rounded-2xl p-4 glass">
      <div className="mb-3 flex items-center gap-2">
        <h3 className="text-sm font-semibold">Flashcards</h3>
        <span className="text-xs text-muted">
          {due.length} due · {all.length} total{done ? ` · ${done} reviewed` : ""}
        </span>
        <span className="flex-1" />
        <button className="btn !py-1 text-xs" onClick={() => handleInput("make flashcards from my screen", "text")} title="Generates cards from the shared screen">
          <Icon name="sparkle" size={13} /> From screen
        </button>
      </div>
      {card ? (
        <div>
          <button
            className="grid min-h-36 w-full place-items-center rounded-xl bg-black/25 p-5 text-center text-[15px] leading-relaxed ring-1 ring-line transition hover:ring-violet/50"
            onClick={() => setFlipped((f) => !f)}
          >
            <div>
              <div className="mb-2 text-[11px] uppercase tracking-wider text-faint">
                {flipped ? "Answer" : "Question"} · {card.deck} · box {card.box}
              </div>
              <div className="select-text">{flipped ? card.back : card.front}</div>
              {!flipped && <div className="mt-3 text-[11px] text-faint">Click to reveal</div>}
            </div>
          </button>
          {flipped && (
            <div className="mt-3 flex justify-center gap-2">
              <button className="btn btn-danger" onClick={() => answer(false)}>
                Didn't know
              </button>
              <button className="btn btn-primary" onClick={() => answer(true)}>
                <Icon name="check" size={14} /> Knew it
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl bg-black/20 p-5 text-center text-xs leading-relaxed text-muted">
          {all.length ? "Nothing due — great job! Cards come back on a 1/3/7/14-day schedule." : "No cards yet. Ask: “make flashcards about the water cycle”."}
        </div>
      )}
      {all.length > 0 && (
        <details className="mt-3 text-xs">
          <summary className="cursor-pointer text-muted">All cards</summary>
          <div className="scroll mt-2 max-h-48">
            {all.map((c) => (
              <div key={c.id} className="flex items-center gap-2 border-b border-line py-1.5">
                <span className="flex-1 truncate">{c.front}</span>
                <span className="text-faint">{c.deck}</span>
                <button
                  className="icon-btn !h-6 !w-6"
                  title="Delete card"
                  onClick={async () => {
                    await api.cardDelete(c.id);
                    void load();
                  }}
                >
                  <Icon name="trash" size={12} />
                </button>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function Materials() {
  const [list, setList] = useState<Material[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api.materialsList().then(setList);
  useEffect(() => {
    void load();
  }, []);
  const add = async () => {
    const p = await open({
      multiple: true,
      filters: [{ name: "Notes, PDFs, code", extensions: ["pdf", "txt", "md", "py", "js", "ts", "java", "c", "cpp", "cs", "html", "css", "json", "tex", "ipynb"] }],
    });
    const paths = Array.isArray(p) ? p : p ? [p] : [];
    if (!paths.length) return;
    setBusy(true);
    try {
      useStore.getState().showToast((await api.materialsImport(paths)).join(" · "));
    } catch (e) {
      useStore.getState().showToast(`Import failed: ${e}`);
    }
    setBusy(false);
    void load();
  };
  return (
    <section className="rounded-2xl p-4 glass">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-sm font-semibold">Study materials</h3>
        <span className="text-xs text-muted">searched locally, used as context</span>
        <span className="flex-1" />
        <button className="btn !py-1 text-xs" disabled={busy} onClick={add}>
          <Icon name="plus" size={13} /> {busy ? "Indexing…" : "Add files"}
        </button>
      </div>
      <form
        className="mb-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) void handleInput(`search my notes for ${q.trim()}`, "text");
          setQ("");
        }}
      >
        <input className="flex-1" placeholder="Search notes (no AI needed)…" value={q} onChange={(e) => setQ(e.target.value)} />
      </form>
      {list.length === 0 && <div className="text-xs text-muted">Add PDFs, notes or code. When you ask a question, the best-matching excerpts are attached automatically.</div>}
      {list.map((m) => (
        <div key={m.id} className="flex items-center gap-2 border-b border-line py-1.5 text-xs">
          <Icon name="book" size={14} className="text-muted" />
          <span className="flex-1 truncate">{m.name}</span>
          <span className="text-faint">{m.chunks} sections</span>
          <button className="icon-btn !h-6 !w-6" title="Remove" onClick={() => api.materialsRemove(m.id).then(load)}>
            <Icon name="trash" size={12} />
          </button>
        </div>
      ))}
    </section>
  );
}

function QuickActions() {
  const lecture = useStore((s) => s.lecture.on);
  const shared = useStore((s) => !!s.screen.source);
  const acts: [string, string][] = [
    ["Explain what's on my screen", "Explain what is happening on my screen"],
    ["Summarize this page", "Summarize this page into revision notes"],
    ["Quiz me", "Quiz me with 3 practice questions on what we discussed, one at a time"],
    [lecture ? "Stop lecture notes" : "Start lecture notes", lecture ? "stop lecture notes" : "start lecture notes"],
    ["Summarize the lecture", "Summarize this lecture"],
  ];
  return (
    <section className="rounded-2xl p-4 glass">
      <h3 className="mb-2 text-sm font-semibold">Quick actions</h3>
      {!shared && <div className="mb-2 text-xs text-muted">Screen actions need screen sharing (the screen button below the avatar).</div>}
      <div className="flex flex-wrap gap-2">
        {acts.map(([label, cmd]) => (
          <button key={label} className="btn !py-1.5 text-xs" onClick={() => handleInput(cmd, "text")}>
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}

export function StudyPanel() {
  return (
    <div className="scroll flex h-full flex-col gap-4 px-4 py-3">
      <QuickActions />
      <Flashcards />
      <Materials />
    </div>
  );
}

export function UsagePanel() {
  const [rows, setRows] = useState<UsageRow[]>([]);
  useEffect(() => {
    api.usageGet().then(setRows);
  }, []);
  const sum = (f: (r: UsageRow) => boolean) =>
    rows.filter(f).reduce((a, r) => ({ req: a.req + r.requests, pt: a.pt + r.promptTokens, ct: a.ct + r.completionTokens }), { req: 0, pt: 0, ct: 0 });
  const llm = sum((r) => r.provider !== "local" && r.provider !== "cache");
  const local = sum((r) => r.provider === "local");
  const cache = sum((r) => r.provider === "cache");
  const total = llm.req + local.req + cache.req || 1;
  const Stat = ({ label, value, sub }: { label: string; value: string; sub?: string }) => (
    <div className="rounded-2xl p-4 glass">
      <div className="text-[11px] uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-faint">{sub}</div>}
    </div>
  );
  return (
    <div className="scroll h-full px-4 py-3">
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Handled without AI" value={`${Math.round(((local.req + cache.req) / total) * 100)}%`} sub={`${local.req} local · ${cache.req} cached`} />
        <Stat label="AI requests" value={String(llm.req)} />
        <Stat label="Prompt tokens" value={llm.pt.toLocaleString()} sub={llm.req ? `${Math.round(llm.pt / llm.req)} per request` : undefined} />
        <Stat label="Answer tokens" value={llm.ct.toLocaleString()} />
      </div>
      <div className="rounded-2xl p-4 glass">
        <table className="w-full text-xs">
          <thead className="text-left text-muted">
            <tr>
              <th className="py-1">Day</th>
              <th>Provider</th>
              <th>Model</th>
              <th className="text-right">Requests</th>
              <th className="text-right">Prompt</th>
              <th className="text-right">Answer</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-line">
                <td className="py-1.5">{r.day}</td>
                <td>{r.provider}</td>
                <td className="max-w-40 truncate">{r.model}</td>
                <td className="text-right tabular-nums">{r.requests}</td>
                <td className="text-right tabular-nums">{r.promptTokens}</td>
                <td className="text-right tabular-nums">{r.completionTokens}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <div className="py-4 text-center text-xs text-muted">No usage yet.</div>}
      </div>
    </div>
  );
}

import { describe, it, expect } from "vitest";
import { tryCalculate, formatNumber } from "./calc";
import { route, parseFlashcards, type RouteContext } from "./router";
import { SpeechChunker, stripMarkdown, extractCode } from "./speech";
import { classify, extractRelevant, LectureBuffer } from "./screenContext";

const ctx: RouteContext = { screenShared: false, hasLastAnswer: true, lastAnswerHasCode: true, mode: "study" };

describe("calculator", () => {
  const cases: [string, number][] = [
    ["what is 12 times 7 plus 3", 87],
    ["2^10", 1024],
    ["square root of 144", 12],
    ["17% of 240", 40.8],
    ["(3+4)*2", 14],
    ["10 divided by 4", 2.5],
    ["5!", 120],
    ["-3 squared", -9],
    ["2 x 3", 6],
    ["1,000 + 1", 1001],
    ["sin(0) + cos(0)", 1],
  ];
  for (const [q, v] of cases) it(q, () => expect(tryCalculate(q)?.value).toBeCloseTo(v));
  it("rejects prose", () => {
    expect(tryCalculate("what is a closure")).toBeNull();
    expect(tryCalculate("explain chapter 3")).toBeNull();
    expect(tryCalculate("what is 42")).toBeNull();
    expect(tryCalculate("what is python 3")).toBeNull();
  });
  it("formats", () => expect(formatNumber(1234567)).toBe("1,234,567"));
});

describe("router", () => {
  const kind = (t: string, c: Partial<RouteContext> = {}) => route(t, { ...ctx, ...c });
  it("handles commands locally", () => {
    expect(kind("Stop.")).toMatchObject({ kind: "command", command: { type: "stop" } });
    expect(kind("hey yuki, mute")).toMatchObject({ command: { type: "mute", on: true } });
    expect(kind("share my screen")).toMatchObject({ command: { type: "share", on: true } });
    expect(kind("stop sharing")).toMatchObject({ command: { type: "share", on: false } });
    expect(kind("switch to chat mode")).toMatchObject({ command: { type: "mode", mode: "chat" } });
    expect(kind("study mode")).toMatchObject({ command: { type: "mode", mode: "study" } });
    expect(kind("chit chat mode")).toMatchObject({ command: { type: "mode", mode: "chat" } });
    expect(kind("turn off the mic")).toMatchObject({ command: { type: "micOff" } });
    expect(kind("mic off")).toMatchObject({ command: { type: "micOff" } });
    expect(kind("copy the answer")).toMatchObject({ command: { type: "copy", what: "answer" } });
    expect(kind("copy the code")).toMatchObject({ command: { type: "copy", what: "code" } });
    expect(kind("Type this explanation in my editor")).toMatchObject({ command: { type: "typeLast", what: "answer" } });
    expect(kind("type the code")).toMatchObject({ command: { type: "typeLast", what: "code" } });
    expect(kind("scroll down")).toMatchObject({ command: { type: "scroll", amount: 4 } });
    expect(kind("scroll up a lot")).toMatchObject({ command: { type: "scroll", amount: -10 } });
    expect(kind("clear the chat")).toMatchObject({ command: { type: "clear" } });
    expect(kind("search my notes for recursion")).toMatchObject({ command: { type: "searchNotes", query: "recursion" } });
    expect(kind("find binary trees in my notes")).toMatchObject({ command: { type: "searchNotes", query: "binary trees" } });
    expect(kind("review my flashcards")).toMatchObject({ command: { type: "cards" } });
    expect(kind("read my screen")).toMatchObject({ command: { type: "readScreen" } });
  });
  it("answers simple things without an LLM", () => {
    expect(kind("hello")).toMatchObject({ kind: "local" });
    expect(kind("thanks!")).toMatchObject({ kind: "local" });
    expect(kind("what time is it")).toMatchObject({ kind: "local" });
    const r = kind("what is 15 percent of 80");
    expect(r.kind).toBe("local");
    if (r.kind === "local") expect(r.reply).toContain("12");
  });
  it("sends reasoning to the LLM with the right flags", () => {
    expect(kind("Explain what is happening on my screen")).toMatchObject({ kind: "llm", needsScreen: true });
    expect(kind("Why is this code giving an error?")).toMatchObject({ kind: "llm", needsScreen: true, mode: "study" });
    expect(kind("Explain this diagram")).toMatchObject({ kind: "llm", needsScreen: true, needsImage: true });
    expect(kind("Summarize this lecture")).toMatchObject({ kind: "llm", useLecture: true, mode: "study" });
    expect(kind("What is photosynthesis?")).toMatchObject({ kind: "llm", needsScreen: false });
    expect(kind("explain it", { screenShared: true })).toMatchObject({ kind: "llm", needsScreen: true });
    expect(kind("Make flashcards about the French revolution")).toMatchObject({ kind: "llm", postAction: "flashcards" });
    expect(kind("Summarize this page and type the notes")).toMatchObject({ kind: "llm", needsScreen: true, postAction: "type" });
    expect(kind("Write a Python function to reverse a list")).toMatchObject({ kind: "llm", mode: "study" });
    expect(kind("help me solve this question")).toMatchObject({ kind: "llm", needsScreen: true, mode: "study" });
  });
  it("keeps casual talk casual in chat mode, but study requests still get the tutor", () => {
    expect(kind("how was your day?", { mode: "chat" })).toMatchObject({ kind: "llm", mode: undefined });
    expect(kind("why is this code giving an error?", { mode: "chat" })).toMatchObject({ kind: "llm", mode: "study" });
    const hi = kind("hello", { mode: "chat" });
    expect(hi.kind).toBe("local");
    if (hi.kind === "local") expect(hi.reply).not.toMatch(/studying/);
  });
  it("routes time-sensitive questions to live web search", () => {
    expect(kind("who is the current prime minister of India?")).toMatchObject({ kind: "llm", web: true });
    expect(kind("what's the latest news about AI?")).toMatchObject({ kind: "llm", web: true });
    expect(kind("search the web for best laptops for students")).toMatchObject({ kind: "llm", web: true, prompt: "best laptops for students" });
    expect(kind("what is recursion?")).toMatchObject({ kind: "llm", web: false });
  });
  it("removes her addressing the user by her own name", async () => {
    const { stripSelfAddress } = await import("./assistant");
    expect(stripSelfAddress("Oh, Yuki, sometimes you surprise me!", "Yuki")).toBe("Oh, sometimes you surprise me!");
    expect(stripSelfAddress("I missed you, Yuki.", "Yuki")).toBe("I missed you.");
    expect(stripSelfAddress("Yuki, come here.", "Yuki")).toBe("Come here.");
    expect(stripSelfAddress("I'm Yuki and I love puzzles.", "Yuki")).toBe("I'm Yuki and I love puzzles.");
  });
  it("introduces herself by her configured name", () => {
    const r = kind("what is your name", { name: "Yuki", mode: "chat" });
    expect(r.kind === "local" && /Yuki/.test(r.reply) ).toBe(true);
  });
  it("understands commands and greetings addressed to her", () => {
    expect(kind("Yuki, mute")).toMatchObject({ command: { type: "mute", on: true } });
    expect(kind("Hey Mika, stop", { name: "Mika" })).toMatchObject({ command: { type: "stop" } });
    expect(kind("hello yuki").kind).toBe("local");
    expect(kind("hi Yuki!").kind).toBe("local");
    expect(kind("Yuki").kind).toBe("llm");
  });
  it("speaks Hindi sentences", () => {
    const c = new SpeechChunker();
    expect([...c.push("नमस्ते दोस्त कैसे हो। मैं ठीक हूँ।"), ...c.end()].length).toBeGreaterThan(0);
  });
  it("does not type without a previous answer", () => {
    expect(kind("type the answer", { hasLastAnswer: false }).kind).toBe("llm");
  });
  it("parses flashcards", () => {
    const c = parseFlashcards("1. Q: What is DNA? | A: Genetic material\nQ: Capital of France?\nA: Paris\nnoise");
    expect(c).toEqual([
      ["What is DNA?", "Genetic material"],
      ["Capital of France?", "Paris"],
    ]);
  });
});

describe("speech chunker", () => {
  it("emits the first sentence early and skips code", () => {
    const ch = new SpeechChunker();
    const out: string[] = [];
    for (const tok of ["A **closure** is a func", "tion that remembers. ", "Here:\n```py\ndef f():\n  x = 1. \n", "```\nThat's it. Pi is 3", ".14 roughly."])
      out.push(...ch.push(tok));
    out.push(...ch.end());
    expect(out[0]).toBe("A closure is a function that remembers.");
    expect(out).toContain("I've put the code on screen.");
    expect(out.join(" ")).not.toContain("def f");
    expect(out.join(" ")).toContain("Pi is 3.14 roughly.");
  });
  it("strips markdown", () => {
    expect(stripMarkdown("## Title\n- **bold** and `code` [link](http://x)")).toBe("Title bold and code link");
  });
  it("extracts code", () => {
    expect(extractCode("hi\n```js\nlet a=1;\n```\nbye")).toBe("let a=1;");
    expect(extractCode("none")).toBeNull();
  });
});

describe("screen context", () => {
  it("classifies", () => {
    expect(classify("def add(a, b):\n    return a + b\nprint(add(1, 2))\nimport os")).toBe("code");
    expect(classify('Traceback (most recent call last):\n  File "a.py", line 3\n    x = foo()\nNameError: name foo is not defined')).toBe("error");
    expect(classify("The mitochondria is the powerhouse of the cell. It produces energy for the organism through respiration.")).toBe("prose");
    expect(classify("")).toBe("empty");
  });
  it("keeps the error and its context under budget", () => {
    const noise = Array.from({ length: 400 }, (_, i) => `menu item number ${i} with some filler text`).join("\n");
    const text = noise + "\nfunction total(items) {\n  return items.reduce((a, b) => a + b.price)\n}\nTypeError: Cannot read properties of undefined (reading 'price') at line 42\n" + noise;
    const r = extractRelevant(text, "why is this code giving an error", 1500);
    expect(r.text.length).toBeLessThanOrEqual(1500);
    expect(r.text).toContain("TypeError");
    expect(r.text).toContain("items.reduce");
  });
  it("lecture buffer dedupes", () => {
    const b = new LectureBuffer();
    expect(b.add("Slide 1: Newton's laws\nForce equals mass times acceleration")).toBe(2);
    expect(b.add("Slide 1: Newton's laws\nEvery action has a reaction")).toBe(1);
    expect(b.text()).toContain("reaction");
  });
});

describe("hands-free noise filter", async () => {
  const { isLikelyNoise, mentionsName } = await import("./assistant");
  it("recognises her name in common whisper spellings", () => {
    expect(mentionsName("Yuki, what is a heap?")).toBe(true);
    expect(mentionsName("hey yuuki explain this")).toBe(true);
    expect(mentionsName("In this episode, I will see you in the next video.")).toBe(false);
    expect(mentionsName("luminous materials")).toBe(false);
    expect(mentionsName("Yuki, are you there?")).toBe(true);
  });
  it("drops short non-command fragments, keeps commands and real questions", () => {
    expect(isLikelyNoise("There'll be.")).toBe(true);
    expect(isLikelyNoise("Oh")).toBe(true);
    expect(isLikelyNoise("Stop.")).toBe(false);
    expect(isLikelyNoise("mute")).toBe(false);
    expect(isLikelyNoise("hello")).toBe(false);
    expect(isLikelyNoise("What is recursion?")).toBe(false);
  });
});

// Safe local calculator (no eval). Handles spoken maths like "what is 12 times 7 plus 3".

const WORDS: [RegExp, string][] = [
  [/\bsquare root of\b/g, " sqrt "],
  [/\bcube root of\b/g, " cbrt "],
  [/\bto the power of\b/g, " ^ "],
  [/\braised to\b/g, " ^ "],
  [/\bsquared\b/g, " ^ 2 "],
  [/\bcubed\b/g, " ^ 3 "],
  [/\bmultiplied by\b/g, " * "],
  [/\bdivided by\b/g, " / "],
  [/\bpercent of\b/g, " % of "],
  [/\bplus\b/g, " + "],
  [/\bminus\b/g, " - "],
  [/\btimes\b/g, " * "],
  [/\bover\b/g, " / "],
  [/\bmod(ulo)?\b/g, " mod "],
  [/(\d)\s*x\s*(?=[\d(])/g, "$1 * "],
  [/×/g, "*"],
  [/÷/g, "/"],
  [/π/g, " pi "],
  [/√/g, " sqrt "],
];

const FUNCS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  log: Math.log10,
  ln: Math.log,
  abs: Math.abs,
  exp: Math.exp,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

type Tok = { t: "num"; v: number } | { t: "op"; v: string } | { t: "id"; v: string };

function tokenize(s: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^(\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (num) {
      out.push({ t: "num", v: parseFloat(num[0].replace(/,/g, "")) });
      i += num[0].length;
      continue;
    }
    const id = /^[a-z]+/i.exec(s.slice(i));
    if (id) {
      const w = id[0].toLowerCase();
      if (w === "x" && out.length && (out[out.length - 1].t === "num" || out[out.length - 1].v === ")")) out.push({ t: "op", v: "*" });
      else if (w === "mod") out.push({ t: "op", v: "mod" });
      else if (w === "of") out.push({ t: "op", v: "of" });
      else out.push({ t: "id", v: w });
      i += id[0].length;
      continue;
    }
    if ("+-*/^()%!".includes(c)) {
      out.push({ t: "op", v: c });
      i++;
      continue;
    }
    return null;
  }
  return out;
}

class Parser {
  i = 0;
  constructor(private toks: Tok[]) {}
  peek() {
    return this.toks[this.i];
  }
  eat(v?: string) {
    const t = this.toks[this.i];
    if (v !== undefined && (!t || t.v !== v)) throw new Error("expected " + v);
    this.i++;
    return t;
  }
  // expr := term (('+'|'-') term)*
  expr(): number {
    let v = this.term();
    for (let t = this.peek(); t && t.t === "op" && (t.v === "+" || t.v === "-"); t = this.peek()) {
      this.eat();
      v = t.v === "+" ? v + this.term() : v - this.term();
    }
    return v;
  }
  term(): number {
    let v = this.unary();
    for (let t = this.peek(); t && t.t === "op" && ["*", "/", "mod", "of"].includes(t.v as string); t = this.peek()) {
      this.eat();
      const r = this.unary();
      if (t.v === "*" || t.v === "of") v = v * r;
      else if (t.v === "/") v = v / r;
      else v = v % r;
    }
    return v;
  }
  unary(): number {
    const t = this.peek();
    if (t && t.t === "op" && t.v === "-") {
      this.eat();
      return -this.unary();
    }
    if (t && t.t === "op" && t.v === "+") {
      this.eat();
      return this.unary();
    }
    return this.power();
  }
  power(): number {
    const b = this.postfix();
    const t = this.peek();
    if (t && t.t === "op" && t.v === "^") {
      this.eat();
      return Math.pow(b, this.unary());
    }
    return b;
  }
  postfix(): number {
    let v = this.atom();
    for (let t = this.peek(); t && t.t === "op" && (t.v === "%" || t.v === "!"); t = this.peek()) {
      this.eat();
      if (t.v === "%") v = v / 100;
      else {
        if (v < 0 || v > 170 || !Number.isInteger(v)) throw new Error("bad factorial");
        let f = 1;
        for (let k = 2; k <= v; k++) f *= k;
        v = f;
      }
    }
    return v;
  }
  atom(): number {
    const t = this.eat();
    if (!t) throw new Error("unexpected end");
    if (t.t === "num") return t.v;
    if (t.t === "op" && t.v === "(") {
      const v = this.expr();
      this.eat(")");
      return v;
    }
    if (t.t === "id") {
      if (t.v in CONSTS) return CONSTS[t.v];
      if (t.v in FUNCS) return FUNCS[t.v](this.postfix());
    }
    throw new Error("unexpected " + t.v);
  }
}

/** Returns the evaluated result, or null when the text is not a pure calculation. */
export function tryCalculate(input: string): { expr: string; value: number } | null {
  let s = input
    .toLowerCase()
    .replace(/^(hey lumi,?\s*)?(what('s| is)|calculate|compute|evaluate|how much is|solve)\s+/, "")
    .replace(/[?=]+\s*$/, "")
    .trim();
  for (const [re, rep] of WORDS) s = s.replace(re, rep);
  s = s.replace(/\s+/g, " ").trim();
  if (!/\d/.test(s) && !/\b(pi|e)\b/.test(s)) return null;
  if (!/[+\-*/^%!]|\b(sqrt|cbrt|sin|cos|tan|log|ln|abs|exp|mod|of)\b/.test(s)) return null;
  const toks = tokenize(s);
  if (!toks || toks.length < 2) return null;
  if (toks.some((t) => t.t === "id" && !(t.v in FUNCS) && !(t.v in CONSTS))) return null;
  try {
    const p = new Parser(toks);
    const v = p.expr();
    if (p.i !== toks.length || !Number.isFinite(v)) return null;
    return { expr: s, value: v };
  } catch {
    return null;
  }
}

export function formatNumber(v: number): string {
  if (Number.isInteger(v)) return v.toLocaleString("en-US");
  const r = Math.round(v * 1e8) / 1e8;
  return Math.abs(r) >= 1e6 || Math.abs(r) < 1e-4 ? r.toExponential(6) : String(r);
}

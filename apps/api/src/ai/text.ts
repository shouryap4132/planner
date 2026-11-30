/** Deterministic text matching used for class identification and duplicate detection. */

const STOPWORDS = new Set(
  "a an and are as at be by for from has have in is it its of on or our the this to was were will with your you due assignment hw homework please class period".split(
    " ",
  ),
);

/** Common abbreviations normalized to one form so "ws" and "worksheet" match. */
const SYNONYMS: Record<string, string> = {
  ws: "worksheet",
  worksheets: "worksheet",
  hw: "homework",
  test: "exam",
  tests: "exam",
  exams: "exam",
  midterm: "exam",
  quizzes: "quiz",
  essays: "essay",
  labs: "lab",
  ch: "chapter",
  chap: "chapter",
  chapters: "chapter",
  proj: "project",
  projects: "project",
  pset: "problemset",
  psets: "problemset",
};

export function normalize(s: string) {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tokens(s: string, extraStop: Set<string> = new Set()): string[] {
  return normalize(s)
    .split(" ")
    .map((t) => SYNONYMS[t] ?? t)
    .filter((t) => t && !STOPWORDS.has(t) && !extraStop.has(t));
}

/**
 * Similarity in [0, 1]: Jaccard overlap of significant tokens, boosted when one title's tokens are
 * contained in the other's ("Unit 4 test" vs "Chemistry unit 4 test").
 */
export function titleSimilarity(a: string, b: string, ignore: Set<string> = new Set()): number {
  const ta = new Set(tokens(a, ignore));
  const tb = new Set(tokens(b, ignore));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const jaccard = inter / (ta.size + tb.size - inter);
  const containment = inter / Math.min(ta.size, tb.size);
  // Numbers carry identity ("unit 4" vs "unit 5" are different things).
  const numsA = [...ta].filter((t) => /^\d+$/.test(t));
  const numsB = [...tb].filter((t) => /^\d+$/.test(t));
  if (numsA.length && numsB.length && !numsA.some((n) => tb.has(n))) return Math.min(jaccard, 0.2);
  return Math.max(jaccard, containment * 0.85);
}

export interface ClassLike {
  id: string;
  name: string;
  code: string | null;
  instructor?: string | null;
}

/** Finds the class a piece of text most likely refers to, by name, code or instructor. */
export function matchClass(text: string, classes: ClassLike[]): { classId: string | null; score: number } {
  const hay = ` ${normalize(text)} `;
  const hayTokens = new Set(tokens(text));
  let best: { classId: string | null; score: number } = { classId: null, score: 0 };
  for (const c of classes) {
    let score = 0;
    const name = normalize(c.name);
    if (name && hay.includes(` ${name} `)) score = 1;
    else {
      const nt = tokens(c.name);
      if (nt.length) score = Math.max(score, (nt.filter((t) => hayTokens.has(t)).length / nt.length) * 0.8);
    }
    if (c.code) {
      const code = normalize(c.code);
      if (code && (hay.includes(` ${code} `) || hay.includes(` ${code.replace(/ /g, "")} `))) score = Math.max(score, 0.95);
    }
    if (c.instructor) {
      const last = normalize(c.instructor).split(" ").filter((t) => t.length > 2 && !["mr", "mrs", "ms", "dr", "prof"].includes(t)).at(-1);
      if (last && hay.includes(` ${last} `)) score = Math.max(score, 0.7);
    }
    if (score > best.score) best = { classId: c.id, score };
  }
  return best.score >= 0.6 ? best : { classId: null, score: best.score };
}

/** True when the evidence quote actually appears in the source (whitespace/case-insensitive). */
export function quoteAppears(quote: string, source: string) {
  const q = normalize(quote);
  return q.length > 0 && normalize(source).includes(q);
}

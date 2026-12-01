// フォニックス入力の変換: 打ちかけの音素列 → 綴りの候補。
// 辞書 = site/public/phonics/dict.json（site/scripts/phonics/build-dict.py が作る）。
// 候補の並びは辞書の側で決めてある（優先順の指定 → SCOWL の段階 → …）。ここでは引くだけ。

export interface PhonicsDict {
  format: "phonics-dict-1";
  /** 発音どおりのキー → 候補 */
  exact: Record<string, string[]>;
  /** ゆるい照合のキー（強勢のない母音を ə に寄せたもの）→ 候補 */
  reduced: Record<string, string[]>;
}

/** 母音の直後の R をまとめる母音（build-dict.py の R_MERGE と同じ） */
const R_MERGE = new Set(["AA", "AO", "EH", "IH", "UH"]);

/**
 * 打った音素の並びを辞書のキーにする（build-dict.py の key_of と同じ規則）。
 * - 「母音 + r」と分けて打っても r のついた母音 1 つと同じになる
 * - y + u_e は u_e と同じ。u_e（長い u）は oo（moon）と yoo（use）の両方の音で、どちらも同列に当たる
 */
export function keyOf(ids: readonly string[]): string {
  const out: string[] = [];
  for (const id of ids) {
    const last = out[out.length - 1];
    if (id === "R" && last && R_MERGE.has(last)) {
      out[out.length - 1] = last + "R";
      continue;
    }
    if (id === "UW" && last === "Y") {
      out[out.length - 1] = "UW";
      continue;
    }
    out.push(id);
  }
  return out.join(" ");
}

/**
 * 「短母音 + r」と分けて打ったときの読み替え。短い o（hot）は米音では car と同じ母音（AA）なので、
 * o + r は ar（far）になる。「o + r = or」と覚えて打つ人のために、or（for）の候補も後ろに並べる
 */
function alternates(ids: readonly string[]): string[][] {
  const out: string[][] = [];
  ids.forEach((id, i) => {
    if (id === "AA" && ids[i + 1] === "R") out.push([...ids.slice(0, i), "AOR", ...ids.slice(i + 2)]);
  });
  return out;
}

/** 発音どおりの候補 → ゆるい照合の候補（ə を ə で打ったとき）の順で引く。o + r の読み替えも含む */
function lookup(dict: PhonicsDict, ids: readonly string[]): string[] {
  const keys = [keyOf(ids), ...alternates(ids).map(keyOf)];
  const words = [...keys.flatMap((k) => dict.exact[k] ?? []), ...keys.flatMap((k) => dict.reduced[k] ?? [])];
  return [...new Set(words)];
}

/** 逃げ道で ə とみなす短母音（a e i o u と book の oo）。ə（AH）そのものは対象外 */
const SHORT_VOWELS = new Set(["AE", "EH", "IH", "AA", "UH"]);
/** 逃げ道で試す短母音の数の上限（組み合わせが 2^n で増えるため） */
const FALLBACK_MAX = 8;

/**
 * 候補が 1 つも無いときの逃げ道: 打った短母音を ə とみなして引き直す。
 * definitely を d e f i n i t l ee と、弱い母音を綴りや英国式の発音（ɪ）につられて打っても出る。
 * 置き換える数の少ない順に試し、候補が出た段で止める。発音どおりに打てば候補があるので、ここは働かない
 */
function schwaFallback(dict: PhonicsDict, ids: readonly string[]): string[] {
  const pos = ids.flatMap((id, i) => (SHORT_VOWELS.has(id) ? [i] : [])).slice(0, FALLBACK_MAX);
  for (let n = 1; n <= pos.length; n++) {
    const found = new Set<string>();
    for (const sub of combinations(pos, n)) {
      const t = ids.map((id, i) => (sub.includes(i) ? "AH" : id));
      for (const w of lookup(dict, t)) found.add(w);
    }
    if (found.size > 0) return [...found];
  }
  return [];
}

function combinations<T>(items: readonly T[], n: number): T[][] {
  if (n === 0) return [[]];
  const out: T[][] = [];
  items.forEach((x, i) => {
    for (const rest of combinations(items.slice(i + 1), n - 1)) out.push([x, ...rest]);
  });
  return out;
}

export function candidates(dict: PhonicsDict, ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const found = lookup(dict, ids);
  return found.length > 0 ? found : schwaFallback(dict, ids);
}

export async function loadDict(url: string): Promise<PhonicsDict> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`辞書を読めません: ${res.status}`);
  const d = (await res.json()) as PhonicsDict;
  if (d.format !== "phonics-dict-1") throw new Error(`辞書の形式が違います: ${d.format}`);
  return d;
}

/** LT のシフト（GiME と同じ 3 段階）を、確定する語に掛ける */
export type ShiftState = "off" | "shift" | "caps" | "capsLock";

export function applyShift(word: string, s: ShiftState): string {
  if (s === "off") return word;
  if (s === "shift") return word.charAt(0).toUpperCase() + word.slice(1);
  return word.toUpperCase();
}

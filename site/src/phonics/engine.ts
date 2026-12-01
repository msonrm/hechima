// フォニックス入力の変換: 打ちかけの音素列 → 綴りの候補。
// 辞書 = site/public/phonics/dict.json（site/scripts/phonics/build-dict.py が作る）。
// 候補の並びは辞書の側で決めてある（優先順の指定 → SCOWL の段階 → …）。ここでは引くだけ。

export interface PhonicsDict {
  format: "phonics-dict-1";
  /** 発音どおりのキー → 候補 */
  exact: Record<string, string[]>;
  /** ゆるい照合のキー（強勢のない母音を ə に寄せたもの）→ 候補 */
  reduced: Record<string, string[]>;
  /** SCOWL の段階（小さいほどありふれた語）→ 語の一覧。サジェストで発音の違う語どうしを並べる */
  levels?: Record<string, string[]>;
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
 * 言い分けないことが多い音の読み替え。発音どおりの候補の後ろに並べる（置き換えの少ない読み替えほど先）。
 *
 * 母音 + r と分けて打ったとき（フォニックスでは「長母音 + r」と考えるのが自然なので、r のついた母音にも当てる）:
 * - o + r → or（far の次に for。短い o は米音で car と同じ母音）
 * - a + r → air（Mary・marry・merry。characteristic = k a r ə k t er i s t i k）
 * - o_e + r → or（more = m o_e r。horse と hoarse の合流）
 * - u + r → er（her = h u r。hurry と furry）
 * - a_e + r → air（there = dh a_e r）
 * - ee + r → ear（year = y ee r）
 * - u_e + r → ure（sure = sh u_e r）
 * 1 つの音どうし:
 * - ure ↔ or（cure と force の合流。sure = sh or）
 * - o ↔ aw（cot と caught の合流。talk = t o k、hot = h aw t）。r の前の o は上の o + r のほう
 */
const R_PAIRS: Record<string, string> = { AA: "AOR", AE: "EHR", OW: "AOR", AH: "ER", EY: "EHR", IY: "IHR", UW: "UHR" };
const SWAPS: Record<string, string> = { UHR: "AOR", AOR: "UHR", AA: "AO", AO: "AA" };
/** 読み替えの組み合わせの上限（1 語に読み替えられる音が多くても重くならないように） */
const ALTERNATES_MAX = 16;

function alternates(ids: readonly string[]): string[][] {
  // 読み替えられる位置ごとに [元の音, 読み替えた音] を作り、置き換えの少ない組み合わせから並べる
  type Slot = { at: number; len: number; alt: string };
  const slots: Slot[] = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (R_PAIRS[id] && ids[i + 1] === "R") {
      slots.push({ at: i, len: 2, alt: R_PAIRS[id] });
      i++;
    } else if (SWAPS[id] && !(id === "AA" && ids[i + 1] === "R")) {
      slots.push({ at: i, len: 1, alt: SWAPS[id] });
    }
  }
  const out: string[][] = [];
  for (let n = 1; n <= slots.length && out.length < ALTERNATES_MAX; n++) {
    for (const pick of combinations(slots, n)) {
      if (out.length >= ALTERNATES_MAX) break;
      const t: string[] = [];
      for (let i = 0; i < ids.length; ) {
        const s = pick.find((p) => p.at === i);
        if (s) {
          t.push(s.alt);
          i += s.len;
        } else t.push(ids[i++]);
      }
      out.push(t);
    }
  }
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

/** サジェスト（前方一致）を出し始める音素の数と、出す件数 */
export const SUGGEST_MIN = 3;
export const SUGGEST_LIMIT = 5;
/** 1 回のサジェストで見るキーの数の上限（短い前方一致で重くならないように） */
const SUGGEST_SCAN_MAX = 20000;

export interface Suggestion {
  word: string;
  /** まだ打っていない残りの音（辞書のキーの音素 id。表示はフォニックス風の文字に直す） */
  rest: string[];
}

interface PrefixIndex {
  keys: string[];
  level: Map<string, number>;
}
const prefixIndex = new WeakMap<PhonicsDict, PrefixIndex>();
function indexOf(dict: PhonicsDict): PrefixIndex {
  let ix = prefixIndex.get(dict);
  if (!ix) {
    const level = new Map<string, number>();
    for (const [lv, words] of Object.entries(dict.levels ?? {})) for (const w of words) level.set(w, Number(lv));
    ix = { keys: Object.keys(dict.exact).sort(), level };
    prefixIndex.set(dict, ix);
  }
  return ix;
}
function lowerBound(a: readonly string[], x: string): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** サジェストで同じとみなす弱い母音（CMUdict は弱い「リ」を i でも ee でも登録していて、語ごとにばらつく） */
const WEAK_VOWELS = new Set(["IH", "IY", "EH", "AH"]);

/**
 * 打ちかけの音に前方一致する語（サジェスト）。完全一致の候補（exclude）は除く。
 *
 * 1 音ずつ比べる。発音どおりに一致した語（strict）を全部先に並べ、枠が余ったら、弱い母音どうし
 * （i・ee・e・ə）を同じとみなして一致した語で埋める（responsibly は r i s…、responsibility は r ee s… と
 * 辞書の登録がばらつくため）。発音どおりに打つ人のサジェストは、ゆるい一致があっても変わらない。
 * それぞれの中では、ありふれた語が先（SCOWL の段階）→ 残りの音が少ない順 → 短い語。
 *
 * 打ち終わりの音が、続けて打つ音とまとまる場合も拾う:
 * - 母音の後に r を打つと r のついた母音になる（s t o → start = s t ar t）
 * - y の後に u_e を打つと u_e になる（k u m y → community = k u m u_e …）
 */
export function suggestions(dict: PhonicsDict, ids: readonly string[], exclude: readonly string[] = []): Suggestion[] {
  if (ids.length < SUGGEST_MIN) return [];
  const ix = indexOf(dict);
  const typed = keyOf(ids).split(" ");
  const n = typed.length;
  const last = typed[n - 1];
  const skip = new Set(exclude.map((w) => w.toLowerCase()));
  const best = new Map<string, { s: Suggestion; strict: boolean }>();
  // 走査は先頭の音でそろう範囲だけ（先頭が弱い母音なら、弱い母音それぞれの範囲）
  const heads = WEAK_VOWELS.has(typed[0]) ? [...WEAK_VOWELS] : [typed[0]];
  for (const head of heads) {
    for (let i = lowerBound(ix.keys, head + " "), seen = 0; i < ix.keys.length && seen < SUGGEST_SCAN_MAX; i++, seen++) {
      const k = ix.keys[i];
      if (!k.startsWith(head + " ")) break;
      const t = k.split(" ");
      if (t.length < n) continue;
      let strict = true;
      let ok = true;
      let extra: string[] = [];
      for (let j = 0; j < n; j++) {
        if (t[j] === typed[j]) continue;
        if (j === n - 1 && R_MERGE.has(last) && t[j] === last + "R") {
          extra = ["R"];
          continue;
        }
        if (j === n - 1 && last === "Y" && t[j] === "UW") {
          extra = ["UW"];
          continue;
        }
        if (WEAK_VOWELS.has(t[j]) && WEAK_VOWELS.has(typed[j])) {
          strict = false;
          continue;
        }
        ok = false;
        break;
      }
      // 打った音と同じ長さのキーは、続けて打つ音とまとまるとき（start の ar、community の u_e）だけ
      if (!ok || (t.length === n && extra.length === 0)) continue;
      const rest = [...extra, ...t.slice(n)];
      for (const w of dict.exact[k]) {
        if (skip.has(w.toLowerCase())) continue;
        const prev = best.get(w);
        if (!prev || (strict && !prev.strict) || (strict === prev.strict && rest.length < prev.s.rest.length)) best.set(w, { s: { word: w, rest }, strict });
      }
    }
  }
  const lv = (w: string) => ix.level.get(w) ?? 99;
  return [...best.values()]
    .sort(
      (a, b) =>
        Number(b.strict) - Number(a.strict) ||
        lv(a.s.word) - lv(b.s.word) ||
        a.s.rest.length - b.s.rest.length ||
        a.s.word.length - b.s.word.length ||
        (a.s.word < b.s.word ? -1 : 1),
    )
    .slice(0, SUGGEST_LIMIT)
    .map((x) => x.s);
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

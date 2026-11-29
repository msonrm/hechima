// フォニックス入力の変換: 打ちかけの音素列 → 綴りの候補。
// 辞書 = site/public/phonics/dict.json（site/scripts/phonics/build-dict.py が作る）。
// 候補の並びは辞書の側で決めてある（優先順の指定 → SCOWL の段階 → …）。ここでは引くだけ。

export interface PhonicsDict {
  format: "phonics-dict-1";
  /** 発音どおりのキー → 候補 */
  exact: Record<string, string[]>;
  /** ゆるい照合のキー（強勢のない母音を ə に寄せた・y のない長母音 u）→ 候補 */
  reduced: Record<string, string[]>;
}

/** 母音の直後の R をまとめる母音（build-dict.py の R_MERGE と同じ） */
const R_MERGE = new Set(["AA", "AO", "EH", "IH", "UH"]);

/** 打った音素の並びを辞書のキーにする。「母音 + r」と分けて打っても r のついた母音 1 つと同じになる */
export function keyOf(ids: readonly string[]): string {
  const out: string[] = [];
  for (const id of ids) {
    const last = out[out.length - 1];
    if (id === "R" && last && R_MERGE.has(last)) {
      out[out.length - 1] = last + "R";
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

export function candidates(dict: PhonicsDict, ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const keys = [keyOf(ids), ...alternates(ids).map(keyOf)];
  const seen = new Set<string>();
  const out: string[] = [];
  const words = [...keys.flatMap((k) => dict.exact[k] ?? []), ...keys.flatMap((k) => dict.reduced[k] ?? [])];
  for (const w of words) {
    if (!seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  return out;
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

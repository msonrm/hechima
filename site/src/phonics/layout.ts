// フォニックス入力（ゲームパッド版）の割り当て表。仕様 = docs/phonics-gamepad.md「割り当て」。
//
// 音素の id は CMU Pronouncing Dictionary の記号（強勢の数字なし）。r のついた母音は
// AAR / EHR / IHR / AOR / UHR の 1 音素にまとめる（ER はもとから 1 つ）。辞書のキーも同じ規則で
// 作ってある（site/scripts/phonics/build-dict.py の key_of()）。

/** 右手のボタン（W3C Standard Gamepad の番号）。並びは RB → 左から時計回り（X → Y → B → A） */
export const FACE = { RB: 5, X: 2, Y: 3, B: 1, A: 0 } as const;
export type FaceName = keyof typeof FACE;
export const FACE_ORDER: FaceName[] = ["RB", "X", "Y", "B", "A"];

/** 十字キー。none = 押していない */
export type Dir = "none" | "left" | "up" | "right" | "down";

export interface Phoneme {
  id: string;
  /** 打ちかけの表示（フォニックス風） */
  label: string;
  /** 例の単語（案内表示用） */
  example: string;
  vowel: boolean;
  /** 有声の th のように、同じ綴りの無声音と見分ける印が要るもの */
  voiced?: boolean;
}

const c = (id: string, label: string, example: string, voiced = false): Phoneme => ({ id, label, example, vowel: false, voiced });
const v = (id: string, label: string, example: string): Phoneme => ({ id, label, example, vowel: true });

type Row = Partial<Record<FaceName, Phoneme>>;

/** 子音モード: [LB][十字キー] → 行（RB は空き） */
export const CONSONANTS: Record<"plain" | "lb", Partial<Record<Dir, Row>>> = {
  plain: {
    left: { X: c("P", "p", "pin"), Y: c("T", "t", "top"), B: c("CH", "ch", "chip"), A: c("K", "k", "kit") },
    up: { X: c("F", "f", "fan"), Y: c("TH", "th", "think"), B: c("S", "s", "sun"), A: c("SH", "sh", "ship") },
    right: { X: c("M", "m", "man"), Y: c("N", "n", "net"), B: c("HH", "h", "hat"), A: c("NG", "ng", "sing") },
    down: { X: c("W", "w", "wet"), Y: c("L", "l", "leg"), B: c("R", "r", "red"), A: c("Y", "y", "yes") },
  },
  lb: {
    left: { X: c("B", "b", "bin"), Y: c("D", "d", "dog"), B: c("JH", "j", "jam"), A: c("G", "g", "go") },
    up: { X: c("V", "v", "van"), Y: c("DH", "th", "this", true), B: c("Z", "z", "zoo"), A: c("ZH", "zh", "vision", true) },
  },
};

/** 母音モード（RT を押している間）: [十字キー] → 行。列は RB=a, X=e, Y=i, B=o, A=u */
export const VOWELS: Partial<Record<Dir, Row>> = {
  none: { RB: v("AE", "a", "cat"), X: v("EH", "e", "bed"), Y: v("IH", "i", "sit"), B: v("AA", "o", "hot"), A: v("AH", "u", "cup") },
  right: { RB: v("EY", "a_e", "name"), X: v("IY", "ee", "see"), Y: v("AY", "i_e", "bite"), B: v("OW", "o_e", "go"), A: v("UW", "u_e", "moon") },
  up: { RB: v("AAR", "ar", "car"), X: v("EHR", "air", "hair"), Y: v("IHR", "ear", "ear"), B: v("AOR", "or", "for"), A: v("ER", "er", "her") },
  left: { RB: v("AO", "aw", "saw"), X: v("AH", "ə", "about"), Y: v("OY", "oi", "boy"), B: v("UH", "oo", "book"), A: v("AW", "ou", "out") },
  down: { A: v("UHR", "ure", "tour") },
};

/** RT の単押しで入る ə。RT + ← + X と同じ音素（AH。cup の短い u とも同じで、照合も同じ候補を引く） */
export const SCHWA: Phoneme = VOWELS.left!.X!;

/** 十字キーなし = 数字。[LB] → 列 */
export const DIGITS: Record<"plain" | "lb", Record<FaceName, string>> = {
  plain: { RB: "1", X: "2", Y: "3", B: "4", A: "5" },
  lb: { RB: "6", X: "7", Y: "8", B: "9", A: "0" },
};

export type Resolved = { kind: "phoneme"; phoneme: Phoneme } | { kind: "char"; ch: string } | null;

/** 押さえている状態と、いま押した右手のボタンから、出すものを決める */
export function resolve(dir: Dir, lb: boolean, rt: boolean, face: FaceName): Resolved {
  if (rt) {
    const p = VOWELS[dir]?.[face];
    return p ? { kind: "phoneme", phoneme: p } : null;
  }
  if (dir === "none") return { kind: "char", ch: DIGITS[lb ? "lb" : "plain"][face] };
  const p = CONSONANTS[lb ? "lb" : "plain"][dir]?.[face];
  return p ? { kind: "phoneme", phoneme: p } : null;
}

/** 案内表示用: いまの押さえ方で、右手の各ボタンが何になるか */
export function preview(dir: Dir, lb: boolean, rt: boolean): Record<FaceName, Resolved> {
  const out = {} as Record<FaceName, Resolved>;
  for (const f of FACE_ORDER) out[f] = resolve(dir, lb, rt, f);
  return out;
}

/** 行の名前（案内表示用） */
export function rowName(dir: Dir, lb: boolean, rt: boolean): string {
  if (rt) return ({ none: "短母音", right: "長母音", up: "r のついた母音", left: "その他の母音", down: "予備" } as const)[dir];
  if (dir === "none") return "数字";
  const head = CONSONANTS[lb ? "lb" : "plain"][dir]?.X;
  return head ? `${head.label} 行` : "（空き）";
}

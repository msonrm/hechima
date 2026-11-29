// フォニックス入力（ゲームパッド版）の実験ページ。隠しページ（noindex・TOP から張らない）。
// 英語を綴りではなく音で打ち、候補ポップアップで綴りを決める。仕様 = docs/phonics-gamepad.md。
// Mozc は使わない（変換エンジンは site/src/phonics/engine.ts と辞書 /phonics/dict.json）。
import "./phonics.css";
import { mountPhonics } from "../phonics/index";
import { CONSONANTS, DIGITS, FACE_ORDER, VOWELS, type Dir } from "../phonics/layout";

const app = document.getElementById("app");
if (!app) throw new Error("#app がありません");

void mountPhonics({ host: app, dictUrl: "/phonics/dict.json" }).then((handle) => {
  // 確認スクリプト（site/scripts/browser/check-phonics.mjs）から状態を読む口
  (window as unknown as { __phonics: typeof handle }).__phonics = handle;
});

// 割り当て表（layout.ts から作るので、表と実装が食い違わない）
const tables = document.getElementById("ph-tables");
if (tables) {
  const arrow: Record<Dir, string> = { none: "なし", left: "←", up: "↑", right: "→", down: "↓" };
  const head = `<tr><th>十字キー</th>${FACE_ORDER.map((f) => `<th>${f}</th>`).join("")}</tr>`;
  const cell = (label?: string, ex?: string) => `<td>${label ?? ""}${ex ? `<small>${ex}</small>` : ""}</td>`;
  const consRows: string[] = [];
  for (const lb of ["plain", "lb"] as const) {
    for (const d of ["left", "up", "right", "down"] as Dir[]) {
      const row = CONSONANTS[lb][d];
      if (!row) continue;
      consRows.push(`<tr><th>${lb === "lb" ? "LB + " : ""}${arrow[d]}</th>${FACE_ORDER.map((f) => cell(row[f]?.label, row[f]?.example)).join("")}</tr>`);
    }
    consRows.push(`<tr><th>${lb === "lb" ? "LB + " : ""}なし</th>${FACE_ORDER.map((f) => cell(DIGITS[lb][f])).join("")}</tr>`);
  }
  const vowRows = (["none", "right", "up", "left", "down"] as Dir[]).map((d) => {
    const row = VOWELS[d] ?? {};
    return `<tr><th>RT + ${arrow[d]}</th>${FACE_ORDER.map((f) => cell(row[f]?.label, row[f]?.example)).join("")}</tr>`;
  });
  tables.innerHTML = `
    <h3>子音（ふだん）と数字</h3><table>${head}${consRows.join("")}</table>
    <h3>母音（RT を押している間）</h3><table>${head}${vowRows.join("")}</table>`;
}

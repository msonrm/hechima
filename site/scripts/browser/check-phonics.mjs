// /phonics/ をヘッドレス Chromium で確かめる（ビルド時の検査ではなく、手で回す確認用）。
//
//   PW_DIR=/tmp/pw node site/scripts/browser/check-phonics.mjs [base] [screenshot.png]
//     base: 既定 http://localhost:4789（`cd site && npm run build && npx vite preview --port 4789`）
//
// navigator.getGamepads を偽のパッドに差し替え、「押さえたまま押す」を 1 フレームずつ進めて打つ:
//   1. knife を音で打つ（n + RT i_e + f）→ 候補の先頭が knife、右スティック↓ で「knife 」
//   2. I（RT i_e）→ 左スティック↓ で eye を選んで確定
//   3. 右スティック↓ をすばやくもう 1 回 → 空白がピリオドに変わる
//   4. LT 単押し（Shift）+ phone → 「Phone」、Shift は 1 語で解ける
//   5. 右スティック← で打ちかけの音が 1 つ消える / 打ちかけが無ければ 1 文字消える
//   6. 十字キーなし + RB = 「1」、LB + A = 「0」
//   7. 母音 + r（RT o + r）でも or の候補（for）が出る（far の次）
//   8. RT を単独で押して離すと ə が入る（about）。母音ボタンを押した RT は ə を足さない
//   9'. サジェスト（3 音素から前方一致）: 完全一致の後ろに区切り線と薄い色で並ぶ・残りの音が付く・左スティックで選んで確定。
//      完全一致が無ければ何も選ばず、右スティック↓ では確定しない
//   9. 打ちかけが無いとき: L3 で改行、左スティック← → でカーソル移動（倒しっぱなしで繰り返す）、↑ で上の行、
//      カーソルの位置に入る。打ちかけがあれば L3 で空白なしで確定
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { homedir } from "node:os";

const { chromium } = createRequire(join(process.env.PW_DIR ?? process.cwd(), "_"))("playwright-core");
const base = process.argv[2] ?? "http://localhost:4789";
const shot = process.argv[3];

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = join(homedir(), ".cache/ms-playwright");
  for (const dir of existsSync(cache) ? readdirSync(cache) : []) {
    if (!dir.startsWith("chromium_headless_shell")) continue;
    for (const sub of ["chrome-linux/headless_shell", "chrome-headless-shell-linux64/chrome-headless-shell"]) {
      const p = join(cache, dir, sub);
      if (existsSync(p)) return p;
    }
  }
  throw new Error("ブラウザが見つからない。CHROME_PATH で指定するか README.md を参照");
}

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
};

const browser = await chromium.launch({ executablePath: findChrome() });
const page = await browser.newPage({ viewport: { width: 900, height: 900 }, deviceScaleFactor: shot ? 2 : 1 });
page.on("pageerror", (e) => check("ページエラーなし", false, e.message));

// 偽のゲームパッド（W3C Standard Gamepad: ボタン 17 個・軸 4 本）
await page.addInitScript(() => {
  const pad = {
    id: "fake pad (STANDARD GAMEPAD)",
    index: 0,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    axes: [0, 0, 0, 0],
  };
  window.__pad = pad;
  navigator.getGamepads = () => [pad];
});

await page.goto(`${base}/phonics/?cb=${Date.now()}`);
await page.waitForFunction(() => window.__phonics, null, { timeout: 15000 });

const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, START: 9, L3: 10, up: 12, down: 13, left: 14, right: 15 };
const frames = (n = 2) => page.evaluate((n) => new Promise((r) => { let i = 0; const f = () => (++i >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const set = (idx, on) => page.evaluate(([i, on]) => { window.__pad.buttons[i] = { pressed: on, touched: on, value: on ? 1 : 0 }; }, [idx, on]);
const axis = (i, v) => page.evaluate(([i, v]) => { window.__pad.axes[i] = v; }, [i, v]);

/** 押さえたまま押す: hold（十字キー・LB・RT）を押さえ、face を押して離し、hold を離す */
async function chord(face, ...hold) {
  for (const h of hold) await set(BTN[h], true);
  await frames();
  await set(BTN[face], true);
  await frames();
  await set(BTN[face], false);
  for (const h of hold) await set(BTN[h], false);
  await frames();
}
/** スティックを倒して戻す（右 = 軸 2/3、左 = 軸 0/1） */
async function stick(side, dir) {
  const [x, y] = side === "R" ? [2, 3] : [0, 1];
  const v = { left: [x, -1], right: [x, 1], up: [y, -1], down: [y, 1] }[dir];
  await axis(v[0], v[1]);
  await frames();
  await axis(v[0], 0);
  await frames();
}
const state = () => page.evaluate(() => ({ text: window.__phonics.text(), caret: window.__phonics.caret(), comp: window.__phonics.composing(), ...window.__phonics.candidates() }));
const tapBtn = async (idx) => { await set(idx, true); await frames(); await set(idx, false); await frames(); };

// 0. 本文を空にして始める（localStorage に残っていることがある）
await page.click('[data-ph="clear"]');
await page.click('[data-ph="clear"]'); // 本文が残っていれば 2 回目で消える（空なら 1 回目で済み、2 回目は何もしない）

// 1. knife
await chord("Y", "right"); // n
await chord("Y", "RT", "right"); // i_e
await chord("X", "up"); // f
let s = await state();
check("knife の音が 3 つ入る", JSON.stringify(s.comp) === JSON.stringify(["N", "AY", "F"]), JSON.stringify(s.comp));
check("候補の先頭が knife", s.list[0] === "knife", JSON.stringify(s.list));
check("ポップアップが出る", await page.locator(".ph-cands .cand-row.selected").count() === 1);
if (shot) await page.screenshot({ path: shot });
await stick("R", "down");
s = await state();
check("右スティック↓ で確定と空白", s.text === "knife ", JSON.stringify(s.text));

// 2. I → eye
await chord("Y", "RT", "right");
s = await state();
check("I が先頭", s.list[0] === "I", JSON.stringify(s.list));
await stick("L", "down");
s = await state();
check("左スティック↓ で 2 番目", s.selected === 1 && s.list[1] === "eye");
await stick("R", "down");
s = await state();
check("eye で確定", s.text === "knife eye ", JSON.stringify(s.text));

// 3. すばやくもう 1 回 → ピリオド
await stick("R", "down");
s = await state();
check("2 回目で空白がピリオドに", s.text === "knife eye.", JSON.stringify(s.text));

// 4. Shift + phone（空白を打ってから LT。空白・記号では Shift が解けるため）
await stick("R", "down");
s = await state();
// 直前がピリオドなので、400ms の窓の中なら 3 回目 = カンマに差し替わる（GiME の仕様どおり）。窓の外なら空白
check("3 回目はカンマ（窓の中）か空白（窓の外）", s.text === "knife eye," || s.text === "knife eye. ", JSON.stringify(s.text));
if (s.text === "knife eye,") await stick("R", "down");
await set(BTN.LT, true); await frames(); await set(BTN.LT, false); await frames();
await chord("X", "up"); // f
await chord("B", "RT", "right"); // o_e
await chord("Y", "right"); // n
s = await state();
check("phone が先頭", s.list[0] === "phone", JSON.stringify(s.list));
await stick("R", "down");
s = await state();
check("Shift で Phone", s.text.endsWith("Phone "), JSON.stringify(s.text));
await chord("Y", "left"); // t
await chord("A", "RT", "right"); // u_e
await stick("R", "down");
s = await state();
check("Shift は 1 語で解ける（to）", s.text.endsWith("Phone to "), JSON.stringify(s.text));

// 5. バックスペース
await chord("X", "left"); // p
await chord("Y", "left"); // t
await stick("R", "left");
s = await state();
check("打ちかけの音が 1 つ消える", JSON.stringify(s.comp) === JSON.stringify(["P"]), JSON.stringify(s.comp));
await stick("R", "left");
await stick("R", "left");
s = await state();
check("打ちかけが無ければ 1 文字消える", s.text.endsWith("Phone to") && s.comp.length === 0, JSON.stringify(s.text));

// 6. 数字
await chord("RB");
await chord("A", "LB");
s = await state();
check("1 と 0", s.text.endsWith("Phone to10"), JSON.stringify(s.text));

// 7. 母音 + r
await chord("X", "up"); // f
await chord("B", "RT"); // o（短母音）
await chord("B", "down"); // r
s = await state();
check("o + r でも for が候補に入る", s.list.slice(0, 2).join() === "far,for", JSON.stringify(s.list));

// 8. RT の単押しで ə（about = ə + b + ou + t）
await stick("R", "down"); // for を確定して空白
await set(BTN.RT, true); await frames(); await set(BTN.RT, false); await frames();
await chord("X", "LB", "left"); // b
await chord("A", "RT", "left"); // ou
await chord("Y", "left"); // t
s = await state();
check("RT 単押しで ə が入る", JSON.stringify(s.comp) === JSON.stringify(["AH", "B", "AW", "T"]), JSON.stringify(s.comp));
check("about が先頭", s.list[0] === "about", JSON.stringify(s.list));
await chord("Y", "RT"); // 母音を押した RT は ə を足さない（sit の i）
s = await state();
check("母音ボタンを押した RT は ə を足さない", s.comp.length === 5 && s.comp[4] === "IH", JSON.stringify(s.comp));

// 9'. サジェスト: d e f で、完全一致（deaf）の後ろに definitely などが薄く並ぶ。左スティック↓ で選んで確定
await tapBtn(BTN.START);
await chord("Y", "LB", "left"); // d
await chord("X", "RT"); // e
await chord("X", "up"); // f
s = await state();
check("d e f でサジェストが出る", s.suggestions.includes("definitely") && s.list[0] === "deaf", JSON.stringify({ list: s.list, sugg: s.suggestions }));
check("サジェストは見た目を変えて区切り線の下", (await page.locator(".ph-cands .ph-sugg").count()) === s.suggestions.length && (await page.locator(".ph-cands .cand-divider").count()) === 1);
check("サジェストに残りの音が添えられる", (await page.locator(".ph-cands .ph-sugg .ph-rest").first().textContent()).startsWith("…"));
const target = s.list.length + s.suggestions.indexOf("definitely");
for (let i = 0; i < target; i++) await stick("L", "down");
await stick("R", "down");
s = await state();
check("サジェストを選んで確定すると definitely", s.text.endsWith("definitely ") && s.comp.length === 0, JSON.stringify(s.text.slice(-14)));
// 完全一致が無いときは何も選ばず、右スティック↓ では確定しない
await chord("Y", "LB", "left"); // d
await chord("X", "RT"); // e
await chord("X", "up"); // f
await chord("Y", "right"); // n（d e f n は完全一致なし）
s = await state();
check("完全一致が無ければ何も選ばない", s.list.length === 0 && s.selected === -1 && s.suggestions.length > 0, JSON.stringify({ sel: s.selected, sugg: s.suggestions }));
await stick("R", "down");
s = await state();
check("その状態で右スティック↓ は確定しない", s.comp.length === 4, JSON.stringify(s.comp));
await stick("L", "down");
await stick("R", "down");
s = await state();
check("左スティック↓ で先頭のサジェストを選んで確定", s.comp.length === 0 && !s.text.endsWith("definitely "), JSON.stringify(s.text.slice(-16)));

// 9. カーソル移動と L3（打ちかけが無いとき）
await tapBtn(BTN.START); // 打ちかけを取り消す
await tapBtn(BTN.L3);
s = await state();
check("打ちかけが無ければ L3 で改行", s.text.endsWith("\n") && s.caret === s.text.length, JSON.stringify(s.text.slice(-6)));
const len = s.text.length;
await stick("L", "left");
s = await state();
check("左スティック← でカーソルが 1 文字戻る", s.caret === len - 1, `${s.caret} / ${len}`);
await chord("RB"); // 1（カーソルの位置に入る）
s = await state();
check("カーソルの位置に入る", s.text.endsWith("1\n") && s.caret === len, JSON.stringify(s.text.slice(-6)));
await chord("Y", "left"); // t
await chord("A", "RT", "right"); // u_e
await tapBtn(BTN.L3);
s = await state();
check("打ちかけがあれば L3 で空白なしで確定", s.text.endsWith("1to\n") && s.comp.length === 0, JSON.stringify(s.text.slice(-6)));
await stick("L", "right");
s = await state();
check("左スティック→ で 1 文字進む", s.caret === s.text.length, `${s.caret} / ${s.text.length}`);
// 倒しっぱなしで繰り返す（0.4 秒後から 85ms ごと）
await axis(0, -1);
await page.waitForTimeout(800);
await axis(0, 0);
await frames();
s = await state();
check("左スティック← を倒しっぱなしで繰り返す", s.caret <= s.text.length - 3, `${s.caret} / ${s.text.length}`);
await stick("L", "up"); // 上の行へ（1 行目なら先頭へ）
s = await state();
check("左スティック↑ で上の行へ", s.caret < s.text.length - 3, `${s.caret}`);

// 案内図: RT を押さえると母音の行になる・十字キーに行の名前
await set(BTN.RT, true); await frames();
check("案内図が短母音の行", (await page.locator(".ph-gp-row").textContent()) === "短母音");
check("RT を押すと母音のバッジ", await page.locator(".ph-gp-badge.ph-gp-show").count() === 1);
await set(BTN.RT, false); await frames();
const leftCell = await page.locator(".ph-gp-dpad").nth(1).evaluate((el) => ["X", "Y", "B", "A"].map((f) => el.querySelector(`.ph-gp-m-${f}`).textContent));
check("十字キー← のマスに p t ch k（フェイスボタンと同じ向き）", leftCell.join() === "p,t,ch,k", leftCell.join());
check("肩ボタンの並び（左 LB・LT / 右 RT・RB）", (await page.locator(".ph-gp-sh small").allTextContents()).join() === "LB,LT,RT,RB");

await browser.close();
console.log(failed ? `${failed} 件 FAIL` : "すべて ok");
process.exit(failed ? 1 : 0);

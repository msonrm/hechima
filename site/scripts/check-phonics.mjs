// フォニックス入力（/phonics/）の割り当てと照合の規則を固定する（docs/phonics-gamepad.md）。
//
// ここが守るのは:
//   1. 割り当て表（十字キー・LB・RT × 右手のボタン → 音素 / 数字）が仕様メモのとおりであること
//   2. 「母音 + r」と分けて打っても、r のついた母音 1 つと同じキーになること
//   3. 辞書から引いた候補の先頭（綴りを知らなくても出る語・同音語の優先順・ゆるい照合）
//   4. LT のシフトの掛かり方
//
//   node scripts/check-phonics.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// layout.ts / engine.ts は DOM も import も持たないので、その場で JS にして読み込める
const load = async (rel) => {
  const js = ts.transpileModule(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
};
const { resolve, SCHWA } = await load("../src/phonics/layout.ts");
const { keyOf, candidates, suggestions, applyShift } = await load("../src/phonics/engine.ts");
const dict = JSON.parse(readFileSync(fileURLToPath(new URL("../public/phonics/dict.json", import.meta.url)), "utf8"));

let fail = 0;
let pass = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { console.log(`NG ${name}\n   got  ${g}\n   want ${w}`); fail++; }
  else pass++;
};
const ph = (dir, lb, rt, face) => {
  const r = resolve(dir, lb, rt, face);
  return r ? (r.kind === "phoneme" ? r.phoneme.id : r.ch) : null;
};

// --- 1. 割り当て表 ---
eq("← = p 行", ["X", "Y", "B", "A"].map((f) => ph("left", false, false, f)), ["P", "T", "CH", "K"]);
eq("LB+← = b 行（有声は同じ位置）", ["X", "Y", "B", "A"].map((f) => ph("left", true, false, f)), ["B", "D", "JH", "G"]);
eq("↑ = f 行", ["X", "Y", "B", "A"].map((f) => ph("up", false, false, f)), ["F", "TH", "S", "SH"]);
eq("LB+↑ = v 行", ["X", "Y", "B", "A"].map((f) => ph("up", true, false, f)), ["V", "DH", "Z", "ZH"]);
eq("→ = m 行", ["X", "Y", "B", "A"].map((f) => ph("right", false, false, f)), ["M", "N", "HH", "NG"]);
eq("↓ = w 行", ["X", "Y", "B", "A"].map((f) => ph("down", false, false, f)), ["W", "L", "R", "Y"]);
eq("子音の行の RB は空き", ph("left", false, false, "RB"), null);
eq("LB+→ は空き", ph("right", true, false, "X"), null);
eq("十字キーなし = 1〜5", ["RB", "X", "Y", "B", "A"].map((f) => ph("none", false, false, f)), ["1", "2", "3", "4", "5"]);
eq("LB+なし = 6〜0", ["RB", "X", "Y", "B", "A"].map((f) => ph("none", true, false, f)), ["6", "7", "8", "9", "0"]);
eq("RT = 短母音 a e i o u", ["RB", "X", "Y", "B", "A"].map((f) => ph("none", false, true, f)), ["AE", "EH", "IH", "AA", "AH"]);
eq("RT+→ = 長母音", ["RB", "X", "Y", "B", "A"].map((f) => ph("right", false, true, f)), ["EY", "IY", "AY", "OW", "UW"]);
eq("RT+↑ = r のついた母音", ["RB", "X", "Y", "B", "A"].map((f) => ph("up", false, true, f)), ["AAR", "EHR", "IHR", "AOR", "ER"]);
eq("RT+← = その他", ["RB", "X", "Y", "B", "A"].map((f) => ph("left", false, true, f)), ["AO", "AH", "OY", "UH", "AW"]);
eq("RT+↓ の A = tour", ph("down", false, true, "A"), "UHR");
eq("RT の単押しの ə は RT+←+X と同じ音素", SCHWA.id, ph("left", false, true, "X"));
eq("ə と cup の u は同じ音素（照合も同じ）", ph("left", false, true, "X"), ph("none", false, true, "A"));
eq("RT のときは LB を見ない", ph("none", true, true, "RB"), "AE");

// --- 2. 母音 + r ---
eq("a + r = ar", keyOf(["K", "AA", "R"]), "K AAR");
eq("ar を 1 つで打つのと同じ", keyOf(["K", "AAR"]), "K AAR");
eq("er の後の r はまとめない", keyOf(["ER", "R"]), "ER R");
eq("語頭の r はそのまま", keyOf(["R", "EH", "D"]), "R EH D");

// --- 3. 辞書 ---
const top = (ids) => candidates(dict, ids)[0] ?? null;
eq("knife（kn を知らなくても）", top(["N", "AY", "F"]), "knife");
eq("phone", top(["F", "OW", "N"]), "phone");
eq("city", top(["S", "IH", "T", "IY"]), "city");
eq("strength", top(["S", "T", "R", "EH", "NG", "TH"]), "strength");
eq("I が eye より先（優先順）", candidates(dict, ["AY"]).slice(0, 2), ["I", "eye"]);
eq("to too two の順", candidates(dict, ["T", "UW"]).slice(0, 3), ["to", "too", "two"]);
eq("大文字と小文字の重複は残さない", candidates(dict, ["AY"]).filter((w) => w.toLowerCase() === "i").length, 1);
eq("there（r のついた母音で）", top(["DH", "EHR"]), "there");
eq("there（母音 + r で）", top(["DH", "EH", "R"]), "there");
eq("about を ə で", top(["AH", "B", "AW", "T"]), "about");
eq("o + r は far の次に for", candidates(dict, ["F", "AA", "R"]).slice(0, 2), ["far", "for"]);
eq("or を 1 つで打てば for が先頭", top(["F", "AOR"]), "for");
eq("a + r でも air の候補（characteristic）", top(["K", "AE", "R", "AH", "K", "T", "ER", "IH", "S", "T", "IH", "K"]), "characteristic");
eq("a + r でも air の候補（parent）", candidates(dict, ["P", "AE", "R", "AH", "N", "T"]).includes("parent"), true);
eq("a + r の発音どおりの語が先（carry）", top(["K", "AE", "R", "IY"]), "carry");
// 言い分けないことが多い音（発音どおりの候補の後ろに並ぶ）
eq("u + r で er（her）", top(["HH", "AH", "R"]), "her");
eq("o_e + r で or（more）", top(["M", "OW", "R"]), "more");
eq("a_e + r で air（there）", candidates(dict, ["DH", "EY", "R"]).includes("there"), true);
eq("ee + r で ear（year）", top(["Y", "IY", "R"]), "year");
eq("u_e + r で ure（sure）", top(["SH", "UW", "R"]), "sure");
eq("ure ↔ or（sure = sh or）", candidates(dict, ["SH", "AOR"]).includes("sure"), true);
eq("cot–caught: talk を o で", top(["T", "AA", "K"]), "talk");
eq("cot–caught: hot を aw で", candidates(dict, ["HH", "AO", "T"]).includes("hot"), true);
eq("cot–caught: k o t で cot も caught も出る（CMUdict は caught の主発音も o）", ["cot", "caught"].every((w) => candidates(dict, ["K", "AA", "T"]).includes(w)), true);
eq("読み替えは発音どおりの後ろ（car を ar で → car が先、core は後ろにも出ない）", top(["K", "AAR"]), "car");
// u_e（長い u）は oo と yoo の両方で、同列に当たる（ありふれた語が先）
eq("using を y なしで", top(["UW", "Z", "IH", "NG"]), "using");
eq("using を y つきで", top(["Y", "UW", "Z", "IH", "NG"]), "using");
eq("cute を y なしで", candidates(dict, ["K", "UW", "T"]).slice(0, 2), ["cute", "coot"]);
eq("you を u_e だけで", top(["UW"]), "you");
eq("moon は oo のまま", top(["M", "UW", "N"]), "moon");
eq("y + u_e と u_e は同じキー", keyOf(["Y", "UW", "S"]), keyOf(["UW", "S"]));
// 候補が無いときの逃げ道: 短母音を ə とみなして引き直す
eq("definitely を弱い母音 i で", top(["D", "EH", "F", "IH", "N", "IH", "T", "L", "IY"]), "definitely");
eq("seven を e e で", top(["S", "EH", "V", "EH", "N"]), "seven");
eq("comfortable を綴りにつられて", top(["K", "AH", "M", "F", "ER", "T", "AE", "B", "AH", "L"]), "comfortable");
eq("発音どおりなら逃げ道は働かない（sit）", candidates(dict, ["S", "IH", "T"])[0], "sit");
eq("どうやっても無ければ候補なし", candidates(dict, ["NG", "NG", "NG"]), []);
eq("音が無ければ候補なし", candidates(dict, []), []);

// --- 4. サジェスト（打ちかけの音に前方一致する語。3 音素から、5 件まで） ---
const sw = (ids) => suggestions(dict, ids, candidates(dict, ids)).map((s) => s.word);
eq("2 音素ではまだ出さない", suggestions(dict, ["D", "EH"]), []);
eq("d e f で definitely が出る", sw(["D", "EH", "F"]).includes("definitely"), true);
eq("5 件まで", sw(["S", "T", "R"]).length, 5);
eq("完全一致の候補は除く（deaf）", sw(["D", "EH", "F"]).includes("deaf"), false);
eq("ありふれた語が先（i n f er → information が先頭）", sw(["IH", "N", "F", "ER"])[0], "information");
eq("残りの音が付く", suggestions(dict, ["D", "EH", "F"]).find((s) => s.word === "definite").rest, ["AH", "N", "AH", "T"]);
eq("打ち終わりの母音 + 続けて打つ r（s t o → start）", sw(["S", "T", "AA"]).includes("start"), true);
eq("start の残りの音は r t", suggestions(dict, ["S", "T", "AA"]).find((s) => s.word === "start").rest, ["R", "T"]);
eq("打ち終わりの y + 続けて打つ u_e（k u m y → community）", sw(["K", "AH", "M", "Y"]).includes("community"), true);
// 弱い母音（i・ee・e・ə）の揺れ: 発音どおりに一致した語が先、枠が余ったらゆるい一致で埋める
eq("responsibly は r i s…、responsibility は r ee s… でも出る", sw(["R", "IH", "S", "P", "AA", "N", "S", "AH"]).includes("responsibility"), true);
eq("発音どおりに一致した語が先（r i s p o n s → responses が先頭）", sw(["R", "IH", "S", "P", "AA", "N", "S"])[0], "responses");
eq("ゆるい一致は発音どおりの後ろ（responsibly が responsibility より先）", (() => { const s = sw(["R", "IH", "S", "P", "AA", "N", "S", "AH"]); return s.indexOf("responsibly") < s.indexOf("responsibility"); })(), true);

// --- 5. シフト ---
eq("Shift は頭だけ", applyShift("london", "shift"), "London");
eq("Caps は全部", applyShift("nasa", "caps"), "NASA");
eq("CAPS も全部", applyShift("ok", "capsLock"), "OK");
eq("なしはそのまま", applyShift("I", "off"), "I");

console.log(`check-phonics: ${pass} ok, ${fail} NG`);
if (fail) process.exit(1);

// フォニックス入力（ゲームパッド版）の本体: 打ちかけの音素・候補ポップアップ・本文・案内図。
// 仕様 = docs/phonics-gamepad.md。
//
// 本文はこのモジュールが持つ文字列で、キャレットは常に末尾（ゲームパッドだけで打つ試作のため、
// カーソル移動・範囲選択・物理キーボードは扱わない）。

import { applyShift, candidates, loadDict, type PhonicsDict, type ShiftState } from "./engine";
import { FACE_ORDER, SCHWA, preview, resolve, rowName, type Dir, type FaceName, type Phoneme } from "./layout";
import { startPad, type PadEvent, type PadState } from "./pad";

/** 右スティック↓ の 2 回目・3 回目を受け付ける間隔（GiME と同じ 400ms） */
const MULTI_TAP_MS = 400;
const STORAGE_KEY = "lll-phonics-text";

export interface PhonicsOptions {
  host: HTMLElement;
  dictUrl: string;
  /** テスト用: navigator.getGamepads の差し替え */
  getGamepads?: () => (Gamepad | null)[];
}

export interface PhonicsHandle {
  /** 現在の本文（確定済みのみ） */
  text(): string;
  /** 打ちかけの音素 id */
  composing(): string[];
  /** 今の候補と選択位置 */
  candidates(): { list: string[]; selected: number };
  stop(): void;
}

export async function mountPhonics(opts: PhonicsOptions): Promise<PhonicsHandle> {
  const { host } = opts;
  host.innerHTML = `
    <p class="ph-status" data-ph="status">辞書を読み込み中…</p>
    <div class="editor-wrap ph-wrap">
      <div class="editor ph-editor" data-ph="editor" aria-live="polite"></div>
    </div>
    <div class="ph-bar">
      <span class="ph-shift" data-ph="shift"></span>
      <button type="button" data-ph="copy">本文をコピー</button>
      <button type="button" data-ph="clear">本文を消す</button>
    </div>
    <div class="ph-guide" data-ph="guide"></div>
  `;
  const $ = <T extends HTMLElement>(n: string) => host.querySelector(`[data-ph="${n}"]`) as T;
  const statusEl = $("status");
  const editorEl = $("editor");
  const wrapEl = editorEl.parentElement as HTMLElement;
  const shiftEl = $("shift");
  const guideEl = $("guide");

  let text = "";
  try {
    text = localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    /* 保存できない環境でも動く */
  }
  let composing: Phoneme[] = [];
  let cands: string[] = [];
  let sel = 0;
  let shift: ShiftState = "off";
  let notice = "";
  /** 右スティック↓ の連打: 0 = 直前は別の操作、1 = 空白を入れた、2 = ピリオドに差し替えた */
  let tapStage = 0;
  let lastTapAt = 0;
  let padState: PadState = { connected: false, name: null, dir: "none", lb: false, rt: false, lt: false, faces: new Set() };

  let dict: PhonicsDict | null = null;
  try {
    dict = await loadDict(opts.dictUrl);
    statusEl.textContent = "ゲームパッドのボタンを一度押すと、つながります。";
  } catch (e) {
    statusEl.textContent = `辞書を読み込めませんでした（${(e as Error).message}）`;
  }

  const save = () => {
    try {
      localStorage.setItem(STORAGE_KEY, text);
    } catch {
      /* 無視 */
    }
  };

  const recompute = () => {
    cands = dict ? candidates(dict, composing.map((p) => p.id)) : [];
    sel = 0;
  };

  const insert = (s: string) => {
    text += s;
    save();
  };

  /** 打ちかけを確定する。候補が無ければ確定せずに false */
  const commitWord = (): boolean => {
    if (composing.length === 0) return true;
    const w = cands[sel];
    if (!w) {
      notice = "この音の並びの語が辞書にありません。右スティック← で直してください";
      return false;
    }
    insert(applyShift(w, shift));
    if (shift === "shift") shift = "off";
    composing = [];
    cands = [];
    sel = 0;
    return true;
  };

  /** 空白・記号では、スマート Caps（2 回押し）が解ける */
  const releaseSmartCaps = () => {
    if (shift === "caps" || shift === "shift") shift = "off";
  };

  const onEvent = (e: PadEvent) => {
    notice = "";
    const isTap = e.t === "rstick" && e.dir === "down";
    if (!isTap) tapStage = 0;
    switch (e.t) {
      case "face": {
        const r = resolve(e.dir, e.lb, e.rt, e.face);
        if (!r) break;
        if (r.kind === "phoneme") {
          composing.push(r.phoneme);
          recompute();
        } else {
          if (!commitWord()) break;
          insert(r.ch);
        }
        break;
      }
      case "rstick":
        if (e.dir === "left") {
          if (composing.length > 0) {
            composing.pop();
            recompute();
          } else {
            text = text.slice(0, -1);
            save();
          }
        } else if (e.dir === "right" || e.dir === "up") {
          if (!commitWord()) break;
          insert(e.dir === "right" ? "/" : "'");
          releaseSmartCaps();
        } else {
          const now = performance.now();
          const quick = now - lastTapAt <= MULTI_TAP_MS;
          lastTapAt = now;
          if (quick && tapStage === 1 && text.endsWith(" ")) {
            text = text.slice(0, -1) + ".";
            tapStage = 2;
            save();
          } else if (quick && tapStage === 2 && text.endsWith(".")) {
            text = text.slice(0, -1) + ",";
            tapStage = 0;
            save();
          } else {
            if (!commitWord()) {
              tapStage = 0;
              break;
            }
            insert(" ");
            releaseSmartCaps();
            tapStage = 1;
          }
        }
        break;
      case "lstick":
        if (cands.length > 0 && (e.dir === "down" || e.dir === "up")) {
          sel = (sel + (e.dir === "down" ? 1 : cands.length - 1)) % cands.length;
        }
        break;
      case "rtTap":
        composing.push(SCHWA);
        recompute();
        break;
      case "start":
        composing = [];
        cands = [];
        sel = 0;
        break;
      case "lt":
        if (e.kind === "long") shift = shift === "capsLock" ? "off" : "capsLock";
        else shift = shift === "off" ? "shift" : shift === "shift" ? "caps" : "off";
        break;
    }
    render();
  };

  const onState = (s: PadState) => {
    padState = s;
    if (s.blocked) {
      statusEl.textContent =
        "この表示では、ブラウザがゲームパッドの読み取りを許していません（埋め込み表示の制限）。ページを単独で開くと動きます。";
    } else if (dict) {
      statusEl.textContent = s.connected
        ? `つながっています: ${s.name ?? "ゲームパッド"}`
        : "ゲームパッドのボタンを一度押すと、つながります。";
    }
    renderGuide();
  };

  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

  function render() {
    const comp = composing
      .map((p) => `<span class="ph-p${p.vowel ? " ph-v" : ""}${p.voiced ? " ph-voiced" : ""}">${esc(p.label)}</span>`)
      .join("");
    editorEl.innerHTML =
      `<span class="ph-text">${esc(text)}</span>` +
      (composing.length ? `<span class="seg-yomi ph-comp" data-ph="comp">${comp}</span>` : "") +
      `<span class="ph-caret" aria-hidden="true"></span>`;
    wrapEl.querySelector(".candidates")?.remove();
    if (composing.length) {
      const pop = document.createElement("div");
      pop.className = "candidates ph-cands";
      if (cands.length === 0) {
        pop.innerHTML = `<div class="cand-row ph-none">（候補なし）</div>`;
      } else {
        pop.innerHTML = cands
          .slice(0, 9)
          .map(
            (w, i) =>
              `<div class="cand-row${i === sel ? " selected" : ""}"><span class="cand-num">${i + 1}</span><span>${esc(applyShift(w, shift))}</span></div>`,
          )
          .join("");
        if (cands.length > 9) {
          // 9 件より先は、選んでいる位置を中心に見せる
          if (sel >= 9) {
            pop.innerHTML += `<div class="cand-row selected"><span class="cand-num">${sel + 1}</span><span>${esc(applyShift(cands[sel], shift))}</span></div>`;
          }
          pop.innerHTML += `<div class="cand-more">${sel + 1} / ${cands.length}</div>`;
        }
      }
      wrapEl.appendChild(pop);
      const comp = editorEl.querySelector('[data-ph="comp"]') as HTMLElement;
      const wr = wrapEl.getBoundingClientRect();
      const cr = comp.getBoundingClientRect();
      pop.style.left = `${Math.max(0, Math.min(cr.left - wr.left, wr.width - pop.offsetWidth))}px`;
      pop.style.top = `${cr.bottom - wr.top + 4}px`;
    }
    shiftEl.textContent =
      { off: "", shift: "⇧ Shift（次の 1 語だけ大文字）", caps: "⇧⇧ Caps（空白・記号まで大文字）", capsLock: "⇪ CAPS（もう一度 LT で解除）" }[shift] +
      (notice ? ` ${notice}` : "");
    shiftEl.classList.toggle("ph-notice", !!notice);
    renderGuide();
  }

  function renderGuide() {
    const { dir, lb, rt, faces } = padState;
    const p = preview(dir, lb, rt);
    const cell = (f: FaceName) => {
      const r = p[f];
      const main = !r ? "" : r.kind === "char" ? r.ch : r.phoneme.label;
      const ex = r && r.kind === "phoneme" ? r.phoneme.example : "";
      return `<div class="ph-btn ph-btn-${f}${faces.has(f) ? " ph-on" : ""}${r ? "" : " ph-empty"}">
        <span class="ph-btn-name">${f}</span><span class="ph-btn-main">${esc(main)}</span><span class="ph-btn-ex">${esc(ex)}</span></div>`;
    };
    const held = [rt ? "RT（母音）" : "", lb ? "LB" : "", dir !== "none" ? ({ left: "←", up: "↑", right: "→", down: "↓" } as Record<Dir, string>)[dir] : ""]
      .filter(Boolean)
      .join(" + ");
    guideEl.innerHTML = `
      <p class="ph-row"><b>${esc(rowName(dir, lb, rt))}</b> <span class="ph-held">${esc(held || "何も押さえていない")}</span></p>
      <div class="ph-face">${FACE_ORDER.map(cell).join("")}</div>`;
  }

  $("copy").addEventListener("click", () => {
    void navigator.clipboard?.writeText(text).then(
      () => ((statusEl.textContent = "本文をコピーしました"), undefined),
      () => ((statusEl.textContent = "コピーできませんでした"), undefined),
    );
  });
  // 確認はページの中で: 1 回目で「もう一度押すと消えます」に変わり、3 秒のうちにもう一度押すと消える
  // （confirm() は埋め込み表示では出ないことがある）
  const clearEl = $<HTMLButtonElement>("clear");
  let clearArmed: ReturnType<typeof setTimeout> | null = null;
  clearEl.addEventListener("click", () => {
    if (text && !clearArmed) {
      clearEl.textContent = "もう一度押すと消えます";
      clearArmed = setTimeout(() => {
        clearArmed = null;
        clearEl.textContent = "本文を消す";
      }, 3000);
      return;
    }
    if (clearArmed) clearTimeout(clearArmed);
    clearArmed = null;
    clearEl.textContent = "本文を消す";
    text = "";
    save();
    render();
  });

  render();
  const pad = startPad({ onEvent, onState, getGamepads: opts.getGamepads });

  return {
    text: () => text,
    composing: () => composing.map((p) => p.id),
    candidates: () => ({ list: [...cands], selected: sel }),
    stop: () => pad.stop(),
  };
}

// フォニックス入力（ゲームパッド版）の本体: 打ちかけの音素・候補ポップアップ・本文・案内図。
// 仕様 = docs/phonics-gamepad.md。
//
// 本文はこのモジュールが持つ文字列と、その中のキャレット位置。物理キーボードと範囲選択は扱わない。
// 左スティックは日本語版のゲームパッドに合わせる: 打ちかけがあれば候補の送り・戻し、無ければカーソル移動。

import { applyShift, candidates, loadDict, suggestions, type PhonicsDict, type ShiftState, type Suggestion } from "./engine";
import { CONSONANTS, FACE_ORDER, SCHWA, VOWELS, preview, resolve, rowName, type Dir, type FaceName, type Phoneme } from "./layout";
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
  /** キャレットの位置（本文の何文字目の前か） */
  caret(): number;
  /** 打ちかけの音素 id */
  composing(): string[];
  /** 今の候補（完全一致）と選択位置（サジェストまで通し番号。-1 = 何も選んでいない）、サジェスト */
  candidates(): { list: string[]; selected: number; suggestions: string[] };
  stop(): void;
}

/** 音素 id → フォニックス風の表示（サジェストの「残りの音」用） */
const LABEL = new Map<string, string>();
for (const rows of [CONSONANTS.plain, CONSONANTS.lb, VOWELS])
  for (const row of Object.values(rows)) for (const p of Object.values(row ?? {})) if (p && !LABEL.has(p.id)) LABEL.set(p.id, p.label);
// AH は cup の u と ə の両方。残りの音では弱い母音のことが多いので ə と見せる（RT の単押しでも cup の u でも同じ音が入る）
LABEL.set("AH", "ə");

const ARROW: Record<Dir, string> = { none: "", left: "←", up: "↑", right: "→", down: "↓" };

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
    <div class="ph-gp" data-ph="guide"></div>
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
  let caret = text.length;
  let composing: Phoneme[] = [];
  let cands: string[] = [];
  /** 打ちかけの音に前方一致する語（3 音素から、5 件まで）。完全一致の候補の後ろに並ぶ */
  let sugg: Suggestion[] = [];
  /** 選んでいる位置（完全一致の候補 → サジェストの通し番号）。完全一致が無いときは -1 = 何も選んでいない */
  let sel = 0;
  const picks = () => [...cands, ...sugg.map((s) => s.word)];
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
    const ids = composing.map((p) => p.id);
    cands = dict ? candidates(dict, ids) : [];
    sugg = dict ? suggestions(dict, ids, cands) : [];
    // 完全一致が無ければ何も選ばない: 右スティック↓ では確定せず、左スティック↓ でサジェストを選んでから確定する
    sel = cands.length > 0 ? 0 : -1;
  };

  /** キャレットの位置に入れる */
  const insert = (s: string) => {
    text = text.slice(0, caret) + s + text.slice(caret);
    caret += s.length;
    save();
  };
  /** キャレットの直前の 1 文字を s に差し替える（右スティック↓ の 2 回目・3 回目） */
  const replaceBefore = (s: string) => {
    text = text.slice(0, caret - 1) + s + text.slice(caret);
    save();
  };

  /** 打ちかけを確定する。候補が無ければ確定せずに false */
  const commitWord = (): boolean => {
    if (composing.length === 0) return true;
    const w = sel >= 0 ? picks()[sel] : undefined;
    if (!w) {
      notice =
        sugg.length > 0
          ? "この音で終わる語はありません。続きを打つか、左スティック↓ でサジェストを選んでください"
          : "この音の並びの語が辞書にありません。右スティック← で直してください";
      return false;
    }
    insert(applyShift(w, shift));
    if (shift === "shift") shift = "off";
    composing = [];
    cands = [];
    sugg = [];
    sel = 0;
    return true;
  };

  /** 空白・記号では、スマート Caps（2 回押し）が解ける */
  const releaseSmartCaps = () => {
    if (shift === "caps" || shift === "shift") shift = "off";
  };

  /** 見た目の行で上・下へ。キャレットの位置から 1 行ぶん上下の点に一番近い文字の位置を探す */
  const verticalMove = (dir: "up" | "down") => {
    const caretEl = editorEl.querySelector(".ph-caret") as HTMLElement | null;
    if (!caretEl) return;
    const r = caretEl.getBoundingClientRect();
    const lh = parseFloat(getComputedStyle(editorEl).lineHeight) || r.height || 20;
    const x = r.left + 1;
    const y = dir === "up" ? r.top - lh / 2 : r.bottom + lh / 2;
    const er = editorEl.getBoundingClientRect();
    if (y < er.top) return void (caret = 0);
    if (y > er.bottom) return void (caret = text.length);
    const hit = pointToOffset(x, y);
    if (hit !== null) caret = hit;
  };
  /** 画面上の点 → 本文の何文字目か（打ちかけ・キャレットの span は除いて数える） */
  const pointToOffset = (x: number, y: number): number | null => {
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    let node: Node | null = null;
    let off = 0;
    const pos = doc.caretPositionFromPoint?.(x, y);
    if (pos) {
      node = pos.offsetNode;
      off = pos.offset;
    } else {
      const range = doc.caretRangeFromPoint?.(x, y);
      if (range) {
        node = range.startContainer;
        off = range.startOffset;
      }
    }
    if (!node) return null;
    const span = (node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element))?.closest("[data-part]");
    if (!span) return null;
    const part = span.getAttribute("data-part");
    if (part === "before") return Math.min(off, caret);
    if (part === "after") return caret + off;
    return null;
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
          } else if (caret > 0) {
            text = text.slice(0, caret - 1) + text.slice(caret);
            caret--;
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
          if (quick && tapStage === 1 && text[caret - 1] === " ") {
            replaceBefore(".");
            tapStage = 2;
          } else if (quick && tapStage === 2 && text[caret - 1] === ".") {
            replaceBefore(",");
            tapStage = 0;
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
        if (composing.length > 0) {
          // 打ちかけがあるとき: ↓ ↑ で候補を送る・戻す（← → は何もしない。英語は 1 語が 1 文節）
          const total = cands.length + sugg.length;
          if (!e.repeat && total > 0 && (e.dir === "down" || e.dir === "up")) {
            if (sel < 0) sel = e.dir === "down" ? 0 : total - 1;
            else sel = (sel + (e.dir === "down" ? 1 : total - 1)) % total;
          }
        } else if (e.dir === "left") {
          caret = Math.max(0, caret - 1);
        } else if (e.dir === "right") {
          caret = Math.min(text.length, caret + 1);
        } else {
          verticalMove(e.dir);
        }
        break;
      case "l3":
        // 打ちかけがあれば空白を付けずに確定、無ければ改行（日本語版のゲームパッドの L3 と同じ）
        if (composing.length > 0) commitWord();
        else insert("\n");
        break;
      case "rtTap":
        composing.push(SCHWA);
        recompute();
        break;
      case "start":
        composing = [];
        cands = [];
        sugg = [];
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
      `<span class="ph-text" data-part="before">${esc(text.slice(0, caret))}</span>` +
      (composing.length ? `<span class="seg-yomi ph-comp" data-ph="comp">${comp}</span>` : "") +
      `<span class="ph-caret" aria-hidden="true"></span>` +
      `<span class="ph-text" data-part="after">${esc(text.slice(caret))}</span>`;
    wrapEl.querySelector(".candidates")?.remove();
    if (composing.length) {
      const pop = document.createElement("div");
      pop.className = "candidates ph-cands";
      const row = (w: string, i: number) =>
        `<div class="cand-row${i === sel ? " selected" : ""}"><span class="cand-num">${i + 1}</span><span>${esc(applyShift(w, shift))}</span></div>`;
      let html = "";
      if (cands.length === 0) {
        html = `<div class="cand-row ph-none">${sugg.length ? "（この音で終わる語はありません）" : "（候補なし）"}</div>`;
      } else {
        html = cands.slice(0, 9).map(row).join("");
        // 9 件より先は、選んでいる位置だけ見せる
        if (sel >= 9 && sel < cands.length) html += row(cands[sel], sel);
        if (cands.length > 9) html += `<div class="cand-more">${Math.min(sel, cands.length - 1) + 1} / ${cands.length}</div>`;
      }
      if (sugg.length) {
        // サジェスト: 区切り線の下に、薄い色で。残りの音をフォニックス風の文字で添える（あとこう打てば出る）
        html += `<div class="cand-divider"></div>`;
        html += sugg
          .map((s, j) => {
            const i = cands.length + j;
            const rest = s.rest.map((id) => esc(LABEL.get(id) ?? id.toLowerCase())).join("·");
            return `<div class="cand-row ph-sugg${i === sel ? " selected" : ""}"><span class="cand-num">${i + 1}</span><span>${esc(applyShift(s.word, shift))}</span><span class="ph-rest">…${rest}</span></div>`;
          })
          .join("");
      }
      pop.innerHTML = html;
      wrapEl.appendChild(pop);
      const compEl = editorEl.querySelector('[data-ph="comp"]') as HTMLElement;
      const wr = wrapEl.getBoundingClientRect();
      const cr = compEl.getBoundingClientRect();
      pop.style.left = `${Math.max(0, Math.min(cr.left - wr.left, wr.width - pop.offsetWidth))}px`;
      pop.style.top = `${cr.bottom - wr.top + 4}px`;
    }
    shiftEl.textContent =
      { off: "", shift: "⇧ Shift（次の 1 語だけ大文字）", caps: "⇧⇧ Caps（空白・記号まで大文字）", capsLock: "⇪ CAPS（もう一度 LT で解除）" }[shift] +
      (notice ? ` ${notice}` : "");
    shiftEl.classList.toggle("ph-notice", !!notice);
    renderGuide();
  }

  /**
   * 案内図（日本語版のゲームパッドの図にならう）: 左から、左スティック・LT/LB と十字キー・いま押すと入る音・
   * RB/RT とフェイスボタン・右スティックの順に横に並べる（実物の左右と同じ側）。押しているボタンは光る。
   */
  function renderGuide() {
    const { dir, lb, rt, lt, faces, lDir = "none", rDir = "none", l3 = false, start = false } = padState;
    const p = preview(dir, lb, rt);
    const on = (b: boolean) => (b ? " ph-gp-on" : "");
    const labelOf = (f: FaceName) => {
      const r = p[f];
      if (!r) return { main: "", ex: "" };
      return r.kind === "char" ? { main: r.ch, ex: "" } : { main: r.phoneme.label, ex: r.phoneme.example };
    };
    // 十字キーの各マス: その方向を押さえたときにフェイスボタンで入る音を、フェイスボタンと同じ向きに並べる
    // （左 = X、上 = Y、右 = B、下 = A。RB の音がある行は右上に添える）。LB・RT を押すとマスの中身も変わる
    const dp = (d: Dir) => {
      const m = preview(d, lb, rt);
      const lab = (f: FaceName) => {
        const r = m[f];
        return !r ? "" : r.kind === "char" ? r.ch : r.phoneme.label;
      };
      const any = FACE_ORDER.some((f) => m[f]);
      const cell = (f: FaceName) => `<span class="ph-gp-m ph-gp-m-${f}">${esc(lab(f))}</span>`;
      return `<div class="ph-gp-dpad${d === "none" ? " ph-gp-dmid" : ""}${on(dir === d)}${any ? "" : " ph-gp-empty"}" title="${esc(rowName(d, lb, rt))}">
        ${FACE_ORDER.map(cell).join("")}</div>`;
    };
    const face = (f: FaceName) => {
      const { main, ex } = labelOf(f);
      return `<div class="ph-gp-face${on(faces.has(f))}${main ? "" : " ph-gp-empty"}"><b>${esc(main)}</b><small>${esc(ex)}</small></div>`;
    };
    const shoulder = (name: string, label: string, pressed: boolean, cls = "") =>
      `<div class="ph-gp-sh${on(pressed)}${cls}"><b>${esc(label)}</b><small>${name}</small></div>`;
    const rb = labelOf("RB");
    const shiftLabel = { off: "Shift", shift: "⇧", caps: "⇧⇧", capsLock: "⇪" }[shift];
    // 中央: 押しているボタンの音（押していなければ、行の名前だけ）
    const pressedFace = FACE_ORDER.find((f) => faces.has(f));
    const big = pressedFace ? labelOf(pressedFace) : { main: "", ex: "" };
    const composingNow = composing.length > 0;
    const ls = composingNow
      ? { up: "前", down: "次", left: "", right: "" }
      : { up: "↑", down: "↓", left: "←", right: "→" };
    const stick = (title: string, d: Dir, labels: Record<"up" | "down" | "left" | "right", string>, center: string, centerOn: boolean) => `
      <div class="ph-gp-stick"><span class="ph-gp-cap">${title}</span>
        <div class="ph-gp-grid">
          <i></i><div class="ph-gp-s${on(d === "up")}">${esc(labels.up)}</div><i></i>
          <div class="ph-gp-s${on(d === "left")}">${esc(labels.left)}</div><div class="ph-gp-s ph-gp-mid${on(centerOn)}">${esc(center)}</div><div class="ph-gp-s${on(d === "right")}">${esc(labels.right)}</div>
          <i></i><div class="ph-gp-s${on(d === "down")}">${esc(labels.down)}</div><i></i>
        </div></div>`;
    guideEl.innerHTML = `
      <div class="ph-gp-fig">
        ${stick("左スティック", lDir, ls, composingNow ? "確定" : "改行", l3)}
        <div class="ph-gp-col">
          <div class="ph-gp-shs">${shoulder("LB", rt ? "" : "有声", lb, rt ? " ph-gp-empty" : "")}${shoulder("LT", shiftLabel, lt)}</div>
          <div class="ph-gp-grid ph-gp-dgrid">
            <i></i>${dp("up")}<i></i>
            ${dp("left")}${dp("none")}${dp("right")}
            <i></i>${dp("down")}<i></i>
          </div>
        </div>
        <div class="ph-gp-preview">
          <span class="ph-gp-row">${esc(rowName(dir, lb, rt))}</span>
          <span class="ph-gp-big${pressedFace ? " ph-gp-lit" : ""}">${esc(big.main || "　")}</span>
          <span class="ph-gp-ex">${esc(big.ex)}</span>
          <span class="ph-gp-badge${rt ? " ph-gp-show" : ""}">母音</span>
        </div>
        <div class="ph-gp-col">
          <div class="ph-gp-shs">${shoulder("RT", "母音/ə", rt)}${shoulder("RB", rb.main, faces.has("RB"))}</div>
          <div class="ph-gp-grid">
            <i></i>${face("Y")}<i></i>
            ${face("X")}<div class="ph-gp-face ph-gp-mid"></div>${face("B")}
            <i></i>${face("A")}<i></i>
          </div>
        </div>
        ${stick("右スティック", rDir, { up: "'", down: "␣.,", left: "BS", right: "/" }, "", false)}
      </div>
      <p class="ph-gp-guide">
        <span>RT 単押し = ə</span><span>LT = Shift / Caps（長押し CAPS）</span>
        <span>L3 押し込み = ${composingNow ? "空白なしで確定" : "改行"}</span><span${start ? ' class="ph-gp-on-text"' : ""}>Start = 打ちかけを取り消す</span>
        <span>押さえ方：${esc([rt ? "RT" : "", lb ? "LB" : "", ARROW[dir]].filter(Boolean).join(" + ") || "なし")}</span>
      </p>`;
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
    caret = 0;
    save();
    render();
  });

  render();
  const pad = startPad({ onEvent, onState, getGamepads: opts.getGamepads, repeatLStick: () => composing.length === 0 });

  return {
    text: () => text,
    caret: () => caret,
    composing: () => composing.map((p) => p.id),
    candidates: () => ({ list: [...cands], selected: sel, suggestions: sugg.map((s) => s.word) }),
    stop: () => pad.stop(),
  };
}

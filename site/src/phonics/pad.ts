// ゲームパッドの読み取り（Gamepad API の polling）。割り当ての意味は持たず、
// 「何を押さえたまま、どの右手のボタンを押したか」とスティック・LT・Start の出来事を渡す。
// gamepad-engine（日本語版）は同梱の成果物で手を入れられないので、英語版はここで別に読む。

import { FACE, FACE_ORDER, type Dir, type FaceName } from "./layout";

export type PadEvent =
  | { t: "face"; face: FaceName; dir: Dir; lb: boolean; rt: boolean }
  | { t: "rstick"; dir: Exclude<Dir, "none"> }
  | { t: "lstick"; dir: Exclude<Dir, "none">; repeat: boolean }
  /** 左スティックの押し込み（打ちかけがあれば空白なしで確定、なければ改行） */
  | { t: "l3" }
  | { t: "lt"; kind: "tap" | "long" }
  | { t: "start" }
  /** RT を押して、母音のボタンを押さずに離した（ə を 1 つ入れる。押していた時間は見ない） */
  | { t: "rtTap" };

export interface PadState {
  connected: boolean;
  /** ブラウザがゲームパッドの読み取りを許していない（埋め込み表示の Permissions Policy など） */
  blocked?: boolean;
  name: string | null;
  dir: Dir;
  lb: boolean;
  rt: boolean;
  lt: boolean;
  /** 押されている右手のボタン */
  faces: Set<FaceName>;
  /** 案内図のハイライト用: スティックの向き・押し込み・Start */
  lDir?: Dir;
  rDir?: Dir;
  l3?: boolean;
  start?: boolean;
}

const LB = 4;
const LT = 6;
const RT = 7;
const START = 9;
const L3 = 10;
const D_UP = 12;
const D_DOWN = 13;
const D_LEFT = 14;
const D_RIGHT = 15;
/** LT の長押し（永続 Caps Lock）の閾値。GiME と同じ 0.5 秒 */
const LT_LONG_MS = 500;
/** スティックを倒したとみなす量と、戻したとみなす量 */
const STICK_ON = 0.6;
const STICK_OFF = 0.3;
/** 左スティックのキーリピート（打ちかけが無いときのカーソル移動だけ）。日本語版のゲームパッドと同じ値 */
const LS_REPEAT_DELAY_MS = 400;
const LS_REPEAT_INTERVAL_MS = 85;

function pressed(gp: Gamepad, i: number): boolean {
  const b = gp.buttons[i];
  return !!b && (b.pressed || b.value > 0.5);
}

function dirOf(gp: Gamepad): Dir {
  if (pressed(gp, D_LEFT)) return "left";
  if (pressed(gp, D_UP)) return "up";
  if (pressed(gp, D_RIGHT)) return "right";
  if (pressed(gp, D_DOWN)) return "down";
  return "none";
}

/** スティックの向き（倒していなければ none。斜めは大きいほうの軸） */
function stickDir(x: number, y: number, on: boolean): Dir {
  const m = Math.max(Math.abs(x), Math.abs(y));
  if (m < (on ? STICK_OFF : STICK_ON)) return "none";
  if (Math.abs(x) >= Math.abs(y)) return x < 0 ? "left" : "right";
  return y < 0 ? "up" : "down";
}

export interface PadController {
  stop(): void;
}

export function startPad(opts: {
  onEvent: (e: PadEvent) => void;
  onState: (s: PadState) => void;
  /** テスト用: navigator.getGamepads の差し替え */
  getGamepads?: () => (Gamepad | null)[];
  /** 左スティックを倒しっぱなしにしたとき繰り返すか（打ちかけが無いときだけ true を返す） */
  repeatLStick?: () => boolean;
}): PadController {
  const getPads = opts.getGamepads ?? (() => (navigator.getGamepads ? Array.from(navigator.getGamepads()) : []));
  let raf = 0;
  let stopped = false;
  const prevFace = new Set<FaceName>();
  let prevStart = false;
  let prevRt = false;
  /** RT を押している間に右手のボタンを押したか */
  let rtUsed = false;
  let ltDownAt: number | null = null;
  let ltLongFired = false;
  let rDir: Dir = "none";
  let lDir: Dir = "none";
  let lRepeatAt = 0;
  let prevL3 = false;
  let lastStateKey = "";

  const tick = () => {
    if (stopped) return;
    raf = requestAnimationFrame(tick);
    let pads: (Gamepad | null)[];
    try {
      pads = getPads();
    } catch {
      // Permissions Policy で gamepad が許されていない枠の中では getGamepads() が SecurityError を投げる
      emitState({ connected: false, blocked: true, name: null, dir: "none", lb: false, rt: false, lt: false, faces: new Set() });
      return;
    }
    const gp = pads.find((p): p is Gamepad => !!p && p.connected !== false) ?? null;
    if (!gp) {
      emitState({ connected: false, name: null, dir: "none", lb: false, rt: false, lt: false, faces: new Set() });
      return;
    }
    const dir = dirOf(gp);
    const lb = pressed(gp, LB);
    const rt = pressed(gp, RT);
    const lt = pressed(gp, LT);
    const faces = new Set<FaceName>();
    for (const f of FACE_ORDER) if (pressed(gp, FACE[f])) faces.add(f);

    // 右手のボタン: 押した瞬間に、そのとき押さえているものと組み合わせて 1 つ出す
    for (const f of FACE_ORDER) {
      if (faces.has(f) && !prevFace.has(f)) {
        if (rt) rtUsed = true;
        opts.onEvent({ t: "face", face: f, dir, lb, rt });
      }
    }
    // RT の単押し: 押してから離すまでに右手のボタンを押していなければ ə
    if (rt && !prevRt) rtUsed = false;
    if (!rt && prevRt && !rtUsed) opts.onEvent({ t: "rtTap" });
    prevRt = rt;
    prevFace.clear();
    for (const f of faces) prevFace.add(f);

    // LT: 単押し = 巡回、0.5 秒以上 = 永続 Caps Lock（押している間に閾値を越えた時点で 1 回）
    const now = performance.now();
    if (lt && ltDownAt === null) {
      ltDownAt = now;
      ltLongFired = false;
    } else if (lt && ltDownAt !== null && !ltLongFired && now - ltDownAt >= LT_LONG_MS) {
      ltLongFired = true;
      opts.onEvent({ t: "lt", kind: "long" });
    } else if (!lt && ltDownAt !== null) {
      if (!ltLongFired) opts.onEvent({ t: "lt", kind: "tap" });
      ltDownAt = null;
    }

    const start = pressed(gp, START);
    if (start && !prevStart) opts.onEvent({ t: "start" });
    prevStart = start;

    // スティック: 向きに入った瞬間に 1 回
    const r = stickDir(gp.axes[2] ?? 0, gp.axes[3] ?? 0, rDir !== "none");
    if (r !== "none" && r !== rDir) opts.onEvent({ t: "rstick", dir: r });
    rDir = r;
    const l = stickDir(gp.axes[0] ?? 0, gp.axes[1] ?? 0, lDir !== "none");
    if (l !== "none" && l !== lDir) {
      opts.onEvent({ t: "lstick", dir: l, repeat: false });
      lRepeatAt = now + LS_REPEAT_DELAY_MS;
    } else if (l !== "none" && now >= lRepeatAt && (opts.repeatLStick?.() ?? false)) {
      opts.onEvent({ t: "lstick", dir: l, repeat: true });
      lRepeatAt = now + LS_REPEAT_INTERVAL_MS;
    }
    lDir = l;

    const l3 = pressed(gp, L3);
    if (l3 && !prevL3) opts.onEvent({ t: "l3" });
    prevL3 = l3;

    emitState({ connected: true, name: gp.id, dir, lb, rt, lt, faces, lDir: l, rDir: r, l3, start });
  };

  function emitState(s: PadState) {
    const key = `${s.connected}|${s.blocked}|${s.name}|${s.dir}|${s.lb}|${s.rt}|${s.lt}|${[...s.faces].join()}|${s.lDir}|${s.rDir}|${s.l3}|${s.start}`;
    if (key === lastStateKey) return;
    lastStateKey = key;
    opts.onState(s);
  }

  raf = requestAnimationFrame(tick);
  return {
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
    },
  };
}

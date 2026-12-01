#!/usr/bin/env python3
"""フォニックス入力（/phonics/）の辞書を作る。

発音の並び → 綴りの候補（並べ替え済み）の JSON を書き出す。生成物はリポジトリに
コミットするので、`npm run build` はこのスクリプトを呼ばない（Python も要らない）。

    python3 site/scripts/phonics/build-dict.py \
        --cmudict path/to/cmudict.dict \
        --scowl path/to/scowl-2020.12.07/final \
        --out site/public/phonics/dict.json

入力:
  - CMU Pronouncing Dictionary（cmudict.dict。BSD 系。https://github.com/cmusphinx/cmudict）
  - SCOWL 2020.12.07 の final/（語彙と「ありふれ度」の段階。https://wordlist.aspell.net/）
  - 同じディレクトリの priority.txt（同音語の優先順。手書き）

キーの作り方（engine.ts の keyOf() と同じ規則にすること）:
  - 強勢の数字を落とす
  - 母音の直後の R は、r のついた母音 1 つにまとめる（AA R → AAR など。ER はそのまま）
  - Y UW は UW にまとめる。u_e（長い u）は oo（moon）と yoo（use）の両方の音で、どちらも同列に当たる。
    y を付けて打っても、付けずに打っても同じキーになる（using = u_e z i ng、cute = k u_e t）
  - 「reduced」側のキーは、強勢のない母音（数字 0）を AH（ə）に寄せたもの。
    曖昧母音を ə で打っても当たるようにする。ゆるい照合で、候補は exact の後ろに並ぶ

levels: SCOWL の段階ごとの語の一覧。サジェスト（前方一致）で、発音の違う語どうしを並べるのに使う。

候補の並び: 優先順の指定 → SCOWL の段階（小さいほどありふれた語。大文字の語は +30）→ 主発音か → 短い順 → 綴り順。
"""
import argparse
import json
import re
from collections import defaultdict
from pathlib import Path

VOWELS = {"AA", "AE", "AH", "AO", "AW", "AY", "EH", "ER", "EY", "IH", "IY", "OW", "OY", "UH", "UW"}
R_MERGE = {"AA", "AO", "EH", "IH", "UH"}  # + R → AAR AOR EHR IHR UHR
# SCOWL の段階のうち語彙に入れるもの（大きいほど稀な語。60 で約 10 万語）
DEFAULT_MAX_LEVEL = 60
LEVELS = [10, 20, 35, 40, 50, 55, 60, 70, 80, 95]
UPPER_PENALTY = 30
WORD_RE = re.compile(r"^[A-Za-z]+(?:'[a-z]+)?$")


def key_of(phones, reduce=False):
    out = []
    for p in phones:
        base = re.sub(r"\d", "", p)
        stress = p[-1] if p[-1].isdigit() else None
        if base == "R" and out and out[-1] in R_MERGE:
            out[-1] += "R"
            continue
        if reduce and base in VOWELS and stress == "0" and base != "ER":
            base = "AH"
        if base == "UW" and out and out[-1] == "Y":
            out[-1] = "UW"  # u_e は oo と yoo の両方（y の有無を問わない）
            continue
        out.append(base)
    return " ".join(out)


def load_scowl(final_dir: Path, max_level: int):
    level = {}  # 表記 → 最小の段階
    for lv in LEVELS:
        if lv > max_level:
            break
        for kind in ("words", "upper", "contractions"):
            for region in ("english", "american"):
                f = final_dir / f"{region}-{kind}.{lv}"
                if not f.exists():
                    continue
                for w in f.read_text(encoding="latin-1").split("\n"):
                    w = w.strip()
                    if not w or not WORD_RE.match(w):
                        continue
                    # 大文字の語（固有名・曜日・月・国名など）は、同じ発音の普通の語より後ろに並べる
                    level.setdefault(w, lv + (UPPER_PENALTY if kind == "upper" and w != "I" else 0))
    return level


def load_cmudict(path: Path):
    pron = defaultdict(list)
    for line in path.read_text(encoding="utf-8").split("\n"):
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        head, *phones = line.split()
        word = re.sub(r"\(\d+\)$", "", head)
        pron[word].append(phones)
    return pron


def load_priority(path: Path):
    rank = {}
    for line in path.read_text(encoding="utf-8").split("\n"):
        if not line.strip() or line.startswith("#"):
            continue
        for i, w in enumerate(line.split()):
            rank.setdefault(w, i)
    return rank


def build(cmudict: Path, scowl: Path, max_level: int):
    level = load_scowl(scowl, max_level)
    pron = load_cmudict(cmudict)
    prio = load_priority(Path(__file__).with_name("priority.txt"))
    exact = defaultdict(dict)
    reduced = defaultdict(dict)
    for word, lv in level.items():
        prons = pron.get(word.lower())
        if not prons:
            continue
        for vi, phones in enumerate(prons):
            sort = (prio.get(word, 99), lv, vi > 0, len(word), word)
            k = key_of(phones)
            if word not in exact[k] or sort < exact[k][word]:
                exact[k][word] = sort
            r = key_of(phones, reduce=True)
            if r != k and (word not in reduced[r] or sort < reduced[r][word]):
                reduced[r][word] = sort
    def ordered(v):
        # 大文字と小文字だけが違う語（I と i、Mark と mark）は、先に並ぶほうだけ残す
        out, seen = [], set()
        for w, _ in sorted(v.items(), key=lambda x: x[1]):
            if w.lower() not in seen:
                seen.add(w.lower())
                out.append(w)
        return out

    pack = lambda m: {k: ordered(v) for k, v in sorted(m.items())}
    exact_packed = pack(exact)
    # 発音の違う語どうしを並べる（打ちかけの音に前方一致するサジェスト）ための、語のありふれ度。
    # SCOWL の段階（大文字の語は +UPPER_PENALTY）ごとに語をまとめる: {"10": ["a", "about", ...], ...}
    levels = defaultdict(list)
    for w in sorted({w for v in exact_packed.values() for w in v}):
        levels[str(level[w])].append(w)
    return {
        "format": "phonics-dict-1",
        "source": "CMU Pronouncing Dictionary + SCOWL 2020.12.07 (max level %d) + priority.txt" % max_level,
        "exact": exact_packed,
        "reduced": pack(reduced),
        "levels": dict(sorted(levels.items(), key=lambda x: int(x[0]))),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cmudict", type=Path, required=True)
    ap.add_argument("--scowl", type=Path, required=True, help="SCOWL の final/ ディレクトリ")
    ap.add_argument("--max-level", type=int, default=DEFAULT_MAX_LEVEL)
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    d = build(a.cmudict, a.scowl, a.max_level)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(d, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    words = {w for v in d["exact"].values() for w in v}
    print(f"{a.out}: {len(words)} 語, キー {len(d['exact'])} + reduced {len(d['reduced'])}, {a.out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()

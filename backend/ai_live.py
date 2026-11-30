import json
import os
import re
import sqlite3
import threading
import time
from collections import deque

from wordfreq import zipf_frequency

from ai_gaps import DB_PATH, MIN_ZIPF
from ai_generate import OUT, ask_model, build_prompt, existing_meanings, parse_json, validate

# Opt-in: needs AI_ON_DEMAND=1 and a key / 環境変数が両方あるときだけ有効
ENABLED = os.environ.get("AI_ON_DEMAND") == "1" and bool(os.environ.get("GEMINI_API_KEY"))
MAX_PER_MINUTE = 10     # API calls per minute / 1分あたりの最大呼び出し数
RETRY_AFTER = 300       # seconds before retrying a failed word / 失敗した単語を再試行するまでの秒数
WORD_OK = re.compile(r"[a-z][a-z' \-]{1,30}")

_lock = threading.Lock()
_inflight = set()
_failed = {}
_calls = deque()


def worth_generating(word: str, missing: bool) -> bool:
    # missing=True: nothing found at all. False: has meanings, lacks examples.
    # missing=True: 全く見つからない。False: 意味はあるが例文がない
    if not ENABLED or not WORD_OK.fullmatch(word) or len(word.split()) > 3:
        return False
    if not missing and (" " in word or zipf_frequency(word, "en") < MIN_ZIPF):
        return False
    return True


def _load():
    return json.loads(OUT.read_text("utf-8")) if OUT.exists() else {}


def _save(store):
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(store, ensure_ascii=False, indent=2, sort_keys=True), "utf-8")
    os.replace(tmp, OUT)


def _write_db(word, entry):
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("""CREATE TABLE IF NOT EXISTS ai_senses (
            id INTEGER PRIMARY KEY, word TEXT NOT NULL, type TEXT NOT NULL,
            meanings TEXT NOT NULL, position INTEGER NOT NULL)""")
        conn.execute("""CREATE TABLE IF NOT EXISTS ai_examples (
            id INTEGER PRIMARY KEY, word TEXT NOT NULL,
            english TEXT NOT NULL, japanese TEXT NOT NULL)""")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_senses_word ON ai_senses(word)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_examples_word ON ai_examples(word)")
        conn.execute("DELETE FROM ai_senses WHERE word = ?", (word,))
        conn.execute("DELETE FROM ai_examples WHERE word = ?", (word,))
        if entry.get("status") in ("ai", "approved"):
            for pos, s in enumerate(entry["senses"]):
                conn.execute(
                    "INSERT INTO ai_senses (word, type, meanings, position) VALUES (?, ?, ?, ?)",
                    (word, s["type"], json.dumps(s["meanings"], ensure_ascii=False), pos),
                )
            for ex in entry["examples"]:
                conn.execute(
                    "INSERT INTO ai_examples (word, english, japanese) VALUES (?, ?, ?)",
                    (word, ex["english"], ex["japanese"]),
                )
        conn.commit()
    finally:
        conn.close()


def generate_word(word: str, context: str = ""):
    # Generate and save an entry. Safe to call from several requests at once.
    # 辞書エントリを生成して保存する。同時に呼ばれても安全
    with _lock:
        if word in _inflight or word in _load():
            return
        now = time.time()
        if now - _failed.get(word, 0) < RETRY_AFTER:
            return
        while _calls and now - _calls[0] > 60:
            _calls.popleft()
        if len(_calls) >= MAX_PER_MINUTE:
            return
        _calls.append(now)
        _inflight.add(word)

    try:
        conn = sqlite3.connect(DB_PATH)
        try:
            meanings = existing_meanings(conn, word)
        finally:
            conn.close()
        data = parse_json(ask_model(build_prompt(word, context, meanings), attempts=2))
        entry, why = validate(word, data)
    except Exception as e:
        with _lock:
            _failed[word] = time.time()
            _inflight.discard(word)
        print(f"AI generation failed for {word}: {e}")
        return

    with _lock:
        if entry:
            entry["gap"] = "live"
        result = entry or {"status": "rejected", "reason": why}
        store = _load()
        store[word] = result
        _save(store)
        _write_db(word, result)
        _inflight.discard(word)
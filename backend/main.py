import json
import sqlite3
from pathlib import Path
import re

from fastapi import BackgroundTasks, FastAPI, HTTPException
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from ai_live import generate_word, worth_generating
from text_utils import TYPE_JA, normalize, strip_possessive
from anki import AnkiError, add_card
from lemmatizer import (inflection_kind, lemmatize, noun_tokens, plural_lemma,
                        rule_lemma, verb_tokens)
from phrases import candidate_phrases
from html import escape
from seed import ENTRIES as CURATED

app = FastAPI(title="EasyRead API")

# CORS: lets the Chrome extension call this API
# CORS設定: Chrome拡張機能からこのAPIを呼び出せるようにする
app.add_middleware(
    CORSMiddleware,
    # Allow everything for the prototype; restrict before release
    # プロトタイプなので全て許可。公開前に制限する
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# Schemas: the contract with the frontend team (shape of the JSON we return)
# スキーマ: フロントエンド担当との約束（APIが返すJSONの形）
class Sense(BaseModel):
    # Part of speech (noun, verb, phrasal verb, ...) / 品詞
    type: str
    # Part of speech in Japanese (名詞, 動詞, ...) / 品詞の日本語
    type_ja: str = ""
    # Japanese meanings of this sense / この意味のまとまりの日本語訳のリスト
    meanings: list[str]


class Example(BaseModel):
    # English example sentence / 英語の例文
    english: str
    # Its Japanese translation / 例文の日本語訳
    japanese: str

class Inflection(BaseModel):
    # The word as written in the subtitle (for example "gave up")
    # 字幕に書かれていた形（例: "gave up"）
    form: str
    # Kind of inflection in English and Japanese / 活用の種類（英語・日本語）
    kind: str
    kind_ja: str


class LookupResult(BaseModel):
    word: str
    senses: list[Sense]
    examples: list[Example] = []
    ai_generated: bool = False
    # Set only when the word was an inflected form / 活用形のときだけ入る
    inflection: Inflection | None = None

# Path to the dictionary database / 辞書データベースのパス
DB_PATH = Path(__file__).parent / "database" / "dictionary.db"


@app.get("/")
def root():
    # Health check / サーバーが動いているかの確認用
    return {"message": "API is running"}


def find_senses(word: str):
    # One DB connection per request (routes run in separate threads)
    # リクエストごとにDB接続を開く（スレッド間で接続を共有しない）
    conn = sqlite3.connect(DB_PATH)
    try:
        rows = conn.execute(
            "SELECT type, meanings FROM senses WHERE word = ? ORDER BY position",
            (word,),
        ).fetchall()
        # meanings is stored as a JSON string, so decode it
        # meanings はJSON文字列で保存されているのでリストに戻す
        return [
            {"type": t, "type_ja": TYPE_JA.get(t, ""), "meanings": json.loads(m)}
            for t, m in rows
        ]
    finally:
        conn.close()


def find_examples(word: str):
    conn = sqlite3.connect(DB_PATH)
    try:
        rows = conn.execute(
            "SELECT english, japanese FROM examples WHERE word = ? ORDER BY id",
            (word,),
        ).fetchall()
        return [{"english": e, "japanese": j} for e, j in rows]
    except sqlite3.OperationalError:
        # examples table not created yet: return no examples
        # examples テーブルがまだ無い場合は例文なしで返す
        return []
    finally:
        conn.close()

def find_in_sentence(word: str, sentence: str):
    verbs = verb_tokens(sentence)
    nouns = noun_tokens(sentence)

    for phrase in candidate_phrases(sentence, word):
        words = phrase.split()
        first = words[0]

        options = [phrase]
        lemma = normalize(lemmatize(phrase))
        if lemma != phrase:
            options.append(lemma)

        for option in options:
            senses = find_senses(option)
            if not senses:
                continue

            is_phrase = " " in option
            is_phrasal = all(s["type"] == "phrasal verb" for s in senses)
            is_compound = (
                all(s["type"] == "noun" for s in senses)
                and all(w in nouns for w in words)
            )
            if is_phrase and option not in CURATED and not is_phrasal and not is_compound:
                continue

            if is_phrasal and first not in verbs:
                continue
            # Third value: the written form, only if it differs from the entry
            # 3つ目の値: 見出し語と違うときだけ、書かれていた形
            return option, senses, (phrase if option != phrase else "")
    return None

def has_verb(word: str) -> bool:
    return any(s["type"] == "verb" for s in find_senses(word))

def has_entry(word: str) -> bool:
    return bool(find_senses(word))
def prefer_lemma(clean: str):
    # If "clean" is an inflected form and its base form has an entry, use that
    # 活用形で、基本形に辞書エントリがあれば、基本形を優先する
    if clean in CURATED:
        return None

    # Single words: spelling rules first (staring -> stare)
    # 1語の場合: まずつづり規則で基本形を探す
    if " " not in clean:
        base = rule_lemma(clean, has_verb, has_entry)
        if base:
            return base, find_senses(base)
        base = plural_lemma(clean, has_entry)
        if base:
            return base, find_senses(base)

    lemma = normalize(lemmatize(clean))
    if lemma != clean:
        senses = find_senses(lemma)
        if senses:
            return lemma, senses
    return None

# All-caps acronyms (checked BEFORE lowercasing) / 大文字の略語（小文字化の前に判定する）
ACRONYMS = {
    "US": "united states", "U.S.": "united states",
    "USA": "united states", "U.S.A.": "united states",
    "UK": "united kingdom", "U.K.": "united kingdom",
    "EU": "european union",
    "UN": "united nations",
}

MISS_OK = re.compile(r"[a-z][a-z' \-]{1,30}")


def log_miss(word: str, sentence: str):
    # Remember words that were not found, so entries can be generated for them
    # 見つからなかった単語を記録する（後でAIで作るため）
    if not MISS_OK.fullmatch(word):
        return
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("CREATE TABLE IF NOT EXISTS misses "
                     "(word TEXT PRIMARY KEY, count INTEGER NOT NULL, context TEXT)")
        conn.execute(
            "INSERT INTO misses (word, count, context) VALUES (?, 1, ?) "
            "ON CONFLICT(word) DO UPDATE SET count = count + 1, "
            "context = COALESCE(NULLIF(?, ''), context)",
            (word, sentence[:200], sentence[:200]),
        )
        conn.commit()
    except sqlite3.Error:
        pass
    finally:
        conn.close()


def find_ai_senses(word: str):
    conn = sqlite3.connect(DB_PATH)
    try:
        rows = conn.execute(
            "SELECT type, meanings FROM ai_senses WHERE word = ? ORDER BY position", (word,)
        ).fetchall()
        return [{"type": t, "type_ja": TYPE_JA.get(t, ""), "meanings": json.loads(m)}
                for t, m in rows]
    except sqlite3.OperationalError:
        return []
    finally:
        conn.close()


def find_ai_examples(word: str):
    conn = sqlite3.connect(DB_PATH)
    try:
        rows = conn.execute(
            "SELECT english, japanese FROM ai_examples WHERE word = ? ORDER BY id", (word,)
        ).fetchall()
        return [{"english": e, "japanese": j} for e, j in rows]
    except sqlite3.OperationalError:
        return []
    finally:
        conn.close()


def get_examples(word: str):
    # Normal examples first; AI examples only if there are none
    # 通常の例文を優先し、なければAIの例文を使う
    examples = find_examples(word)
    if examples:
        return examples, False
    ai = find_ai_examples(word)
    return ai, bool(ai)
@app.get("/lookup", response_model=LookupResult)
def lookup(word: str, background_tasks: BackgroundTasks, sentence: str = ""):
    # "US" (capitals) means the country; "us" (lowercase) is the pronoun
    raw = word.strip().strip(",;:!?\"'()“”")
    key = ACRONYMS.get(raw)
    if key:
        senses = find_senses(key)
        if senses:
            return {"word": key, "senses": senses, "examples": find_examples(key)}

    clean = strip_possessive(normalize(word))
    written = ""     # the inflected form as written, if any / 活用形の元の形
    senses = []

    # 0) Phrase around the word, if the subtitle line was sent
    if sentence:
        hit = find_in_sentence(word, sentence)
        if hit:
            clean, senses, written = hit

    # 1) Inflected form with a base-form entry: use the base form
    if not senses:
        hit = prefer_lemma(clean)
        if hit:
            written = clean
            clean, senses = hit

    # 2) Otherwise the exact match
    if not senses:
        senses = find_senses(clean)

    # 3) Not found: AI entry (if enabled), else 404
    ai = False
    if not senses:
        if worth_generating(clean, missing=True):
            generate_word(clean, sentence)
        senses = find_ai_senses(clean)
        ai = bool(senses)
    if not senses:
        log_miss(clean, sentence)
        raise HTTPException(status_code=404, detail="Word not found")

    examples, ai_examples = get_examples(clean)
    if not examples and worth_generating(clean, missing=False):
        background_tasks.add_task(generate_word, clean, sentence)

    inflection = None
    if written and written != clean:
        inflection = {"form": written, **inflection_kind(written, sentence)}

    return {
        "word": clean,
        "senses": senses,
        "examples": examples,
        "ai_generated": ai or ai_examples,
        "inflection": inflection,
    }

def build_back(senses, examples, context=""):
    # Card back: all senses, then examples, then the subtitle line
    # カードの裏面: すべての意味、例文、字幕の1行の順に並べる
    parts = []
    for s in senses:
        label = s["type"]
        ja = TYPE_JA.get(label)
        title = f"{label} / {ja}" if ja else label
        parts.append(f"<b>{escape(title)}</b><br>{escape('、'.join(s['meanings']))}")
    back = "<br><br>".join(parts)

    if examples:
        ex = "<br><br>".join(
            f"{escape(e['english'])}<br>{escape(e['japanese'])}" for e in examples
        )
        back += "<hr>" + ex

    # Skip the subtitle line if it is already one of the examples
    # 字幕の1行が例文と同じなら、重複するので追加しない
    example_texts = {normalize(e["english"]) for e in examples}
    if context and normalize(context) not in example_texts:
        back += f"<hr><i>{escape(context)}</i>"
    return back

# Request body sent by the extension
# 拡張機能が送るリクエストの形
class AnkiCard(BaseModel):
    # The "word" field from /lookup (for example "give up")
    # /lookup が返した word（例: "give up"）
    word: str
    # Optional: only used if the word is not in the dictionary
    # 省略可。辞書にない単語のときだけ使う
    meaning: str = ""
    # Optional: the subtitle line where the word appeared
    # 省略可。単語が出てきた字幕の1行
    sentence: str = ""


# Response / レスポンスの形
class AnkiResult(BaseModel):
    status: str
    note_id: int


@app.post("/anki/add", response_model=AnkiResult)
def anki_add(card: AnkiCard):
    clean = normalize(card.word)
    senses = find_senses(clean) or find_ai_senses(clean)
    examples = get_examples(clean)[0] if senses else []

    if senses:
        back = build_back(senses, examples, card.sentence)
    elif card.meaning:
        # Not in the dictionary: use what the extension sent
        # 辞書にない場合は、拡張機能から送られた内容を使う
        back = escape(card.meaning)
        if card.sentence:
            back += f"<hr><i>{escape(card.sentence)}</i>"
    else:
        raise HTTPException(status_code=404, detail="Word not found")

    try:
        note_id = add_card(card.word, back)
    except AnkiError as e:
        message = str(e)
        # Anki not open -> 503, duplicate card -> 409, anything else -> 400
        # Ankiが閉じている -> 503、重複 -> 409、その他 -> 400
        if "Cannot connect" in message:
            raise HTTPException(status_code=503, detail=message)
        if "duplicate" in message.lower():
            raise HTTPException(status_code=409, detail="Card already exists")
        raise HTTPException(status_code=400, detail=message)
    return {"status": "ok", "note_id": note_id}
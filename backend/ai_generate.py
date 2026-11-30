import argparse
import json
import os
import re
import sqlite3
import time
from pathlib import Path

from ai_gaps import DB_PATH, find_gaps
from lemmatizer import lemmatize
from text_utils import TYPE_JA, normalize

OUT = Path(__file__).parent / "ai_generated.json"
MODEL = "gemini-2.5-flash"   # replace with a current model name / 現在のモデル名に置き換える
JA = re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]")   # contains Japanese characters


def ask_model(prompt: str, attempts: int = 3) -> str:
    # The only provider-specific function: swap it to use another AI
    # AIの種類に依存するのはこの関数だけ
    from google import genai

    client = genai.Client(
        api_key=os.environ["GEMINI_API_KEY"],
        http_options={"api_version": "v1beta", "timeout": 15000},
    )
    for attempt in range(attempts):
        try:
            resp = client.models.generate_content(
                model=MODEL,
                contents=prompt,
                config={"response_mime_type": "application/json"},
            )
            return resp.text
        except Exception as e:
            busy = any(code in str(e) for code in ("503", "UNAVAILABLE", "429"))
            if not busy or attempt == attempts - 1:
                raise
            # Wait 2s, then 4s before trying again / 2秒、4秒と待ってから再試行する
            time.sleep(2 * (attempt + 1))


def build_prompt(word, context, meanings):
    lines = [
        "You are helping build an English-to-Japanese dictionary for Japanese learners of English.",
        f'Word or phrase: "{word}"',
    ]
    if context:
        lines.append(f'Seen in this subtitle line: "{context}"')
    if meanings:
        lines.append("Existing Japanese meanings (keep examples consistent with them): "
                     + " | ".join(meanings))
    lines += [
        "Reply with JSON only, in this shape:",
        '{"exists": true or false (false if this is not a real English word or phrase in use),',
        ' "register": "standard" | "informal" | "slang" | "vulgar" | "outdated",',
        ' "confidence": "high" | "medium" | "low",',
        ' "senses": [{"type": one of ' + json.dumps(sorted(TYPE_JA)) + ', "meanings": ["short natural Japanese"]}],',
        ' "examples": [{"english": "...", "japanese": "..."}],',
        ' "note": "one short note for learners, or empty"}',
        "Rules: at most 3 senses and 4 meanings each. Exactly 3 natural example sentences that each",
        "contain the word, using different senses when possible. Japanese must sound natural.",
        'If you are not sure the term exists or what it means, set "exists" or "confidence" accordingly. Do not guess.',
    ]
    return "\n".join(lines)


def parse_json(text):
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    return json.loads(text)


def contains_word(sentence, word):
    # The word (or a form of it) must really appear in the example
    # 例文に、その単語（または活用形）が本当に含まれているか確認する
    tokens = normalize(sentence).split()
    lemmas = normalize(lemmatize(sentence)).split()
    if " " in word:
        return word in " ".join(tokens) or word in " ".join(lemmas)
    if word in tokens or word in lemmas:
        return True
    stem = word[: max(4, len(word) - 2)]
    return len(word) >= 5 and any(t.startswith(stem) for t in tokens)


def validate(word, data):
    if not isinstance(data, dict) or not data.get("exists"):
        return None, "not a real word"

    senses = []
    for s in (data.get("senses") or [])[:3]:
        t = s.get("type", "other")
        t = t if t in TYPE_JA else "other"
        ms = [m.strip() for m in (s.get("meanings") or [])
              if isinstance(m, str) and JA.search(m)][:4]
        if ms:
            senses.append({"type": t, "meanings": ms})

    examples = []
    for e in data.get("examples") or []:
        en = (e.get("english") or "").strip()
        ja = (e.get("japanese") or "").strip()
        if en and len(en) <= 120 and JA.search(ja) and contains_word(en, word):
            examples.append({"english": en, "japanese": ja})
    examples = examples[:3]

    if not senses and not examples:
        return None, "nothing valid"

    # Low confidence or vulgar words are kept but NOT shown until a person approves
    # 確信度が低い語や卑語は、人が承認するまで表示しない
    hold = data.get("confidence") == "low" or data.get("register") == "vulgar"
    return {
        "status": "hold" if hold else "ai",
        "register": data.get("register", ""),
        "confidence": data.get("confidence", ""),
        "note": data.get("note", ""),
        "senses": senses,
        "examples": examples,
    }, ""


def existing_meanings(conn, word):
    rows = conn.execute(
        "SELECT type, meanings FROM senses WHERE word = ? ORDER BY position", (word,)
    ).fetchall()
    return [f"{t}: {'、'.join(json.loads(m))}" for t, m in rows]


def save(store):
    OUT.write_text(
        json.dumps(store, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8"
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=30, help="words per run")
    args = ap.parse_args()

    store = json.loads(OUT.read_text("utf-8")) if OUT.exists() else {}
    conn = sqlite3.connect(DB_PATH)
    done = errors = 0

    for word, reason, context in find_gaps():
        if word in store:
            continue          # already asked (including rejected words)
        if done >= args.limit or errors >= 3:
            break
        try:
            data = parse_json(ask_model(build_prompt(word, context, existing_meanings(conn, word))))
        except Exception as e:
            errors += 1
            print(f"{word}: error ({e})")
            continue
        errors = 0
        done += 1

        entry, why = validate(word, data)
        if entry is None:
            store[word] = {"status": "rejected", "reason": why}
            print(f"{word}: rejected ({why})")
        else:
            entry["gap"] = reason
            store[word] = entry
            print(f"{word}: {entry['status']} ({len(entry['senses'])} senses, {len(entry['examples'])} examples)")
        save(store)
        time.sleep(1)

    conn.close()
    print(f"Done. {done} words processed. Results in {OUT.name}")


if __name__ == "__main__":
    main()
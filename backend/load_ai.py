import json
import sqlite3
from pathlib import Path

BASE = Path(__file__).parent
SRC = BASE / "ai_generated.json"
DB_PATH = BASE / "database" / "dictionary.db"


def main():
    store = json.loads(SRC.read_text("utf-8")) if SRC.exists() else {}
    conn = sqlite3.connect(DB_PATH)
    conn.execute("DROP TABLE IF EXISTS ai_senses")
    conn.execute("DROP TABLE IF EXISTS ai_examples")
    conn.execute("""CREATE TABLE ai_senses (
        id INTEGER PRIMARY KEY, word TEXT NOT NULL, type TEXT NOT NULL,
        meanings TEXT NOT NULL, position INTEGER NOT NULL)""")
    conn.execute("""CREATE TABLE ai_examples (
        id INTEGER PRIMARY KEY, word TEXT NOT NULL,
        english TEXT NOT NULL, japanese TEXT NOT NULL)""")
    conn.execute("CREATE INDEX idx_ai_senses_word ON ai_senses(word)")
    conn.execute("CREATE INDEX idx_ai_examples_word ON ai_examples(word)")

    used = 0
    for word, e in store.items():
        if e.get("status") not in ("ai", "approved"):
            continue          # hold / rejected entries are never shown
        used += 1
        for pos, s in enumerate(e.get("senses", [])):
            conn.execute(
                "INSERT INTO ai_senses (word, type, meanings, position) VALUES (?, ?, ?, ?)",
                (word, s["type"], json.dumps(s["meanings"], ensure_ascii=False), pos),
            )
        for ex in e.get("examples", []):
            conn.execute(
                "INSERT INTO ai_examples (word, english, japanese) VALUES (?, ?, ?)",
                (word, ex["english"], ex["japanese"]),
            )
    conn.commit()
    conn.close()
    print(f"Loaded {used} AI entries")


if __name__ == "__main__":
    main()
import re
import sqlite3
from pathlib import Path

from wordfreq import zipf_frequency

DB_PATH = Path(__file__).parent / "database" / "dictionary.db"

# Only words at least this common (about the top 30,000 words)
# このくらいよく使われる単語だけを対象にする
MIN_ZIPF = 3.0


def find_gaps():
    # Returns [(word, reason, context)], most useful first
    # 対象の単語を、重要な順に返す
    conn = sqlite3.connect(DB_PATH)
    gaps = []

    # 1) Words people hovered that were not found
    # 1) ホバーされたが見つからなかった単語
    try:
        for word, _, ctx in conn.execute(
            "SELECT word, count, context FROM misses ORDER BY count DESC"
        ):
            gaps.append((word, "miss", ctx or ""))
    except sqlite3.OperationalError:
        pass  # no misses table yet

    # 2) Single words that have meanings but no example sentences
    # 2) 意味はあるが例文がない単語（一般的なものから）
    with_examples = {r[0] for r in conn.execute("SELECT DISTINCT word FROM examples")}
    found = []
    for (word,) in conn.execute("SELECT DISTINCT word FROM senses"):
        if word in with_examples or not re.fullmatch(r"[a-z]{3,}", word):
            continue
        z = zipf_frequency(word, "en")
        if z >= MIN_ZIPF:
            found.append((z, word))
    found.sort(reverse=True)
    gaps += [(w, "no_examples", "") for _, w in found]
    conn.close()

    seen, result = set(), []
    for g in gaps:
        if g[0] not in seen:
            seen.add(g[0])
            result.append(g)
    return result


if __name__ == "__main__":
    gaps = find_gaps()
    print(f"{len(gaps)} gaps")
    for g in gaps[:30]:
        print(g[:2])
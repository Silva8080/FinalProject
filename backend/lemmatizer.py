import spacy

# Load the model ONCE when the server starts (loading per request would be slow)
# サーバー起動時に1回だけモデルを読み込む（リクエストごとだと遅い）
_nlp = spacy.load("en_core_web_sm", disable=["parser", "ner"])


def lemmatize(text: str) -> str:
    # "gave up" -> "give up", "dogs" -> "dog"
    # 活用形を見出し語の形に戻す
    return " ".join(token.lemma_.lower() for token in _nlp(text))
def verb_tokens(sentence: str) -> set[str]:
    # Lowercase words that are used as verbs in this sentence
    # この文の中で動詞として使われている単語（小文字）
    return {t.text.lower() for t in _nlp(sentence) if t.pos_ in ("VERB", "AUX")}
def noun_tokens(sentence: str) -> set[str]:
    # Lowercase words used as nouns in this sentence
    # この文の中で名詞として使われている単語（小文字）
    return {t.text.lower() for t in _nlp(sentence) if t.pos_ in ("NOUN", "PROPN")}
VOWELS = "aeiou"


def rule_lemma(word: str, is_verb, is_word=None) -> str | None:
    # Spelling-rule lemma for -ing / -ed forms.
    # is_verb(w): w has a verb sense. is_word(w): w has any entry.
    # -ing / -ed 形のつづり規則による基本形
    is_word = is_word or is_verb
    for suffix in ("ing", "ed"):
        if not word.endswith(suffix) or len(word) <= len(suffix) + 2:
            continue
        stem = word[: -len(suffix)]
        cvc = False

        if len(stem) >= 3 and stem[-1] == stem[-2]:
            # Doubled consonant: running -> run
            candidates = [stem[:-1], stem]
        else:
            # consonant-vowel-consonant: hoping -> hope, staring -> stare
            cvc = (
                len(stem) >= 3
                and stem[-1] not in VOWELS + "wxy"
                and stem[-2] in VOWELS
                and stem[-3] not in VOWELS
            )
            candidates = [stem + "e", stem] if cvc else [stem, stem + "e"]

        for c in candidates:
            # The "+e" form of a cvc stem only needs to exist as a word
            # cvc語幹の「+e」形は、辞書にあれば十分とする
            check = is_word if (cvc and c == stem + "e") else is_verb
            if check(c):
                return c
    return None

# Words that look plural but are not / 複数形に見えるが複数形ではない語
NOT_PLURAL = {"news", "series", "species", "means", "physics", "politics",
              "mathematics", "lens", "gas", "bus", "yes", "this", "his"}


def plural_lemma(word: str, is_word) -> str | None:
    # Spelling-rule lemma for plurals: taxes -> tax, babies -> baby, cats -> cat
    # 複数形のつづり規則による基本形
    if word in NOT_PLURAL or len(word) <= 3 or not word.endswith("s"):
        return None
    if word.endswith(("ss", "us", "is")):
        return None

    candidates = []
    if word.endswith("ies"):
        candidates.append(word[:-3] + "y")      # babies -> baby
    if word.endswith("es"):
        candidates.append(word[:-2])            # taxes -> tax, boxes -> box
    candidates.append(word[:-1])                # cats -> cat, houses -> house

    for c in candidates:
        if is_word(c):
            return c
    return None

# spaCy tag -> (English, Japanese) / spaCyの品詞タグ -> 活用の種類
TAG_KIND = {
    "VBD": ("verb, past tense", "動詞の過去形"),
    "VBN": ("verb, past participle", "動詞の過去分詞"),
    "VBG": ("verb, -ing form", "動詞の現在分詞・動名詞（-ing形）"),
    "VBZ": ("verb, third-person singular", "動詞の三人称単数現在形"),
    "NNS": ("noun, plural", "名詞の複数形"),
    "NNPS": ("noun, plural", "名詞の複数形"),
    "JJR": ("adjective, comparative", "形容詞の比較級"),
    "JJS": ("adjective, superlative", "形容詞の最上級"),
    "RBR": ("adverb, comparative", "副詞の比較級"),
    "RBS": ("adverb, superlative", "副詞の最上級"),
}


def inflection_kind(written: str, sentence: str = "") -> dict:
    # What kind of inflected form this is. For a phrase, the first word decides.
    # 活用形の種類を返す。フレーズの場合は最初の単語で判定する
    first = written.split()[0]
    doc = _nlp(sentence if sentence else first)
    for token in doc:
        if token.text.lower() == first:
            hit = TAG_KIND.get(token.tag_)
            if hit:
                return {"kind": hit[0], "kind_ja": hit[1]}
            break

    # Fallback: guess from the spelling / 判定できないときは、つづりで推測する
    if first.endswith("ing"):
        return {"kind": "-ing form", "kind_ja": "現在分詞・動名詞（-ing形）"}
    if first.endswith("ed"):
        return {"kind": "past tense / past participle", "kind_ja": "過去形・過去分詞"}
    if first.endswith("s"):
        return {"kind": "plural / third-person singular", "kind_ja": "複数形・三人称単数現在形"}
    return {"kind": "inflected form", "kind_ja": "活用形"}
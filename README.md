English | [日本語](README.ja.md)

# EasyRead

EasyRead is a "reverse Yomitan" for Japanese learners of English. Hover over a word in English YouTube subtitles to see its Japanese meanings and example sentences, then save it to Anki with one click.

## Status

Prototype. The backend (dictionary lookup with lemmatization, inflection info, phrase detection in a sentence, example sentences, optional AI-generated entries, and Anki card creation) works. The Chrome extension is under development.

## Project structure

- `backend/`: FastAPI backend (dictionary lookup, Anki integration)
- `extension/`: Chrome extension (subtitle detection, hover popup)

## Run the backend

Frontend teammates can either build the database themselves (below) or get a ready-made `dictionary.db` from the backend developer and put it in `backend/database/`. Until the backend runs, build against the sample JSON in the "API" section.

### 1. Download the data (not stored in Git)

The data files are large and are listed in `.gitignore`. Never commit them.

- **JMdict (English):** download the English JSON from the jmdict-simplified releases on GitHub (by scriptin). Save it as `backend/data/jmdict-eng.json`.
- **Tatoeba sentence pairs (optional):** download `jpn-eng.zip` from manythings.org, unzip it, and save the text file as `backend/data/jpn-eng.txt`. Without it, automatic examples are not generated (curated examples still work).

### 2. Install and build the database

```
cd backend
uv sync
uv run python import_jmdict.py
uv run python seed.py
uv run python import_examples.py
uv run python seed_examples.py
uv run python load_ai.py
```

Run the scripts **in this order**. Each one depends on the one before it:

| Script | What it does |
| --- | --- |
| `import_jmdict.py` | Builds the `senses` table from JMdict (English to Japanese). Rebuilds the table from scratch. |
| `seed.py` | Hand-written senses (including `seed_top_words.py`, nationalities, phrasal verbs, idioms, and slang). They replace the automatic ones for the same word. |
| `import_examples.py` | Builds the `examples` table from Tatoeba. It reads the words from `senses`, and rebuilds the table from scratch. Skip it if you do not have the Tatoeba file. |
| `seed_examples.py` | Hand-written example sentences. They replace the automatic ones for the same word. |
| `load_ai.py` | Loads the AI-generated entries from `ai_generated.json` into the `ai_senses` and `ai_examples` tables. |

Re-run the whole sequence whenever any data or script changes. `uv sync` also installs spaCy and its English model (`en_core_web_sm`) for lemmatization, `wordfreq` for ranking, and `google-genai` for the optional AI step.

### 3. Check coverage (optional)

```
uv run python check_coverage.py
```

Lists common phrases that are missing from the dictionary, or that have fewer than 3 example sentences. Add them to `seed.py` and `seed_examples.py`, rebuild, and run it again. Add new phrases to the `CANDIDATES` list in the script.

### 4. Run the tests (optional)

```
uv run pytest -v
```

Tests use the built database, so run the build scripts first. Do not set the AI variables (below) in the terminal where you run the tests.

### 5. Start the server

```
uv run uvicorn main:app --reload
```

The first start is a little slower because the spaCy model is loaded once at startup.

The API runs at http://127.0.0.1:8000 and the interactive docs are at http://127.0.0.1:8000/docs

## AI-generated entries (optional)

Some words have no entry (new words, modern slang) or have meanings but no example sentences (for example `sustainable`). The backend can ask an AI model (Google Gemini) to write the missing data, and saves it so the same word is never generated twice.

**Rules**

- AI data never replaces JMdict, Tatoeba, or hand-written data. It is used only when those are missing.
- Responses that contain AI data have `"ai_generated": true`, so the popup can show a small "AI" label.
- AI data is not reviewed by default. Low-confidence and vulgar entries are saved as `hold` and are never shown until a person sets them to `approved`.
- Every generated entry is checked: valid part of speech, Japanese text present, and the example sentences must contain the word.

**On-demand mode (live)**

Off by default. Set both variables in the terminal where the server runs, then start it:

```
$env:AI_ON_DEMAND="1"
$env:GEMINI_API_KEY="your key"
uv run uvicorn main:app --reload
```

- A word that is not found at all is generated while the request waits (a few seconds), then shown.
- A word that has meanings but no examples is generated in the background, and the examples appear on the next lookup.
- Failed words are retried after 5 minutes, and calls are limited to 10 per minute.
- Only one person on the team should run on-demand mode, because the server writes `ai_generated.json`, which is committed to Git.

**Batch mode**

```
uv run python ai_gaps.py                  # list the gaps (no API calls)
uv run python ai_generate.py --limit 30   # generate for the most useful gaps
uv run python ai_generate.py --word sustainable   # generate for specific words
uv run python load_ai.py                  # load the results into the database
```

**Review**

Open `backend/ai_generated.json`. Each entry has a `status`:

| Status | Meaning |
| --- | --- |
| `ai` | Shown, with `ai_generated: true`. |
| `approved` | Shown. A person has checked it. |
| `hold` | Not shown (low confidence or vulgar). Change to `approved` to show it. |
| `rejected` | Not a real word, or nothing valid. Never asked again. Delete the entry to retry. |

Words that were hovered but not found are counted in the `misses` table of the database, and the batch mode uses them first. Never commit the API key.

## Data

- **Automatic data:** JMdict is Japanese to English, so the import inverts it. This works well for concrete nouns and poorly for core verbs (`get`, `go`, `take`, `make`), grammar words, and for phrasal verbs, idioms, and slang, which JMdict barely contains.
- **Curated data:** `seed.py`, `seed_top_words.py` and `seed_examples.py` hold hand-written entries for those words. Japanese in these files should be checked by a native speaker before release.
- **Examples:** Tatoeba sentences are matched by exact word form, and the longest known phrase wins (a sentence with "give up" is saved under `give up`, not `give`). Different meanings of the same word are not distinguished in automatic examples.

## API

Base URL: `http://127.0.0.1:8000`

### GET /lookup?word=racket

Looks up an English word or phrase.

Query parameters:

| Name | Required | Description |
| --- | --- | --- |
| `word` | yes | The hovered word (or a phrase). Send it as written in the subtitle (`US` and `us` are different). |
| `sentence` | no | The whole subtitle line that contains the word. If sent, the backend looks for a phrase around the word (for example `give up`) and identifies inflected forms more accurately. Always send it when you can. |

Always URL-encode both values (`encodeURIComponent` in JavaScript).

200 OK:

```json
{
  "word": "racket",
  "senses": [
    { "type": "noun", "type_ja": "名詞", "meanings": ["ラケット"] }
  ],
  "examples": [
    { "english": "You have the same racket as I have.", "japanese": "君は僕と同じラケットを持っている。" },
    { "english": "Tom laid his racket on the ground.", "japanese": "トムはラケットを地面に置いた。" },
    { "english": "I bought this racket at a 20 percent discount.", "japanese": "私はこのラケットを２０％引きで買った。" }
  ],
  "ai_generated": false,
  "inflection": null
}
```

- `word`: the dictionary entry that was found, not the raw input. The input is normalized first (lowercase, punctuation removed, possessive `'s` removed). If there is no exact match, the word is converted to its base form (lemma) and searched again. For example, `Give up!` returns `give up`, and `gave up` also returns `give up`. `running` returns `run`, and `taxes` returns `tax`.
- `senses`: a list of meaning groups, best first. Each has a part-of-speech `type`, its Japanese label `type_ja`, and a list of Japanese `meanings`.
- `type_ja`: the part of speech in Japanese (for example `名詞`, `動詞`, `句動詞`). It is an empty string if the type has no Japanese label, so fall back to `type`.
- `examples`: up to 3 example sentences with Japanese translations. It can be an empty list `[]` (for rare words or phrases), so the popup must handle that.
- `ai_generated`: `true` if the meanings or the examples were written by AI and not reviewed. The popup can show a small "AI" label.
- `inflection`: set only when the hovered word is an inflected form of the dictionary entry. It is `null` otherwise. See below.

404 Not Found (word not in the dictionary):

```json
{ "detail": "Word not found" }
```

#### Inflected forms

When the word is an inflected form (past tense, plural, `-ing` form, and so on), `word` is the dictionary form and `inflection` describes the form that was written:

```
GET /lookup?word=running&sentence=He%20is%20running%20fast
```

```json
{
  "word": "run",
  "senses": [
    { "type": "verb", "type_ja": "動詞", "meanings": ["走る", "経営する", "流れる"] }
  ],
  "examples": [
    { "english": "I run every morning.", "japanese": "毎朝走っている。" }
  ],
  "ai_generated": false,
  "inflection": {
    "form": "running",
    "kind": "verb, -ing form",
    "kind_ja": "動詞の現在分詞・動名詞（-ing形）"
  }
}
```

- `form`: the word or phrase as written in the subtitle (for example `gave up`).
- `kind`, `kind_ja`: the kind of inflection in English and Japanese (for example `verb, past tense` / `動詞の過去形`, `noun, plural` / `名詞の複数形`).
- Suggested popup layout: first show `form` with `kind_ja`, then the dictionary form `word`, then the meanings.
- The kind is judged from the sentence, so it is more accurate when `sentence` is sent. For a lone word it can be wrong or looser (for example `過去形・過去分詞`).
- Words that are their own dictionary entries (for example `best`, `better`, `left`) have no `inflection`.

#### Phrase detection with `sentence`

```
GET /lookup?word=give&sentence=I%20won't%20give%20up
```

returns the entry `give up`. Hovering `up` in the same line returns `give up` too. The backend tries phrases that contain the hovered word, longest first, including separated forms ("give it up" becomes `give up`), inflected forms ("gave up" becomes `give up`), and noun compounds ("grocery store"). Phrasal verbs must start with a word used as a verb in the sentence. If no phrase matches, it falls back to looking up the word alone. Without `sentence`, the word is looked up alone.

Limitations (for now):

- Only phrases that exist in the dictionary can be found. If `get over` is missing, hovering `get` in that line returns `get`. Missing phrases are added to `seed.py`.
- The lemmatizer works on single words or short phrases without context, so it can be wrong for ambiguous words (for example, `left`).
- Meanings are not chosen by context. The first sense is not always the right one.
- Example sentences only match the exact form of the word. `give up` finds "Don't give up." but not "He gave up."

### POST /anki/add

Creates an Anki card through AnkiConnect. The backend builds the card from its own dictionary data, so the card matches what the popup shows.

Request body:

```json
{
  "word": "give up",
  "sentence": "I won't give up."
}
```

- `word` is required. Send the `word` field from the `/lookup` response (for example `give up`).
- `sentence` is optional. It is the subtitle line where the word appeared, and it is added at the bottom of the card (unless it is already one of the examples).
- `meaning` is optional and only used if the word is not in the dictionary. If the word is in the dictionary, it is ignored.

Card format: deck `EasyRead`, note type `Basic`. Front is the word. Back has every sense with its part of speech (English and Japanese), up to 3 example sentences with Japanese translations, and the subtitle line (if sent). AI-generated entries are used when the normal data is missing. The deck is created automatically.

200 OK:

```json
{ "status": "ok", "note_id": 1234567890 }
```

Errors:

| Status | Meaning | Body |
| --- | --- | --- |
| 404 | The word is not in the dictionary and no `meaning` was sent | `{ "detail": "Word not found" }` |
| 409 | The card already exists | `{ "detail": "Card already exists" }` |
| 503 | Cannot reach Anki | `{ "detail": "Cannot connect to Anki. Open Anki and install AnkiConnect." }` |
| 400 | Any other Anki error | `{ "detail": "<message from Anki>" }` |
| 422 | Invalid request body (for example, a missing `word`) | FastAPI validation error |

### Requirements for Anki

- Anki must be open on the same computer as the backend.
- The AnkiConnect add-on must be installed (code `2055492159`), and Anki restarted afterward.
- The `Basic` note type must have the fields `Front` and `Back`.

### Calling the API from the extension

- Add `http://127.0.0.1:8000/*` to `host_permissions` in `manifest.json`.
- CORS is already allowed in the backend.
- Calling the API from the background service worker (and passing the result to the content script with `chrome.runtime.sendMessage`) is the safest approach.

### Changing the API

If the JSON shape changes, tell the team first. Changes can break the extension.

## Sharing the database

`dictionary.db` is not stored in Git (`*.db` is in `.gitignore`). To give it to a teammate, send the file (zip it if it is large) and have them put it in `backend/database/`. To update, stop the server, replace the file, and start it again. Name each copy with a date (for example `dictionary-2026-11-20.db`) so you know which version is in use. `git pull` never touches this file.

AI-generated entries are stored in `backend/ai_generated.json`, which is committed to Git. After pulling it, run `uv run python load_ai.py` to load the entries into the database.

## Git notes

- Never commit `backend/data/`, `*.db`, `.venv/`, `__pycache__/`, `.pytest_cache/`, `ai_generated.tmp`, or your API key. They are in `.gitignore` (except the key, which you must never put in a file). GitHub rejects files over 100 MB.
- Run `git pull` before you start work and before you push.

## Credits

- Dictionary data: JMdict/EDRDG, licensed under CC BY-SA 4.0 (https://www.edrdg.org/). Accessed through the jmdict-simplified project.
- Example sentences: Tatoeba (https://tatoeba.org/), licensed under CC BY 2.0 FR.
- Lemmatization and inflection info: spaCy (https://spacy.io/) with the `en_core_web_sm` model.
- Word frequency: wordfreq (https://github.com/rspeer/wordfreq).
- Optional AI-generated entries: Google Gemini API.
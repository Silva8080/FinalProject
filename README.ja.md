[English](README.md) | 日本語

# EasyRead

EasyReadは、日本人の英語学習者のための「逆Yomitan」です。YouTubeの英語字幕の単語にマウスを乗せると、日本語の意味と例文が表示され、ワンクリックでAnkiに保存できます。

## 現在の状況

プロトタイプです。バックエンド（レンマ化と活用形の情報つきの辞書検索、文中のフレーズ検出、例文、AIによる追加データ（任意）、Ankiカード作成）は動作します。Chrome拡張機能は開発中です。

## プロジェクト構成

- `backend/`: FastAPIのバックエンド（辞書検索、Anki連携）
- `extension/`: Chrome拡張機能（字幕の検出、ホバーポップアップ）

## バックエンドの起動方法

フロントエンド担当の方は、自分でデータベースを作る（下記）か、バックエンド担当から完成済みの `dictionary.db` をもらって `backend/database/` に置くことができます。バックエンドが動くまでは、「API仕様」のサンプルJSONを使って作業してください。

### 1. データをダウンロードする（Gitには含まれません）

データファイルは大きいため `.gitignore` に入れています。コミットしないでください。

- **JMdict（英語版）:** GitHubの jmdict-simplified (scriptin) のReleasesから英語版JSONをダウンロードし、`backend/data/jmdict-eng.json` として保存します。
- **Tatoebaの文ペア（任意）:** manythings.org の `jpn-eng.zip` を解凍し、中のテキストファイルを `backend/data/jpn-eng.txt` として保存します。ない場合、自動の例文は作られません（手書きの例文は使えます）。

### 2. インストールとデータベースの作成

```
cd backend
uv sync
uv run python import_jmdict.py
uv run python seed.py
uv run python import_examples.py
uv run python seed_examples.py
uv run python load_ai.py
```

スクリプトは**必ずこの順番**で実行してください。それぞれが前のスクリプトの結果に依存しています。

| スクリプト | 内容 |
| --- | --- |
| `import_jmdict.py` | JMdict（英語→日本語）から `senses` テーブルを作ります。テーブルは毎回作り直されます。 |
| `seed.py` | 手書きの意味データです（`seed_top_words.py`、国籍、句動詞、イディオム、スラングを含みます）。同じ単語の自動データを置き換えます。 |
| `import_examples.py` | Tatoebaから `examples` テーブルを作ります。`senses` の単語を読み込み、テーブルは毎回作り直されます。Tatoebaのファイルがない場合は省略できます。 |
| `seed_examples.py` | 手書きの例文です。同じ単語の自動の例文を置き換えます。 |
| `load_ai.py` | `ai_generated.json` のAI生成データを、`ai_senses` と `ai_examples` テーブルに読み込みます。 |

データやスクリプトを変更したときは、この順番で全部もう一度実行してください。`uv sync` で、レンマ化に使うspaCyと英語モデル（`en_core_web_sm`）、順位付けに使う `wordfreq`、任意のAI機能に使う `google-genai` も一緒にインストールされます。

### 3. 不足している単語の確認（任意）

```
uv run python check_coverage.py
```

辞書にないフレーズや、例文が3件未満のフレーズを一覧で表示します。それらを `seed.py` と `seed_examples.py` に追加し、再構築してからもう一度実行してください。新しいフレーズは、スクリプト内の `CANDIDATES` リストに追加します。

### 4. テストの実行（任意）

```
uv run pytest -v
```

テストは作成済みのデータベースを使うので、先にビルドのスクリプトを実行してください。テストを実行するターミナルでは、AIの環境変数（下記）を設定しないでください。

### 5. サーバーを起動する

```
uv run uvicorn main:app --reload
```

起動時にspaCyのモデルを1回だけ読み込むため、最初の起動は少し時間がかかります。

APIは http://127.0.0.1:8000 で動き、API仕様のページは http://127.0.0.1:8000/docs で見られます。

## AIによる追加データ（任意）

辞書にない単語（新しい言葉、現代のスラング）や、意味はあるのに例文がない単語（例: `sustainable`）があります。バックエンドはAIモデル（Google Gemini）に不足しているデータを作らせ、保存します。同じ単語を2回生成することはありません。

**ルール**

- AIのデータは、JMdict、Tatoeba、手書きのデータを置き換えません。それらがないときだけ使われます。
- AIのデータを含むレスポンスには `"ai_generated": true` が付きます。ポップアップに小さな「AI」ラベルを表示できます。
- AIのデータは、デフォルトでは確認されていません。確信度が低いものや卑語は `hold` として保存され、人が `approved` にするまで表示されません。
- 生成されたデータは必ずチェックされます。有効な品詞であること、日本語が含まれること、例文にその単語が含まれることです。

**オンデマンドモード（リアルタイム）**

デフォルトではオフです。サーバーを動かすターミナルで両方の変数を設定してから、サーバーを起動します。

```
$env:AI_ON_DEMAND="1"
$env:GEMINI_API_KEY="your key"
uv run uvicorn main:app --reload
```

- まったく見つからない単語は、リクエストが待っている間に生成され（数秒かかります）、表示されます。
- 意味はあるが例文がない単語は、裏で生成され、次回の検索から例文が表示されます。
- 失敗した単語は5分後に再試行されます。呼び出しは1分あたり10回までです。
- サーバーが `ai_generated.json` を書き込み、このファイルはGitにコミットされるため、オンデマンドモードを使うのはチームの中で1人だけにしてください。

**バッチモード**

```
uv run python ai_gaps.py                  # 不足している単語を一覧表示（API呼び出しなし）
uv run python ai_generate.py --limit 30   # 重要な不足分を生成
uv run python ai_generate.py --word sustainable   # 指定した単語を生成
uv run python load_ai.py                  # 結果をデータベースに読み込む
```

**レビュー**

`backend/ai_generated.json` を開いてください。各エントリには `status` があります。

| ステータス | 意味 |
| --- | --- |
| `ai` | 表示されます（`ai_generated: true` つき）。 |
| `approved` | 表示されます。人が確認済みです。 |
| `hold` | 表示されません（確信度が低い、または卑語）。表示するには `approved` に変更します。 |
| `rejected` | 実在する単語ではない、または有効なデータがありません。二度と生成されません。やり直すにはエントリを削除します。 |

ホバーされたが見つからなかった単語は、データベースの `misses` テーブルに数えられ、バッチモードで優先的に使われます。APIキーは絶対にコミットしないでください。

## データについて

- **自動生成のデータ:** JMdictは日本語→英語の辞書なので、インポート時に逆引きしています。具体的な名詞はうまくいきますが、基本動詞（`get`、`go`、`take`、`make`）、文法的な語、JMdictにほとんど載っていない句動詞、イディオム、スラングは苦手です。
- **手書きのデータ:** `seed.py`、`seed_top_words.py`、`seed_examples.py` に、それらの単語を手書きで入れています。これらのファイルの日本語は、公開前にネイティブの方に確認してもらってください。
- **例文:** Tatoebaの文は、単語の形が完全に一致するものだけが対象で、最も長い既知のフレーズが優先されます（"give up" を含む文は `give` ではなく `give up` に入ります）。同じ単語の別の意味は、自動の例文では区別されません。

## API仕様

ベースURL: `http://127.0.0.1:8000`

### GET /lookup?word=racket

英単語またはフレーズを検索します。

クエリパラメータ:

| 名前 | 必須 | 説明 |
| --- | --- | --- |
| `word` | はい | マウスを乗せた単語（またはフレーズ）。字幕に書かれているとおりに送ってください（`US` と `us` は別物です）。 |
| `sentence` | いいえ | その単語を含む字幕の1行全体。送ると、単語の周りのフレーズ（例: `give up`）を探し、活用形の判定もより正確になります。できるだけ送ってください。 |

どちらの値も必ずURLエンコードしてください（JavaScriptでは `encodeURIComponent`）。

成功 (200 OK):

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

- `word`: 実際に見つかった辞書の見出し語です。ポップアップの見出しにはこれを使ってください。まず入力を正規化（小文字化、句読点の除去、所有格の `'s` の除去）し、完全一致しない場合は基本形（レンマ）に直してもう一度検索します。例えば、`Give up!` は `give up` を返し、`gave up` も `give up` を返します。`running` は `run` を、`taxes` は `tax` を返します。
- `senses`: 意味のまとまりのリストで、重要な順に並んでいます。各要素は品詞 `type`、その日本語表記 `type_ja`、日本語の意味のリスト `meanings` を持ちます。
- `type_ja`: 品詞の日本語表記です（例: `名詞`、`動詞`、`句動詞`）。日本語の表記がない場合は空文字列なので、その場合は `type` を使ってください。
- `examples`: 日本語訳つきの例文のリストで、最大3件です。空のリスト `[]` になることがある（珍しい単語やフレーズの場合）ので、ポップアップ側で空の場合を処理してください。
- `ai_generated`: 意味または例文がAIによって作られ、まだ確認されていない場合は `true` です。ポップアップに小さな「AI」ラベルを表示できます。
- `inflection`: マウスを乗せた単語が辞書の見出し語の活用形のときだけ入ります。それ以外は `null` です。下記を参照してください。

見つからない場合 (404 Not Found):

```json
{ "detail": "Word not found" }
```

#### 活用形

単語が活用形（過去形、複数形、-ing形など）のとき、`word` は辞書の形になり、`inflection` に書かれていた形の情報が入ります。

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

- `form`: 字幕に書かれていた単語またはフレーズです（例: `gave up`）。
- `kind`、`kind_ja`: 活用の種類（英語と日本語）です（例: `verb, past tense` / `動詞の過去形`、`noun, plural` / `名詞の複数形`）。
- ポップアップの表示例: 最初に `form` と `kind_ja` を表示し、次に辞書の形 `word`、そのあとに意味を表示します。
- 種類は文から判定するため、`sentence` を送ると正確になります。単語だけの場合は、間違ったり、おおまかな表示（例: `過去形・過去分詞`）になったりすることがあります。
- それ自体が辞書の見出し語になっている単語（例: `best`、`better`、`left`）には `inflection` は付きません。

#### `sentence` によるフレーズ検出

```
GET /lookup?word=give&sentence=I%20won't%20give%20up
```

は、見出し語 `give up` を返します。同じ行の `up` にマウスを乗せても `give up` が返ります。バックエンドは、マウスを乗せた単語を含むフレーズを長いものから順に試します。分離した形（"give it up" は `give up`）、活用形（"gave up" は `give up`）、名詞の複合語（"grocery store"）にも対応しています。句動詞は、文中で動詞として使われている単語で始まる必要があります。どのフレーズにも一致しない場合は、その単語だけを検索します。`sentence` を送らない場合は、その単語だけを検索します。

現時点の制限:

- 辞書にあるフレーズだけが見つかります。`get over` が辞書にない場合、その行の `get` にマウスを乗せると `get` が返ります。足りないフレーズは `seed.py` に追加します。
- レンマ化は文脈なしで単語やフレーズ単体に対して行うため、曖昧な単語（例: `left`）では間違うことがあります。
- 意味は文脈で選ばれません。最初の意味が正しいとは限りません。
- 例文は単語の形が完全に一致するものだけが対象です。`give up` は "Don't give up." を見つけますが、"He gave up." は見つけません。

### POST /anki/add

AnkiConnect経由でAnkiのカードを作成します。カードはバックエンドの辞書データから作られるので、ポップアップの表示と同じ内容になります。

リクエストボディ:

```json
{
  "word": "give up",
  "sentence": "I won't give up."
}
```

- `word` は必須です。`/lookup` のレスポンスの `word`（例: `give up`）を送ってください。
- `sentence` は省略できます。単語が出てきた字幕の1行で、カードの一番下に追加されます（既に例文に含まれている場合は追加されません）。
- `meaning` は省略できます。辞書にない単語のときだけ使われます。辞書にある単語では無視されます。

カードの形式: デッキは `EasyRead`、ノートタイプは `Basic` です。表面は単語です。裏面には、すべての意味（品詞は英語と日本語）、日本語訳つきの例文（最大3件）、字幕の1行（送った場合）が入ります。通常のデータがないときは、AIの生成データが使われます。デッキは自動で作成されます。

成功 (200 OK):

```json
{ "status": "ok", "note_id": 1234567890 }
```

エラー:

| ステータス | 意味 | ボディ |
| --- | --- | --- |
| 404 | 辞書にない単語で、`meaning` も送られていない | `{ "detail": "Word not found" }` |
| 409 | 同じカードが既にある | `{ "detail": "Card already exists" }` |
| 503 | Ankiに接続できない | `{ "detail": "Cannot connect to Anki. Open Anki and install AnkiConnect." }` |
| 400 | その他のAnkiのエラー | `{ "detail": "<Ankiからのメッセージ>" }` |
| 422 | リクエストの形が不正（例: `word` がない） | FastAPIのバリデーションエラー |

### Ankiの利用条件

- バックエンドと同じPCでAnkiを起動しておく必要があります。
- アドオンAnkiConnect（コード `2055492159`）をインストールし、Ankiを再起動してください。
- `Basic` ノートタイプに `Front` と `Back` のフィールドが必要です。

### 拡張機能からの呼び出しについて

- `manifest.json` の `host_permissions` に `http://127.0.0.1:8000/*` を追加してください。
- CORSはバックエンド側で許可済みです。
- バックグラウンド（service worker）でAPIを呼び出し、結果を `chrome.runtime.sendMessage` でcontent scriptに渡す方法が最も安全です。

### APIを変更するとき

JSONの形を変えるときは、必ず事前にチームに連絡します。拡張機能のコードが動かなくなる可能性があるためです。

## データベースの共有

`dictionary.db` はGitに含まれません（`*.db` は `.gitignore` に入っています）。チームメイトに渡すときは、ファイルを送り（大きい場合はzipにして）、`backend/database/` に置いてもらいます。更新するときは、サーバーを止めてファイルを置き換え、もう一度起動します。どのバージョンを使っているか分かるように、日付をつけた名前（例: `dictionary-2026-11-20.db`）で送るのがおすすめです。`git pull` でこのファイルが変更されることはありません。

AIが生成したデータは `backend/ai_generated.json` に保存され、このファイルはGitにコミットされます。pullしたあとは、`uv run python load_ai.py` を実行してデータベースに読み込んでください。

## Gitに関する注意

- `backend/data/`、`*.db`、`.venv/`、`__pycache__/`、`.pytest_cache/`、`ai_generated.tmp`、APIキーは絶対にコミットしないでください。キー以外は `.gitignore` に入っています（キーはファイルに書かないでください）。GitHubは100MBを超えるファイルを受け付けません。
- 作業を始める前と、pushする前に `git pull` を実行してください。

## クレジット

- 辞書データ: JMdict/EDRDG（CC BY-SA 4.0）https://www.edrdg.org/ 。jmdict-simplified プロジェクト経由で利用しています。
- 例文: Tatoeba（CC BY 2.0 FR）https://tatoeba.org/
- レンマ化と活用形の情報: spaCy（https://spacy.io/）と `en_core_web_sm` モデル
- 単語の頻度: wordfreq（https://github.com/rspeer/wordfreq）
- AIによる追加データ（任意）: Google Gemini API
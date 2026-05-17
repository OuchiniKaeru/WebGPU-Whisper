# WebGPU Whisper ローカル音声認識アプリ 仕様書

## 1. 概要

本アプリは、ユーザーが特定のキーを押している間だけ音声を録音し、キーを離したタイミングでローカル環境の Whisper 系モデルによる音声認識を実行するデスクトップアプリである。

初期実装では Python バックエンドや faster-Whisper を使わず、Tauri + TypeScript のアプリ内で `transformers.js` または ONNX Runtime Web を利用して推論する。WebGPU が利用できる環境では WebGPU を優先し、WebGPU が使えないノート PC では WASM/CPU に fallback して動作することを目標とする。

音声データは外部サービスへ送信せず、モデルファイルと認識処理をローカルに閉じる。

## 2. 目的

- 音声認識をローカル環境で完結させる。
- 特定キーを押している間だけ録音するプッシュ・トゥ・トーク操作を実現する。
- キーを離したら録音を停止し、認識結果を表示またはクリップボードへコピーする。
- WebGPU を第一候補の推論実行基盤として扱う。
- WebGPU 非対応環境でも WASM/CPU fallback で動作する。
- Python バックエンドなしで、Tauri + TypeScript 中心の構成にする。
- GPU のない、または GPU が弱いノート PC でも小型モデルで試せるようにする。
- 日本語音声認識を初期ユースケースに含める。

## 3. 非目的

- faster-Whisper を必須の認識エンジンにすること。
- Python バックエンドを前提にすること。
- CUDA 専用の高速化。
- 複数人会議のリアルタイム議事録作成。
- クラウド同期、ログイン、アカウント管理。
- モバイルアプリ対応。
- 話者分離。
- 音声編集ソフトのような詳細編集機能。

## 4. 技術方針

本仕様では WebGPU を主役にする。

推奨方針:

- 第一候補: `transformers.js` による Whisper 系 ASR。
- 第二候補: ONNX Runtime Web + WebGPU execution provider。
- fallback: WASM/CPU execution。
- アプリ外枠: Tauri。
- UI と推論制御: TypeScript。
- 音声取得: Web Audio API または Tauri 側のネイティブ補助。
- グローバルホットキー: Tauri plugin または Rust 側のショートカット処理。

補足:

- `faster-Whisper` は CTranslate2 ベースの Python/ネイティブ実装であり、WebGPU 中心の TypeScript アプリとは設計が分かれるため、初期版から外す。
- WebGPU がない PC でも動くことを重視し、小型かつ量子化済みモデルを優先する。
- 「GPU のないノート PC」は、WebGPU 非対応または低性能 GPU とみなし、CPU/WASM fallback を正式サポート対象に含める。

## 5. 対象環境

初期対象:

- Windows 11
- Tauri + Microsoft Edge WebView2
- マイク入力が利用可能な PC
- WebGPU 対応 GPU がある環境
- WebGPU 非対応または GPU 性能が低いノート PC

将来対象:

- macOS
- Linux

## 6. 推奨アーキテクチャ

### 6.1 全体構成

```text
Tauri Desktop App
  ├─ TypeScript Frontend
  │   ├─ UI
  │   ├─ recording state machine
  │   ├─ audio preprocessing
  │   ├─ model loader
  │   ├─ WebGPU / WASM inference
  │   └─ transcript history
  │
  ├─ Tauri Rust Layer
  │   ├─ global hotkey
  │   ├─ file system access
  │   ├─ clipboard
  │   └─ optional native audio bridge
  │
  └─ Local Model Cache
      ├─ Whisper ONNX / transformers.js models
      └─ tokenizer / processor files
```

### 6.2 推奨技術スタック

- デスクトップシェル: Tauri
- フロントエンド: TypeScript + React または Svelte
- 音声認識第一候補: `@huggingface/transformers`
- 音声認識第二候補: `onnxruntime-web`
- 推論 backend: WebGPU 優先、WASM/CPU fallback
- 音声処理: Web Audio API
- 設定保存: Tauri filesystem + JSON
- 履歴保存: SQLite または JSON
- モデル保存: ユーザーのアプリデータディレクトリ

## 7. 実行モード

### 7.1 WebGPU モード

- `navigator.gpu` が利用可能な場合に選択する。
- Whisper 系モデルを WebGPU で実行する。
- UI に GPU adapter 情報と実行モードを表示する。
- 推論中に UI が固まらないよう、Web Worker を利用する。

### 7.2 WASM/CPU モード

- WebGPU が使えない場合に自動選択する。
- 小型モデルを優先する。
- 推論時間が長くなる前提で、進捗表示とキャンセルを必須にする。
- 初回ロードと推論が重いため、モデルサイズと最大録音秒数に制限を設ける。

### 7.3 自動判定

起動時に以下を判定する。

1. WebGPU が利用可能か。
2. 必要なモデルがローカルにあるか。
3. 使用可能メモリに対してモデルが大きすぎないか。
4. WASM fallback が利用可能か。

判定結果に基づいて、推奨モデルと実行モードを UI に表示する。

## 8. 基本フロー

1. アプリ起動時に設定、マイク、モデル、WebGPU/WASM 状態を確認する。
2. ユーザーが指定キーを押す。
3. 録音状態に入り、マイク音声を取得する。
4. ユーザーが指定キーを離す。
5. 録音を停止し、音声データを 16 kHz mono PCM に変換する。
6. TypeScript 側の推論 worker に音声データを渡す。
7. WebGPU または WASM/CPU で音声認識する。
8. 認識結果を UI に表示する。
9. 設定に応じて、結果をクリップボードへコピーする。

## 9. 機能要件

### 9.1 プッシュ・トゥ・トーク

- ユーザーは録音開始キーを設定できる。
- キーを押している間だけ録音する。
- キーを離したら即座に録音を停止する。
- キーの長押しによる連続 keydown イベントは重複処理しない。
- keyup を取り逃がした場合に備え、最大録音秒数で自動停止する。
- ホットキー設定中は、その入力を録音トリガーとして扱わない。
- 初期キー候補は `F9` または `Right Ctrl` とする。

### 9.2 録音

- マイク入力デバイスを選択できる。
- 入力音量メーターを表示する。
- 無音状態が続く場合は警告する。
- 最大録音時間を設定できる。
- 初期値は最大 20 秒とする。
- WASM/CPU モードでは、初期値を短めに保つ。
- 録音中は明確な状態表示を行う。

### 9.3 音声認識

- Whisper 系モデルをローカルで実行する。
- WebGPU が利用可能な場合は WebGPU backend を優先する。
- WebGPU が利用できない場合は WASM/CPU に fallback する。
- 推論処理は Web Worker で行う。
- 日本語を初期推奨設定とする。
- 言語を選択できる。
  - `auto`
  - `ja`
  - `en`
- 推論中は UI に処理中状態を表示する。
- 推論中のキャンセルを提供する。

### 9.4 モデル

初期候補:

- `whisper-tiny`
- `whisper-base`
- `whisper-small`

GPU なしノート PC 向けの初期推奨:

- `whisper-tiny`
- 量子化モデル
- 短い録音時間

WebGPU 対応 PC 向け:

- `whisper-base`
- 必要に応じて `whisper-small`

MVP では `medium` 以上を必須にしない。

### 9.5 認識結果

- 最新の認識結果を画面に表示する。
- 認識履歴をローカルに保存する。
- 最新結果をクリップボードへコピーできる。
- 設定により、認識完了時に自動でクリップボードへコピーできる。
- ユーザー辞書を認識結果へ適用し、登録語を指定表記へ置換できる。
- 辞書置換が発生した場合、必要に応じて変換前テキストも保持する。

将来機能:

- アクティブな入力欄へ自動貼り付けする。
- 認識結果の末尾に改行を追加する。
- 認識結果を任意のテンプレートに差し込む。

### 9.6 設定

設定項目:

- ホットキー
- マイク入力デバイス
- Whisper モデル
- 実行モード
  - auto
  - webgpu
  - wasm
- 言語
- クリップボード自動コピー
- 自動貼り付け
- 最大録音秒数
- 履歴保存日数
- モデル保存先
- CPU fallback を許可するか
- ユーザー辞書
  - 変換前
  - 変換後
  - 有効/無効

設定はローカルファイルに保存する。

## 10. UI 要件

### 10.1 メイン画面

メイン画面には以下を表示する。

- 現在の状態
  - 待機中
  - 録音中
  - 認識中
  - エラー
- 現在のホットキー
- 選択中のモデル
- 実行モード
  - WebGPU
  - WASM/CPU
- 選択中のマイク
- 入力音量メーター
- 最新の認識結果
- 認識履歴
- 設定ボタン

### 10.2 診断表示

診断画面には以下を表示する。

- WebGPU 利用可否。
- GPU adapter 情報。
- 実際に選択された推論 backend。
- モデルロード時間。
- 推論時間。
- 録音秒数。
- real-time factor。
- fallback 理由。

### 10.3 状態表示

待機中:

- 「キーを押して録音」状態を示す。
- 現在の実行モードを表示する。

録音中:

- 録音時間を表示する。
- 音量メーターを動かす。
- 視覚的に録音中であることを明示する。

認識中:

- 処理中インジケーターを表示する。
- キャンセル操作を提供する。
- 同じ音声の二重送信を防ぐ。

完了:

- 認識結果を表示する。
- コピー、削除、再実行を選べる。

エラー:

- 短いエラーメッセージを表示する。
- 復旧方法を提示する。
- 詳細ログは折りたたみ表示にする。

## 11. 推論 API 設計

Python の HTTP バックエンドは作らない。TypeScript 内部に推論サービス層を用意する。

### 11.1 インターフェース案

```ts
type InferenceMode = "auto" | "webgpu" | "wasm";

type TranscribeRequest = {
  audio: Float32Array;
  sampleRate: 16000;
  language: "auto" | "ja" | "en";
  modelId: string;
  mode: InferenceMode;
};

type TranscribeResult = {
  text: string;
  language?: string;
  durationSec: number;
  inferenceSec: number;
  backend: "webgpu" | "wasm";
  segments?: Array<{
    start: number;
    end: number;
    text: string;
  }>;
};
```

### 11.2 Worker 分離

- モデルロードと推論は Web Worker で実行する。
- UI thread は録音、表示、設定操作を担当する。
- 推論中のキャンセルには `AbortController` 相当の制御を用意する。
- モデルロード済み worker を再利用し、毎回ロードし直さない。

## 12. 音声形式

推論入力形式:

- mono
- 16 kHz
- `Float32Array`

マイクから取得した音声が 44.1 kHz または 48 kHz の場合、推論前に 16 kHz へ resampling する。

録音データは原則として永続保存しない。必要な場合のみ、ユーザー操作で保存できるようにする。

## 13. モデル管理

- 初回起動時はモデル未導入状態を許容する。
- ユーザーが選択したモデルを Tauri 側でダウンロードし、アプリデータディレクトリの `models/` 配下に保存する。
- Transformers.js には Tauri の asset protocol 経由で保存済みモデルの URL を渡す。
- モデルダウンロード時のみネットワーク通信を行う。
- ダウンロード済みモデルではオフライン認識できる。
- モデルサイズ、推奨実行モード、必要メモリの目安を UI に表示する。
- GPU なしノート PC では `tiny` 量子化モデルを推奨する。

## 14. パフォーマンス要件

GPU なしノート PC での目標:

- `whisper-tiny` 相当のモデルを利用する。
- 5 秒以内の音声を現実的な待ち時間で認識する。
- 推論が遅い場合でも UI が固まらない。
- 推論中のキャンセルができる。

WebGPU 対応 PC での目標:

- 10 秒以内の音声を実用的な待ち時間で認識する。
- `base` または `small` を選択できる。
- 推論 backend と処理時間を UI で確認できる。

共通:

- 録音開始 latency は 100 ms 未満を目標とする。
- 録音停止は keyup 後すぐに反映する。
- 初回モデルロードには時間がかかる前提で、明確に表示する。

## 15. セキュリティ要件

- 音声データを外部サーバーへ送信しない。
- 推論はアプリ内で行う。
- モデルダウンロード先は許可された URL に限定する。
- 設定と履歴はユーザーのローカル領域に保存する。
- Tauri の filesystem scope を最小限にする。
- Tauri の allowlist/capability は必要な機能に限定する。

## 16. プライバシー要件

- 録音音声は必要な処理後に破棄する。
- 認識履歴はユーザーが削除できる。
- 履歴保存期間を設定できる。
- モデルダウンロード以外の通信を初期状態では行わない。
- ネットワーク通信が必要な場合は UI で明示する。

## 17. エラー処理

表示すべきエラー:

- マイクが見つからない。
- マイク権限がない。
- ホットキーが使用できない。
- WebGPU が利用できない。
- WebGPU 初期化に失敗した。
- WASM fallback が利用できない。
- モデルが未インストール。
- モデル読み込みに失敗した。
- モデルダウンロードに失敗した。
- メモリ不足。
- 録音時間が長すぎる。
- 音声認識に失敗した。

各エラーには以下を含める。

- ユーザー向けの短い説明。
- 復旧アクション。
- 開発者向け詳細ログ。
- fallback 可能な場合は fallback 選択肢。

## 18. 設定ファイル例

```json
{
  "hotkey": "F9",
  "microphoneDeviceId": "default",
  "model": "whisper-tiny",
  "inferenceMode": "auto",
  "language": "ja",
  "copyToClipboard": true,
  "autoPaste": false,
  "allowCpuFallback": true,
  "historyRetentionDays": 7,
  "maxRecordingSeconds": 20
}
```

## 19. MVP 範囲

MVP に含める:

- Tauri デスクトップアプリとして起動できる。
- TypeScript のみで推論制御を行う。
- グローバルホットキーを設定できる。
- キーを押している間だけ録音できる。
- キーを離すと Whisper 系モデルで認識する。
- WebGPU が使える場合は WebGPU で推論する。
- WebGPU が使えない場合は WASM/CPU で推論する。
- `whisper-tiny` 相当のモデルを利用できる。
- 日本語認識ができる。
- 認識結果を表示できる。
- 認識結果をクリップボードにコピーできる。
- 最低限の設定を保存できる。
- 実行モードと推論時間を表示できる。

MVP では後回しにする:

- faster-Whisper 対応。
- Python sidecar。
- アクティブアプリへの自動貼り付け。
- `medium` 以上の大きなモデル。
- 話者分離。
- クラウド同期。
- 複雑な履歴検索。
- 録音中の逐次認識。

## 20. 実装マイルストーン

### Milestone 1: WebGPU/WASM 推論検証

- Tauri + TypeScript の最小アプリを作成する。
- `navigator.gpu` の有無を検出する。
- `transformers.js` で Whisper 系モデルをロードする。
- WAV サンプルを読み込んで認識結果を返す。
- WebGPU と WASM fallback の切り替えを確認する。

### Milestone 2: 録音

- Web Audio API でマイク入力を取得する。
- 録音データを 16 kHz mono `Float32Array` に変換する。
- 録音時間と音量メーターを表示する。
- 録音停止後に推論 worker へ渡す。

### Milestone 3: ホットキー

- Tauri 側でグローバルホットキーを実装する。
- キー押下で録音開始する。
- キー解放で録音停止する。
- keyup 取り逃がし対策として最大録音秒数で停止する。

### Milestone 4: 設定とモデル管理

- ホットキー設定を保存する。
- モデルと言語を選択できるようにする。
- モデルダウンロードとローカル保存を実装する。
- CPU fallback 設定を追加する。

### Milestone 5: 履歴と配布準備

- 認識履歴を保存する。
- クリップボードコピーを実装する。
- Windows 用ビルドを作る。
- 初回起動時のモデル保存先を整える。
- エラー表示と診断ログを整備する。

## 21. 受け入れ基準

- 指定キーを押している間だけ録音される。
- 指定キーを離すと録音が停止する。
- 録音停止後、ローカルの Whisper 系モデルで音声認識される。
- WebGPU が使える環境では WebGPU backend が選択される。
- WebGPU が使えない環境では WASM/CPU backend で動作する。
- 認識結果が画面に表示される。
- 認識結果をクリップボードへコピーできる。
- インストール済みモデルならネットワークなしで認識できる。
- 推論中も UI が操作不能にならない。
- 実行モード、モデル、推論時間が確認できる。

## 22. 未決事項

- 第一候補を `transformers.js` に固定するか、ONNX Runtime Web も同列に扱うか。
- 初期ホットキーを `F9` にするか `Right Ctrl` にするか。
- 初期モデルを `whisper-tiny` にするか、量子化 `whisper-base` にするか。
- 日本語固定を初期値にするか、自動言語判定を初期値にするか。
- 自動貼り付けを MVP に含めるか。
- 履歴を暗号化するか。
- 録音中の逐次認識を将来サポートするか。

## 23. 技術リスク

- WebGPU は環境差が大きく、WebView2、GPU driver、OS 設定によって利用できない場合がある。
- GPU なしまたは低性能ノート PC では推論が遅くなる。
- Whisper 系モデルは小型でも初回ロードとメモリ使用量が大きい。
- Web Worker とモデルキャッシュの設計が不十分だと UI が重くなる。
- 日本語認識品質はモデルサイズに強く依存する。
- 自動貼り付けは、認識完了時のアクティブウィンドウが変わっていると誤入力につながる。

## 24. 初期実装方針

初期版は以下で実装する。

- Tauri デスクトップアプリ。
- TypeScript フロントエンド。
- `transformers.js` を第一候補にした Whisper 系 ASR。
- ONNX Runtime Web は代替案または比較検証用として残す。
- WebGPU 優先、WASM/CPU fallback 必須。
- グローバルホットキーによるプッシュ・トゥ・トーク。
- キー解放後にまとめて音声認識。
- GPU なしノート PC 向けに `whisper-tiny` 量子化モデルを初期推奨にする。

この方針により、「WebGPU を主役にする」「Python バックエンドを省く」「GPU がないノート PC でも試せる」「特定キーを押している間だけ録音する」という主要要件を満たす。

## 25. 参考にした公式情報

- Hugging Face Transformers.js は、WebGPU 上でモデルを実行するガイドと、自動音声認識のタスク対応を提供している。
- ONNX Runtime Web は、WebGPU execution provider を提供している。
- Tauri は Windows で WebView2 を利用するため、実際の WebGPU 利用可否は WebView2 Runtime と端末環境に依存する。

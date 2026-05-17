# WebGPU Whisper

WebGPU Whisper は、特定のキーを押している間だけ録音し、キーを離したらローカルで音声認識するデスクトップアプリです。

Tauri + TypeScript + Transformers.js で実装しており、Python backend や faster-Whisper は使いません。既定モデルは `onnx-community/whisper-large-v3-turbo` です。WebGPU が使える環境では WebGPU を優先し、使えない場合は WASM/CPU に fallback します。

## 主な機能

- プッシュ・トゥ・トーク録音
- 既定ホットキー: `F9`
- Whisper Turbo によるローカル音声認識
- WebGPU / WASM 実行モードの切り替え
- 日本語、英語、自動言語判定の選択
- マイク入力デバイスの選択
- 認識結果の表示と履歴保存
- 認識結果のクリップボードコピー
- ユーザー辞書による認識結果の置換
- 推論 backend、モデル読み込み時間、推論時間の診断表示

## 必要環境

- Windows 11
- Node.js
- Rust
- Tauri のビルドに必要な Windows 開発環境
- Microsoft Edge WebView2 Runtime
- マイク入力

WebGPU を使う場合は、WebGPU 対応 GPU、対応ドライバー、対応 WebView2 Runtime が必要です。

GPU がない、または WebGPU が使えないノート PC でも WASM/CPU fallback で動作します。ただし Whisper Turbo は大きなモデルなので、CPU ではかなり遅くなる可能性があります。その場合はアプリ内の Model 設定で `Whisper Tiny` または `Whisper Base` を選んでください。

## セットアップ

依存関係をインストールします。

```powershell
npm install
```

開発サーバーだけを起動する場合:

```powershell
npm run dev
```

Tauri デスクトップアプリとして起動する場合:

```powershell
npm run tauri:dev
```

フロントエンドをビルドする場合:

```powershell
npm run build
```

Windows アプリとインストーラーを作成する場合:

```powershell
npm run tauri:build
```

ビルド成果物は以下に生成されます。

```text
src-tauri/target/release/webgpu-whisper.exe
src-tauri/target/release/bundle/
```

## 使い方

1. アプリを起動します。
2. 必要に応じて Settings を開きます。
3. Model を選びます。
   - 既定: `Whisper Large v3 Turbo`
   - GPU なし PC 推奨: `Whisper Tiny`
   - 軽めの検証: `Whisper Base`
4. Inference を選びます。
   - `Auto`: WebGPU を優先し、失敗時に WASM/CPU fallback
   - `WebGPU`: WebGPU を明示
   - `WASM/CPU`: CPU fallback を明示
5. Language を選びます。
   - `Japanese`
   - `English`
   - `Auto`
6. `Load model` を押してモデルを読み込みます。
7. `F9` を押している間だけ話します。
8. `F9` を離すと録音が止まり、認識が始まります。
9. 認識結果が Latest Transcript に表示されます。

画面上の `Hold to record` ボタンをマウスで押している間も録音できます。

## 辞書機能

Settings の Dictionary で、認識後に置換したい単語を登録できます。

例:

```text
ギットハブ -> GitHub
オープンAI -> OpenAI
オープンエーアイ -> OpenAI
```

辞書は認識結果の表示、履歴保存、自動コピーの前に適用されます。履歴には変換後テキストが保存され、変換が発生した場合は Raw として変換前テキストも表示されます。

## 初回モデル読み込み

初回の `Load model` または初回認識時に、Tauri 側が Hugging Face から必要なモデルファイルを取得し、アプリデータディレクトリへ保存します。

初回のみネットワーク接続が必要です。保存後はアプリ内のローカルモデル配信サーバーから `http://127.0.0.1:<port>/models/...` として配信し、Transformers.js に読み込ませます。このサーバーはアプリ起動中のみ `127.0.0.1` で待ち受けます。

保存先は Windows では概ね以下の配下です。

```text
%APPDATA%\local.webgpu-whisper.desktop\models\
```

実際の保存先はアプリの Diagnostics に `Model path` として表示されます。

Whisper Turbo は大きいため、初回読み込みに時間がかかります。GPU なし PC ではまず `Whisper Tiny` で動作確認することを推奨します。

## 設定項目

- `Hotkey`: 録音に使うキー
- `Model`: 使用する Whisper モデル
- `Inference`: `Auto` / `WebGPU` / `WASM/CPU`
- `Language`: 認識言語
- `Microphone`: マイク入力デバイス
- `Max recording seconds`: 最大録音秒数
- `Copy automatically`: 認識後に自動コピー
- `Allow WASM/CPU fallback`: WebGPU 失敗時の CPU fallback 許可
- `Dictionary`: 認識後の単語置換辞書

設定と履歴は現在 `localStorage` に保存しています。モデルファイルは Tauri のアプリデータディレクトリに保存します。

## 実装メモ

- UI: React + TypeScript
- Desktop shell: Tauri v2
- ASR: `@huggingface/transformers`
- 既定モデル: `onnx-community/whisper-large-v3-turbo`
- 推論処理: Web Worker
- 録音: Web Audio API
- ホットキー: `@tauri-apps/plugin-global-shortcut`
- クリップボード: `@tauri-apps/plugin-clipboard-manager`

関連ファイル:

- `src/App.tsx`: メイン UI と状態管理
- `src/workers/transcribe.worker.ts`: Whisper 推論 worker
- `src/lib/audio.ts`: 録音と 16 kHz resampling
- `src/lib/hotkeys.ts`: Tauri/global shortcut とブラウザ fallback
- `src/lib/settings.ts`: 設定と履歴の保存
- `src/lib/dictionary.ts`: 辞書置換
- `src-tauri/src/lib.rs`: モデル保存、モデルダウンロード、Tauri コマンド
- `src-tauri/tauri.conf.json`: Tauri 設定
- `docs/spec.md`: 仕様書

## 注意点

- Whisper Turbo は GPU なし環境では重いです。
- `F9` が他アプリや OS 側で使われている場合は別のキーに変更してください。
- WebGPU が使えるかどうかは OS、GPU、ドライバー、WebView2 Runtime に依存します。
- 開発サーバーをブラウザで開いた場合、Tauri のグローバルホットキーや clipboard plugin は使えません。その場合はブラウザ内のキーイベントと Web Clipboard API の fallback で動きます。
- 現時点では録音中の逐次認識ではなく、キーを離した後にまとめて認識します。

## トラブルシュート

### モデル読み込みが遅い

`Whisper Large v3 Turbo` は大きいモデルです。`Whisper Tiny` に変更して確認してください。

### WebGPU が使えない

Inference を `Auto` または `WASM/CPU` にしてください。Diagnostics の WebGPU と Backend 表示で実行状態を確認できます。

### 録音できない

Windows と WebView2 のマイク権限を確認してください。Settings の Microphone で `Default` または利用したい入力デバイスを選び直してください。

### ホットキーが反応しない

別アプリと競合している可能性があります。Settings の Hotkey を `F8` や `RightControl` などに変更してください。

## 参考

- [Transformers.js](https://huggingface.co/docs/transformers.js)
- [onnx-community/whisper-large-v3-turbo](https://huggingface.co/onnx-community/whisper-large-v3-turbo)
- [Tauri](https://tauri.app/)

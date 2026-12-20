# StandRig

[**v0.3.1 ソースZIPを入手**](https://github.com/sayaka-aiart/StandRig/releases/tag/v0.3.1) · [日本語](README.md) | [English](README.en.md)

**AIから編集できる2Dモデリングコアと、組み込み可能な再生ランタイム。**

パーツ分け済みPSDを読み込み、MCP対応のAIクライアントからメッシュ・デフォーマー・キーフォームを編集し、数値パラメータで動かせます。PSD読込と動作確認用のブラウザUIも付属します。

![パーツ分け済みキャラクターPSDを読み込んだStandRigの実画面](docs/images/character-preview.jpg)

パーツ分け済みキャラクターPSDを読み込んだ実画面です。掲載キャラクターのPSD・モデルは同梱していません。「サンプルを試す」では図形モデルが開きます。画像は検証用ポート5196で撮影しており、通常の起動先は5180です。[掲載画像の扱い](docs/images/NOTICE.md)

## できること・対応範囲

**このリポジトリに含まれるのはStandRig本体です。ConnectとCubism API Bridgeは別アプリで、必要な用途に応じて導入します。**

### StandRig本体：モデリング・ブラウザ再生

| 機能 | 本体でできること |
| --- | --- |
| 素材の読み込み | パーツ分け済みPSDの画像レイヤー・位置・階層などを取り込む |
| 汎用3Dヘッド | [パーツ分けした原画から頭部XYを作る](docs/HEAD-XY.md)。顔・耳から横髪まで生成範囲を選び、左右40°・上下30°の25姿勢をアートメッシュに転送。別の原画にも[立体の設定](templates/head-xy.head.json)を再利用できます |
| 身体X（体の左右回転） | [パーツ分けPSDから身体Xを作る](#パーツ分けpsdから身体xを作る)。首元から足先までを左右40°ずつ回す9姿勢を生成し、3D素体と2Dモデルを並べて確認できます |
| モデリング | MCP / HTTP APIから編集、試行、数値QA、確定、復元。AI操作には別途MCP対応クライアントが必要 |
| 参照画像との比較 | [参照画像に合わせて変形キーの候補を作成](docs/GEOMETRY.md#参照画像から変形を調整する)。Rustでの特徴点探索、プレビューでのWebGL 2画像比較に対応 |
| 陰影・揺れ・ワープ | [首の陰影、髪や服のXPBD物理、パーツごとのワープ、UV局所照明](#陰影揺れワープを加える)をモデルに設定 |
| 3D投影 | [3D骨格とIKで変形を作る](docs/GEOMETRY.md#3d骨格を使った変形)。左右の参考画像による奥行き調整と25方向のプレビュー、顔の曲面追従、視線・瞬き、局所陰影、髪や服の3D物理に対応 |
| 立体表現と描き足し支援 | [輪郭からの奥行き推定、遮蔽、接続部の不足範囲と補完候補](docs/GEOMETRY.md)をMCP / HTTP APIから検査。VRM不要 |
| AI用変形 | smooth / relax / inflate / pinch / bend / contour-follow。ArtMesh以外のBlend Shapeにも対応（[APIと制限](docs/DEFORM.md)） |
| 再生 | 透過再生ページ、スライダー・数値パラメータ入力、モーションJSON再生、ブラウザへのランタイム組み込み |
| 頂点変形の高速化 | 標準描画とGPU描画の両方で、共有ワープのキー探索をまとめ、表情で使う頂点の索引を再利用。モデルの再読み込み時に索引を作り直します。 |
| 表情・母音 | 表情と「あ・い・う・え・お・無音」の口形を登録・プレビューし、.srigへ保存。Live2Dの表情 `.exp3.json` と口形 `.motionsync3.json` を読み込み・書き出し（[使い方と互換範囲](docs/FACIAL.md)） |
| ARKit表情の制作 | 「姿勢・再生」から52項目を一括追加し、個別にプレビュー。作成したBlend Shapeとパラメーターを画像込みモデル（.srig）に保存（[作成手順](docs/FACIAL.md#arkit-52項目の作成と確認)） |
| 書き出し | モデルJSON、画像込みモデルJSON。Connectへの持ち出しには画像込みを使用 |
| 外部入力の受信 | 外部ツールが生成した数値を受け取るAPI。カメラでの追跡処理は含まない |
| OBS用の再生ページ | 別途起動したOBSのブラウザソースに指定できる。本体にOBS制御・Spout2送信は含まない |

**PSDを読み込むだけでは、完成した動きは付きません。** AIへ指示して必要な設定を作り、実際の表示を確認します。自動パーツ分け、AIモデル、画像生成サービスは提供しません。

### StandRig Connect：カメラ追跡・ネイティブ配信（別アプリ）

| 機能 | Connectでできること |
| --- | --- |
| カメラトラッキング | 顔・目・視線・口の追跡、調整、中立校正。任意の上半身追従にも対応（肩・腰からの推定） |
| Perfect Sync | iFacialMocapのUDP入力とVBridgerのVMC表情出力を受信。VMC独自出力の割り当てを画面またはローカルHTTP APIで編集（[接続手順](https://github.com/sayaka-aiart/standrig-connect/blob/main/docs/FACIAL-API.md#perfect-syncのトラッキング)） |
| Windowsでの単独再生 | 画像込みの `.srig` を開くと、頭部XYや[モデルに設定した陰影・揺れ・ワープ](https://github.com/sayaka-aiart/standrig-connect/blob/main/docs/MODEL-FORMATS.md#spatial-playback)を本体やブラウザを起動せずに再生 |
| モーション・待機 | StandRigモーション再生、呼吸・揺れ・ランダム微動 |
| 外部パラメータAPI | ローカルHTTPで一覧・値域取得、一時上書き、解除。Connectへ直接入力でき、本体の起動は不要 |
| 音声リップシンク | 録音入力から校正済み5母音を推定し、登録した口形を再生。音量・無音判定・口の追加遅延を調整 |
| 表情・母音再生 | 本体で登録し.srigへ保存した表情・口形の選択、強度調整、混合、解除。ConnectのUI・HTTP APIから操作 |
| モデルスロット | モデルとトラッキング調整をアプリ内に保存 |
| OBS向け出力 | ゲーム／ウィンドウキャプチャ用の出力画面、オプションのSpout2送信。OBSは別途必要 |

### Cubism API Bridge：Cubism Editor連携（別アプリ）

| 機能 | Bridgeとの接続でできること |
| --- | --- |
| 必要なもの | 別途起動したCubism API Bridgeと、対応するCubism Editor・接続許可 |
| StandRigからの情報取得 | Cubism Editorのモデル・パラメータ・パーツ・デフォーマー・物理情報などを取得 |
| StandRigからの一時操作 | Cubismのパラメータ値を一時設定・解除 |
| Bridge単独のAPI | Bridge自身のHTTP / Python APIも利用可能。StandRigの接続機能とは提供範囲が異なる |

StandRigから操作できるのは情報の取得とパラメータの一時設定・解除です。[Bridge接続の範囲と設定](docs/CUBISM-BRIDGE.md)

## 最初に試す

必要なものは **Node.js 22.12以上の22系、または24以上**とブラウザです。確認済みの環境はWindows / Node.js 24です。初回インストールにはインターネット接続が必要です。サンプルの表示とスライダー操作にはAIの契約やMCP接続は不要です。

### 1. ファイルを入手する

このリポジトリをGitHub DesktopでCloneするか、**Code → Download ZIP**でダウンロードして展開します。Releasesに公開されたソースZIPも使えます。

`README.md`、`package.json`、`start-modeling-tools.cmd` があるフォルダを開きます。ZIPを開いたまま実行せず、先に展開してください。

### 2. 起動する

**Windows:** `start-modeling-tools.cmd` をダブルクリックします。初回インストール、ビルド、サービス起動を行います。コマンド画面は使用中そのまま開いておきます。

**ターミナルから:** リポジトリのフォルダへ移動して実行します。

```sh
npm ci
npm run build
npm start
```

`StandRig local service: http://127.0.0.1:5180` が表示されたら、ブラウザで **http://127.0.0.1:5180/** を開きます。ブラウザは自動では開きません。

### 3. サンプルを動かす

1. **「サンプルを試す」** を押します。現在のモデルは先にチェックポイントへ保存されます。
2. **「再生画面を開く」** を押します。
3. 元の画面を下へスクロールし、**Angle Z**（`ParamAngleZ`、頭の傾き）、**Mouth**（`ParamMouthOpen`、口の開き）などのスライダーを動かします。再生画面にも反映されれば基本動作を確認できています。

サンプルは図形モデルです。設定のないパラメータを動かしても対応する動きは出ません。モーション未読込時の「再生」は時間更新・物理演算を進めます。モーション読込後はそのモーションも再生します。カメラ追跡は始まりません。

モデルプレビューの下にある **− / +** で表示倍率を50〜500%に調整します。プレビュー上のマウスホイールでは、カーソル位置を中心に拡大・縮小できます。100%より拡大している間は、ドラッグで表示位置を動かせます。倍率ボタンを押すと、100%の中央表示に戻ります。

「姿勢・再生」の **「XYパッドを追加」** で、2つ以上のパラメータをまとめられます。最初は顔のAngle X・Y・Zをまとめて表示します。パッドをドラッグすると表示中の2軸が同時に変わります。3軸以上の組ではX軸・Y軸の選択を切り替え、ほかの軸は同じ枠内のスライダーで調整できます。「編集」で組み合わせを変更し、「解除」で個別のスライダーへ戻せます。組み合わせと表示軸はモデル名ごとにブラウザへ保存され、`.srig` には含まれません。矢印キーでも操作でき、Shift併用で10刻み、Homeで表示中の2軸を初期値へ戻します。

新しくPSDから作るモデルは [Live2D Cubismの標準パラメータ規約](https://docs.live2d.com/cubism-editor-manual/standard-parameter-list/) に合わせます。顔・身体・視線の上下はプラスが上、身体の角度は標準で−10〜+10です。目は0で閉じ、1で開きます。口の開閉は `ParamMouthOpenY`、笑顔・への字は `ParamMouthForm` です。丸口・横長口にはStandRig独自の `ParamMouthRound` を使えます。従来のモデルは保存時の規約で動作し、XYパッドはモデルに合わせて上下の入力値を選びます。

Cubism規約のモデルでは、**口のXYパッド**に [Cubismモーションシンク「基本」の配置例](https://docs.live2d.com/cubism-editor-manual/motion-sync/) に基づく「あ・い・う・お」の目安が点線で表示されます。点線のラベルを押して口形を調整し、「母音を登録／編集」から保存できます。「え」と無音もモデルに合わせて登録します。登録済みのラベルを押すと、パッドの2軸以外も含めた保存済みの口形をプレビューします。Connectで同じ口形を使うには、登録後に画像込みモデル（`.srig`）を書き出して開き直します。

### 4. 動作デモを試す

プレビュー上部の **「動作デモ」** で種類を選び、**「デモを開始」** を押します。

- **Showcase — Fast & Wide:** 顔・体・視線・表情を自動で動かします。
- **Mouse + Expressions:** プレビュー上のマウス位置に顔・体・視線が追従し、瞬き・ウィンク・口の開閉を自動で加えます。マウスをプレビュー外へ出すと中央へ戻ります。

両方ともプレビューと再生画面へ反映されます。**「デモを停止」** で開始前の姿勢・再生状態へ戻ります。スライダーや外部パラメータ入力、「再生」「一時停止」「初期値」、モデル変更でもデモを終了します。モデルの保存内容は変更しません。サービスで動くため、ブラウザタブを閉じるだけではデモは止まりません。

設定がある部位だけが動きます。サンプルは頭の傾き・口の開閉などの基本動作を確認するためのもので、全表情の実演ではありません。未設定のPSDへ動きを自動作成する機能ではなく、最大姿勢の品質検査を代替するものでもありません。

## 自分のPSDを使う

1. **「PSDを選択」** で1ファイル選び、**「PSDを読み込む」** を押します。
2. 表示位置・重なり・色・表示/非表示が意図どおりか確認します。
3. AIを接続し、動かしたい部位と範囲を伝えます。

この画面で読み込める素材は **PSDのみ** で、描画内容のある画像レイヤーが2つ以上必要です。PNG直接読込、統合画像・単一レイヤーPSD、PSB、自動パーツ分けは対象外です。レイヤー数だけでは適切なパーツ分けか判定できません。Photoshopの全機能を再現するものではありません。[PSD入力ガイド](docs/PSD.md)を参照してください。

## パーツ分けPSDから身体Xを作る

`body:x` は、正面の立ち絵から体の左右回転を作るコマンドです。胴体・腕・脚・衣装の奥行きに合わせて、`ParamBodyAngleX` に −40° から +40° までの9姿勢を設定します。生成後もStandRigで各姿勢のメッシュを編集できます。頭部XYや髪、物理演算は別途設定します。

1. **レイヤーを調べる**　ビルド後、StandRigフォルダの隣に `work` を作り、原画を `work/source.psd` として置きます。StandRigフォルダで次のコマンドを実行します。

   ```sh
   npm run --silent body:x -- --inspect ../work/source.psd
   ```

2. **部位を割り当てる**　[設定例](templates/body-x.json)を `../work/body.json` にコピーし、キャンバス寸法、首元と足底の座標を原画に合わせます。各パーツの `psdId` に手順1の `layers` にある `id`、`bind` に部位や衣装の名前、`order` に角度ごとの描画順を指定します。
3. **検査して書き出す**　1行目でメッシュの反転や描画順の切り替わりを検査します。成功したら2行目で新しいモデルを書き出します。`--out` には毎回、まだ存在しないフォルダを指定します。作業中のモデルは変わりません。

   ```sh
   npm run body:x -- --plan ../work/body.json --psd ../work/source.psd --out ../work/check
   npm run body:x -- --plan ../work/body.json --psd ../work/source.psd --out ../work/result --phase import
   ```

`../work/result/Body-X.html` をブラウザで開き、スライダーで左右端と途中の角度を見比べます。肩・袖・腰に隙間がないか、脚の前後関係が自然に切り替わるかを確認してください。編集用の `Body-X.srig`、10秒の往復モーション `Body-X.standrig-motion.json`、3D素体 `Body.glb` も同じフォルダに出力されます。[身体Xの詳しい設定と衣装の調整](docs/BODY-X.md)

## 汎用3Dヘッドで頭部XYを作る

1. **「汎用3Dヘッドで頭部XYを作る ↗」** で現在のモデルを開きます。原画がなくても、StandRigを起動して[サンプル](http://127.0.0.1:5180/head.html)で試せます。
2. 顔ベースと髪の範囲を選び、**「原画に合わせる」** を押します。**「回転軸と顔の奥行き」** でダミーの首を見ながら、左右軸の前後と上下軸の高さを調整できます。ダミーはプレビュー専用です。顎や鼻の形も調整したら **「25姿勢のXYを生成」** を押し、顔をドラッグして左の3Dと右の2Dを見比べます。斜めを向いたときの目尻や髪の生え際も確認してください。
3. **「.srig を書き出す」** で、左右（`ParamAngleX`）と上下（`ParamAngleY`）の変形を画像と一緒に保存します。Connectにはこのファイルを渡します。別の原画に立体や髪の設定を再利用するときは **「設定を書き出す」** で `.head.json` を保存します。

プレビューとファイルの書き出しだけなら、作業中のモデルは変わりません。本体で編集を続けるには **「StandRigに反映」** で内容を確認し、**「保存して切り替える」** を押します。[頭部XYの調整・保存手順](docs/HEAD-XY.md)

本体と生成後の3Dヘッド画面で **「頭部XY・表情を検査」** を開くと、顔を斜めに向けたときの閉眼や口の開閉、登録表情を調べられます。メッシュが急に跳ねた箇所は前後3姿勢、表情で歪んだ三角形は同じ角度の標準表情と並べて表示します。[検査の使い方](docs/HEAD-XY.md#頭部xyと表情の検査)

### 陰影・揺れ・ワープを加える

次の4機能は頭部XYとは別にモデルに設定します。設定を保存してから画像込みの `.srig` を書き出すと、Connectでも再生できます。

| 機能 | モデルに設定する内容 |
| --- | --- |
| [首の陰影](docs/GEOMETRY.md#輪郭から立体形状と遮蔽を推定する) | 首のパーツに `contourShade` の `neck` プロファイルを指定し、顔の向きに合わせて顎下の影を変えます。 |
| [髪や服のXPBD物理](docs/GEOMETRY.md#髪と衣服の奥行き) | 毛束や布の曲がり、前後の揺れ、ねじれを変形に割り当てます。肩などに当たったときの動きも調整できます。 |
| パーツごとのワープ | 親の変形に、個々のパーツの `part.warp` とピンの動きを重ねます。例えば、頭全体を動かしながら毛先だけを曲げられます。 |
| [UV局所照明](docs/GEOMETRY.md#パーツ内の明暗を変える) | `light.local` で姿勢ごとの明暗をパーツ内に記録します。前髪が顔に落とす影や、髪の一部の光沢を表現できます。 |

### 腕と手の揺れを設定する

上腕を `upper-arm`、前腕を `forearm`、手を `hand` として確定し、袖には `clothing` を使います。振り子やばねの出力パラメータを各パーツのアートメッシュに割り当てると、体の動きに少し遅れて腕や手が動きます。肩、肘、手首のつなぎ目と、停止後に揺れが収まることを確認してください。

腕と手はメッシュのキーやブレンドシェイプで変形させます。パーツ全体の移動・回転や共有デフォーマーへの物理出力は制限されます。対応する旧形式の腕設定は役割を上書きせずに読み込めます。[役割と旧モデルの判定条件](docs/API.md#arm-and-hand-physics)

## AIを接続する

stdio MCPに対応したAIクライアントを別途用意します。AIの契約・料金・ツール実行設定は、そのクライアント側で管理します。StandRigのサービスは起動したままにします。

`mcpServers` 形式を受け付けるクライアントでは、次を登録します。`args` を自分の配置先の**絶対パス**へ置き換えてください。

```json
{
  "mcpServers": {
    "standrig": {
      "command": "node",
      "args": ["C:/path/to/StandRig/packages/mcp/src/cli.mjs"],
      "env": { "STANDRIG_URL": "http://127.0.0.1:5180" }
    }
  }
}
```

設定の保存場所・書式はクライアントによって異なります。[MCP接続ガイド](docs/MCP.md)に確認方法をまとめています。

最初にAIへ渡す文章の例です。

> StandRigのMCPリソース standrig://docs/contract と standrig://docs/guide を読んでください。standrig_contextで現在のモデルを確認し、パーツ構成と設定済みの動きを説明してください。まだモデルは変更しないでください。

モデリング依頼の例です。

> このPSDから、まず目の開閉を設定してください。既存のパーツIDと構造を確認し、操作ルールに従って必要な参照画像とマニフェストを準備してから、dry-run、数値QA、確定、実際の表示確認の順に進めてください。参照画像を用意する手段が足りない場合は、必要な資料を説明してください。

MCPだけでは参照画像の新規作画や任意ファイルの保存はできません。AIクライアントのファイル・画像ツール、または利用者が用意した資料を使います。数値QAの合格だけで見た目の完成を判定しないでください。

## モーションファイルを再生する

サンプルを読み込み、画面の「モーションJSONを選択」で `examples/sample.standrig-motion.json` を選び、「モーション再生」を押してください。一時停止・停止・再生位置・速度・ループ・JSON書き出しを操作できます。AIからは `standrig_motion` を使います。

再生するファイルはStandRigモーションJSON形式です。各項目とAPIの使い方は[モーション仕様](docs/MOTION.md)を参照してください。

## 保存・復元・受け渡し

- 読み込みと確定した編集はサーバー側へ保存されます。スライダー操作や再生状態は一時的で、モデルの編集にはなりません。
- 既定の保存先は **`workspace/`**。モデルは `workspace/public/rig.json`、復元点は `workspace/checkpoints/`、bundle出力は `workspace/exports/` に入ります。
- PSD/サンプルの読み込み・HTTP/MCPでの編集・復元では、検証に合格してから保存直前にチェックポイントを自動作成します。復元は `standrig_checkpoint` で一覧を取得し、現在のrevisionとIDを使って `standrig_restore` を呼びます。
- Connectへの受け渡しには[画像込みの `.srig`](#画像込みモデルの書き出し)を使います。MCPからは `standrig_export` で画像を含む **bundle** も作れます。[bundleを読み込む手順](docs/API.md#portable-bundle-import)
- 元PSD・参照画像も別途バックアップしてください。`workspace/` はGit・配布ZIP対象外なので、pushしても作業データのバックアップにはなりません。

別モデル用の保存先を指定する例です。同じ保存先に複数のサービスを起動しないでください。

```sh
npm start -- --data-dir "C:/Models/My Character"
```

停止はコマンド画面で **Ctrl+C**。次回は起動ファイル、または `npm start` で再開します。ソース更新後は `npm ci` と `npm run build` をやり直します。


画像込みモデルの標準拡張子は `.srig` です。中身は従来と同じJSONで、既存の画像込み `.json` もStandRigとConnectの両方で読み込めます。StandRig本体の「素材を読み込む」→「モデルを選択（.srig / .json）」から再編集用に読み込めます。`.srig` にPSD原本・Connectの設定は含みません。

### 画像込みモデルの書き出し

画面の「素材を読み込む」内にある「画像込みモデルを書き出す（.srig）」を押すと、保存済みモデルとパーツPNGを内包した `model.srig` をダウンロードします。保存先はブラウザの設定に従います。PSDや画像フォルダを別途渡す必要はありません。プレビューで一時的に操作した姿勢や、外部アプリのトラッキング設定は含みません。通常の「モデルJSONを書き出す」は外部画像参照が残る場合があるため、別アプリへの持ち出しには画像込みを使用してください。

### モデルJSONの読み込み

「素材を読み込む」で「モデルを選択（.srig / .json）」→「モデルを読み込む」を押します。rig.json、画像込みモデルJSON、StandRig bundleに対応します。通常のrig.jsonの参照画像は、同じStandRig環境の画像保存先に必要です。別環境へ移す場合は画像込みモデルJSONを使ってください。検証に成功すると、現在のモデルをチェックポイントに保存してから読み込みます。bundleのトラッキング設定は読み込みません。

## 外部アプリとの連携

以下は別アプリを導入する場合の手順です。

### StandRig Connect：トラッキング・配信

[**StandRig Connect**](https://github.com/sayaka-aiart/standrig-connect)は、StandRigで作ったモデルをカメラで動かし、OBSへ出力する別のWindowsアプリです。[Connect v0.3.1 のWindows版ZIP](https://github.com/sayaka-aiart/standrig-connect/releases/tag/v0.3.1)を利用できます。初回セットアップやソースからのビルド手順は[ConnectのREADME](https://github.com/sayaka-aiart/standrig-connect#readme)を参照してください。

- 顔の向き・目・視線・口のトラッキングと調整、中立校正。
- モデルとトラッキング調整のアプリ内スロット保存。
- StandRigモーション再生と、呼吸・揺れ・ランダム微動の待機プリセット。
- OBSのゲーム／ウィンドウキャプチャ、オプションのSpout2送信。

StandRig側でモデリングと動作確認を終えたら、**「画像込みモデルを書き出す（.srig）」** を押し、Connectの「モデル」タブから `.srig` を開きます。「モーション」タブの **「自動動作デモ（顔・体・目・口）」** で、カメラを使わずに頭部XYの動きを確認できます。

パーツ画像を含む1ファイルで持ち出せるため、Connectでの再生中にStandRig本体・ブラウザ・PSDは不要です。通常の「モデルJSONを書き出す」で得られる画像なしのJSONとは異なります。

Connectの操作画面は最小化・トレイ格納中も処理を継続します。OBSのゲーム／ウィンドウキャプチャでは出力画面を表示しておきます。Spout2は出力画面を非表示にできますが、対応ビルドとOBS側の別途プラグインが必要です。任意の上半身追従は肩・腰から体の向きや傾きを推定します。腕・全身トラッキングには対応しません。

Connectの外部パラメータAPIは `http://127.0.0.1:22036` で、パラメータ一覧・値域の取得、一時上書き、個別／全解除に対応します。AIのスクリプトや外部ツールから直接呼び出せるため、StandRig本体の起動は不要です。認証情報は `%LOCALAPPDATA%\StandRigConnect\api-session.json` に保存され、Connectの「API」タブで場所を確認できます。認証ファイルは共有・コミットしないでください。

上書きは指定項目だけに適用し、既定1秒（指定可能範囲100～10000ms）で解除して通常入力へ戻ります。連続操作では期限前に更新します。モデル切替後はセッションIDの再取得が必要です。Stream Deck等からはHTTP呼出しに対応したスクリプトやアクションを利用する想定で、専用プラグイン・組み込みホットキー設定は未実装です。

表情・母音は本体の「表情・母音を登録／編集」で作成し、画像込みモデル（.srig）を書き出します。対応するConnectを更新・ビルドして読み込むと、「表情・母音」タブで選択・強度調整・解除できます。Connectの **GET / POST `/api/v1/facial`** は登録一覧・状態取得、表情選択、母音の指定・混合、解除に対応します。認証とモデルセッションは数値APIと共通で、指示は描画スレッドで反映します。表情・母音は解除まで継続し、カメラ・モーションと併用できます。数値APIの上書きは両方より優先します。[Connect側の使い方・API](https://github.com/sayaka-aiart/standrig-connect/blob/main/docs/FACIAL-API.md)。古いConnectビルドでは新しい登録データを再生できません。

登録・編集とLive2D `.exp3.json` の読込・書出しはStandRig本体、カメラ追従・OBS出力と外部アプリからの選択はConnectが担当します。ConnectはuLipSync由来のMFCC処理で、利用者が校正した5母音を音声から推定できます。「リップシンク」タブで入力機器・校正・適用を設定し、口形だけの追加遅延0～2000msを調整します。モデルにはA/I/U/E/O/Silenceを登録してください。配信用音声はConnectから送らず、自動同期は行いません。[音声経路と設定](https://github.com/sayaka-aiart/standrig-connect/blob/main/docs/LIPSYNC.md)。推定・録音・同期調整はConnectの機能で、本体には含みません。StandRig本体のブラウザ再生・外部数値入力も引き続き使用でき、Connectの導入は任意です。

### Cubism API Bridgeと接続する

別リポジトリの[Cubism API Bridge](https://github.com/sayaka-aiart/cubism-api-bridge)を使うと、StandRigのMCPからCubism Editorの情報取得と一時的な姿勢・表情の操作ができます。Bridgeは別プロセスで起動し、StandRig本体にCubism SDKは追加しません。

1. BridgeのREADMEに従ってビルドし、Cubismで接続を許可します。
2. BridgeのフォルダでHTTPサーバーを起動します。

```powershell
npm run http -- --port 22035 --session-file "$env:LOCALAPPDATA\StandRigCubismBridge\http-session.json"
```

3. 別のターミナルで、ビルド済みStandRigのフォルダから起動します。

```powershell
npm start -- --bridge-session-file "$env:LOCALAPPDATA\StandRigCubismBridge\http-session.json"
```

UIの「Cubism Bridge」で接続状態を確認できます。MCPには `standrig_bridge_status`、`standrig_bridge_read`、`standrig_bridge_pose` を追加しています。認証情報はサーバー内で扱い、セッションファイルは共有・コミットしないでください。Bridge再起動後はStandRigサービスも再起動してください。

この接続はAPI 1.1.0のBridgeが待機中の場合に利用できます。[対応範囲とAPI例](docs/CUBISM-BRIDGE.md)を参照してください。

## 困ったとき

| 症状 | 確認すること |
| --- | --- |
| `node` / `npm` が見つからない | 対応Node.jsをインストールし、ターミナルやAIクライアントを開き直す |
| PowerShellで `npm.ps1` が拒否される | `npm.cmd ci` など `.cmd` を指定するか、Windowsの起動ファイルを使う |
| 画面が開かない / `fetch failed` | サービスが起動中か、URL・ポートが一致しているか確認する |
| `EADDRINUSE` | 起動済みでないか確認。別ポートなら `npm start -- --port 5182` とし、ブラウザとMCPの接続先も5182にする |
| MCPで `node` が見つからない | `command` にNode実行ファイルの絶対パスを指定する |
| MCP接続直後にプロトコルエラー | `npm run mcp` ではなく、上記の `node` と `cli.mjs` を使う |
| PSDは表示されるが動かない | 対象パラメータの設定を確認する。PSD読込だけでは完成しない |
| `empty-image` | PSDまたはサンプルを読み込む。空モデルのQAは失敗する |
| `revision mismatch` | 最新contextを取得し、変更内容を再確認して試行し直す |

## 開発者向け

```text
packages/core/       モデル形式・モデリング・評価・QA
packages/runtime/    ブラウザ再生と外部入力の契約
packages/mcp/        AI操作用stdio MCPサーバー
apps/service/        ローカルAPI・保存・復元・再生状態
apps/preview/        PSD読込・姿勢確認・透過再生画面
examples/            合成サンプルモデルと接続例
```

`core` / `runtime` はMCPなしでも利用できます。npmへは未公開なので、このソースのnpm workspacesで開発します。[構成](docs/ARCHITECTURE.md)、[外部接続・組み込み](docs/ADAPTERS.md)、[API](docs/API.md)、[操作一覧](docs/OPERATIONS.md)、[描画順・色・クリップ・振り子の物理演算](docs/RIG-FEATURES.md)を参照してください。

```sh
npm run build
npm test
```

UI開発はサービスを5180番で起動したまま、別ターミナルで `npm run dev` を実行し、http://127.0.0.1:5181/ を開きます。通常起動はViteから独立したNode.jsサービスです。

配布物のハッシュ確認は `npm run verify`。ソース変更後は不一致になるため、通常の開発テストとは区別してください。配布時の生成・検証は[RELEASING.md](docs/RELEASING.md)、検証範囲は[VALIDATION.md](docs/VALIDATION.md)に記載しています。

旧write APIは既定で無効です。読み込み・編集・復元はtransactionへ集約し、revisionはSHA-256、操作schemaはHTTP/MCP共通の厳密な定義を使います。移行方法は [APIリファレンス](docs/API.md) を参照してください。

## License

独自コード・ドキュメント本文・合成サンプルは [Apache-2.0](LICENSE)。[NOTICE](NOTICE)、[第三者ライブラリの表記](THIRD_PARTY_NOTICES.md)も参照してください。持ち込むPSD・キャラクター画像、およびスクリーンショット内のキャラクターには、このリポジトリのライセンスを適用しません。[掲載画像の扱い](docs/images/NOTICE.md)を参照してください。

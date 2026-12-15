# 立体変形の候補生成と数値検査

パーツ分け済みの立ち絵に対して、既存の画像と ArtMesh から変形候補を作る。VRM、Blender、外部エンジン、専用 GPU は不要。候補を作る段階ではモデルを保存しない。現在の入口はローカル HTTP API と MCP。

## 使い始める

```powershell
npm run build
npm run build:geometry
```

2行目は任意。Rust とプラットフォームのビルドツールが用意できた環境で実行する。Windows では Rust 1.95.0 の MSVC 版でテストした。外部の Geometry Lab も同時に使う場合は、2行目に `-- --lab <Geometry Lab のルート>` を付ける。Lab では別途 `npm run build` を実行する。StandRig の配布物に Lab は含まれない。

起動前の環境変数 `STANDRIG_GEOMETRY` は `auto`（既定）、`typescript`、`rust` のいずれか。auto は利用できる場合に Rust を使う。rust 指定時も読み込めない環境では TypeScript に戻る。サービスは候補の応答に `backend` を返す。Lab は `pcgBackendStatus()` で有効な実装と呼び出し数を確認できる。起動済みのプロセスは再起動時に新しいビルドを使う。

- Lab では ARAP とラプラシアン変形が共用する前処理付き共役勾配法の反復処理に Rust を使う。反復回数、残差、失敗の理由は呼び出し側で確認する。
- StandRig では Node 上の三角形検査で、通常のメッシュを32三角形以上から一括計算する。段階的な表面合成や小規模なメッシュは TypeScript で評価する。投影・候補作成は TypeScript で行う。
- 画像 QA と露出検査は RGBA を直接比較する。ブラウザーの WebGL は動く頂点を毎回転送し、接続が直前と同じ場合にインデックスの再転送を省く。

## 候補を比較してから適用する

1. MCP の `standrig_context` または `GET /api/context` で対象リビジョンと役割を確認する。必要なパーツだけを調べる。実際にモデリングする際には [ビジュアル参照と確認の手順](../AGENTS.md) に従う。
2. `standrig_geometry_candidates` または `POST /api/modeling/geometry-candidates` に次のような JSON を渡す。ID はモデルに合わせる。候補一覧は操作数と評価だけを返す。
3. `pass`、`failedPoses`、`inverted`、`degenerate`、`worst`、`targetError` やモードごとの数値を確認する。合格した候補についても実際の画像と接続を確認する。局所的な歪みの少なさだけでは描き足し不足を検出できない。
4. MCP では下の2つ目の例のように、同一の `proposal` と選んだ ID、リビジョン、QA 条件を `standrig_geometry_transaction` に渡す。サーバーから候補を再取得し、通常のトランザクションを通す。頂点配列を会話に貼り直す必要はない。保存は既定で無効。
5. HTTP では最初のリクエストに `candidateId` と `expectedRevision` を加えて再送すると、合格した候補の `operations` を取得できる。これを [通常のトランザクション](API.md) に渡す。更新の競合は 409 で返る。確認済みの変更だけを保存し、保存後は QA とゴールデン画像を再確認する。

### 顔の奥行きを提案する例

```json
{
  "proposal": {
    "mode": "head",
    "partIds": ["head", "left-eye", "right-eye", "mouth"],
    "combinedPartIds": ["head", "left-eye", "right-eye", "mouth"],
    "referencePartId": "head"
  }
}
```

### 選んだ候補を MCP で試す例

```json
{
  "expectedRevision": "<context.revision>",
  "candidateId": "depth-1",
  "proposal": {
    "mode": "head",
    "partIds": ["head", "left-eye", "right-eye", "mouth"],
    "combinedPartIds": ["head", "left-eye", "right-eye", "mouth"],
    "referencePartId": "head"
  },
  "commit": false,
  "qa": {
    "poses": ["neutral", "face-left", "face-right", "face-up", "face-down"],
    "regions": ["full"], "width": 240, "height": 240, "physics": false
  }
}
```

## モードと入力

| mode | 主な入力 | 作るもの |
|---|---|---|
| `handles` | `partId`, `parameter`, `input`, `handles: [{vertexId,x,y}]`, 任意の `maxOffset` | 指定点のローカル移動量を固定して隣接頂点への広がりを3通り比較する。ピン、ロック、有効な接着ペアは動かさない |
| `head` | `partIds`, 任意の `referencePartId`, `combinedPartIds` | 顔の XY 投影。目、口、耳、前髪も同じ中心を使う。標準の回転幅は左右24度、上下18度 |
| `body` | 顔と同じ。標準の基準パーツは torso | 胴体、腕、衣装等の XY 投影。標準の回転幅は左右16度、上下10度 |
| `join` | `region`, `partId`, `referencePartId`, `parameter`, 任意の `additionalParameters`, `edge`, `center`, `span` | 接続部の重なりを測り、隙間を局所的に閉じる加算キーを比較する |
| `occlusion` | `partId`, `referencePartId`, `parameter`, `frontAt` に `min` か `max`、任意の `switchAt`, `maskPartId` | 同一描画順グループ内で手前に来る方向と切り替え位置を指定する。必要なら既存画像のアルファマスクを追加する |
| `sway` | `partId`, `chainId`, `tipOffset: {x,y}`, 任意の `rootEdge`, `anchorFraction` | 既存の物理出力を使い、根元を固定したまま領域内の揺れの分布を3通り比較する |

### 投影と揺れの調整

- 投影は横・縦の中間を含む25姿勢で候補を比較する。`axes` で軸、`bounds` でステージ上の基準矩形（left、top、width、height）、`yawDegrees` と `pitchDegrees` で角度を指定できる。`depth` と `depthOffsets` は基準幅に対する比率。既定は平行投影で、`cameraDistance` を設定すると遠近を加える。
- 既存の単軸キーを保持する。指定された `combinedPartIds` だけに3×3の斜め補正を作る。既存の同じ XY 補正や表面合成がある場合は個別に確認する。1回の投影は16パーツ、合計12,000頂点、100操作まで。超える場合は同じ基準矩形を使って部位ごとに分ける。
- 描画順の切り替えは画像全体に作用する。中立時の前後を変える指定、別グループ、既存の描画順キー、マスクの循環は拒否する。`part-draw-order` の `binding` は省略で既存キーを保持、null で解除する。複数の境界を同時にまたぐ形にはパーツ分割や隠れ面の作画も必要になる。自動分割と画像の生成は行わない。
- 揺れは静止形の検査後、確認済みの髪、衣装、アクセサリーから先端側のメッシュを選ぶ。専用パラメーターに出力する有効な単一のスプリングを使う。既存の物理設定は保持する。既定では上端から20%を固定する。根元は `top`、`bottom`、`left`、`right` から指定できる。物理の応答がない場合や停止後に収束しない場合は候補を不合格にする。

## 合成モデルによる検証

投影結果は通常の単軸キーと複合キーで保持する。形状と描画順は端点と中間姿勢で確認する。物理を有効にした場合は、動き出し、切り返し、停止後の収束も再生して確認する。

```powershell
npm test
node scripts/verify-projection.mjs
node scripts/verify-joins.mjs
node scripts/benchmark-geometry.mjs
node scripts/benchmark-exposure.mjs reports/geometry/projected.standrig.json
node scripts/benchmark-webgl.mjs "<Chrome または Edge の実行ファイル>"
```

検証スクリプトは合成モデルのみを使用する。既定の出力先は `reports/geometry`。`joins.png` は左から顎・首、首・襟、左右の袖、顔と体の2軸、顔の3軸を想定した接続部。上段が補正前、下段が補正後。投影の画像は上から元の横向き、補正後の横向き、斜め向き、体と揺れの順。実際のキャラクターでの採用判定には各モデルの比較画像が必要。

## 依存関係と配布

Rust のソースと Cargo.lock を同梱する。ビルド時に対象プラットフォームの依存パッケージ、許諾表記、選択したライセンス、バイナリの SHA-256 を `native/geometry/notices/dependencies.json` に記録する。ソース配布にはローカルで作ったネイティブバイナリを含めない。バイナリを別途配布する場合は対応する表記を添付し、依存変更時に再確認する。このモジュールの幾何計算と画像比較は独自実装で、外部の3Dエンジンには依存しない。

## 接続部の補正

`standrig_geometry_candidates` に次のような proposal を渡す。例の ID は合成モデル用。対象モデルで数値とパーツの役割を確認し、動かす側を partId、つなぎ先を referencePartId にする。

```json
{"mode":"join","region":"jaw-neck","partId":"neck","referencePartId":"head","parameter":"ParamAngleY","edge":"top","center":0.5,"span":0.6}
```

- region は `jaw-neck`、`neck-collar`、`hair-root`、`back-hair`、`shoulder`、`arm`、`sleeve`、`wrist`、`garment`、`waist`、`thigh`、`knee`。edge はステージ上の接続方向で top / bottom / left / right。既定は首から襟が bottom、それ以外が top。左右の肩・袖などは接続方向を指定する。
- center と span は可動側の幅に対する接続帯の中心と幅。横に接続するときは高さに対する割合。既定では中央を基準に顎・首と首・襟は60%、その他は32%を検査する。minOverlap と maxCorrection はステージ単位。過伸展防止のため移動上限は正面の可動側の長さの35%以内。
- 正面・両端・各中間で2枚のアルファを個別に描画し、帯の各断面で最長の連続した不透明部分を測る。before / after の overlap が負のときは隙間、null は測定不能。`contactPixels` は256×256の検査領域で両方のアルファが128以上の画素数。斜め向きでは一部が重なっていても接続帯の端が不足することがあるため、帯の合否と分けて記録する。首と肩が一枚の画像なら、正面での実際の首幅から center と span を決め、全姿勢で固定する。covered は修正不要。review-coverage は元絵、表示、位置や接続帯の要確認。review-constraints は固定点や変形量も確認する。必要な描き足しを済ませてから再実行する。
- `additionalParameters` に主軸と異なる軸を1〜2個渡すと、全軸の組み合わせを最大25 / 125姿勢で検査する。例えば顔の縦振りと体の横向きなら `"parameter":"ParamAngleY","additionalParameters":["ParamBodyAngleX"]` を指定する。顔XYと傾き、腕と袖の補助軸、髪と揺れ出力の組み合わせでも使える。物理出力は固定値での検査なので、採用前に時系列での揺れも確認する。
- correctable の候補は単軸なら局所的な加算ブレンドシェイプ、複数軸なら専用の `layerId` を持つ加算グリッド。端と正面に最大9 / 27個のキーを作り、補正が不要な点は移動量をゼロにする。既存の同軸グリッドとは独立して保存し、同じ接続の補正を再適用するときは保護する。固定点、既存キー、正面を保持する。合格後も他軸と組み合わせた最大姿勢の見た目を確認する。複数の離れた接触点はそれぞれ別に診断する。

## 投影時の陰影と開閉範囲

head / body の proposal に任意の appearance を付ける。対象は partIds に含めた画像のみ。既存の Contour Shade や Alpha Reveal は保護する。

```json
{"mode":"head","partIds":["head","left-eye"],"appearance":{"shadePartIds":["head"],"reveals":[{"partId":"left-eye","parameter":"ParamEyeLOpen","closed":0,"open":1,"exponent":1.3,"anchor":0.65}]}}
```

陰影は奥行きと投影角度に応じて候補ごとに計算する。正面がゼロの水平・垂直軸を使う。開閉は指定したパラメーターの closed から open までを使い、anchor は上端0から下端1。既にまぶたを変形で閉じている場合は二重に閉じないよう、目の中身やマスクなどに限定する。投影後は正面・斜め・瞬きの組み合わせを確認する。

## 物理出力の検査

有効なばね、振り子、後段の振り子へ渡るパラメーターを実行順に追跡する。輪郭の陰影・開閉範囲、描画順、変形、メッシュ、子デフォーマーを通じて顔・首・胴体へ出力が届く場合は rootLock の違反になる。役割が未確認の出力先、未接続の出力、非有限値も確認する。無効な設定と重み0の出力は動作対象から外れる。

収束テストは選んだ設定を個別に駆動し、入力を正面に戻した後の応答を測る。振り子は初期姿勢の静止値との差を使う。連動する複数の設定の実際の動きは、モデル全体での再生も確認する。

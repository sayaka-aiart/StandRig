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
| `spatial` | `region`, `partIds`、任意の `bones`, `skins`, `goals`, `occlusion`, `drapes`, `light` | 3D骨格に沿って画像を動かし、25姿勢を検査する |
| `reference` | `axes`, `partIds`, `stageRect`, `samples` | 参照画像に合わせて2軸の補正キーを提案する |
| `dynamics` | `strands` | 物理チェーンの距離・形状制約と接触範囲に合わせて揺れのキーを作る |
| `handles` | `partId`, `parameter`, `input`, `handles: [{vertexId,x,y}]`, 任意の `maxOffset` | 指定点のローカル移動量を固定して隣接頂点への広がりを3通り比較する。ピン、ロック、有効な接着ペアは動かさない |
| `head` | `partIds`, 任意の `referencePartId`, `combinedPartIds` | 顔の XY 投影。目、口、耳、前髪も同じ中心を使う。標準の回転幅は左右24度、上下18度 |
| `body` | 顔と同じ。標準の基準パーツは torso | 胴体、腕、衣装等の XY 投影。標準の回転幅は左右16度、上下10度 |
| `extension` | `join` と同じ測定条件に任意の `maxPixels`, `preview` | 隙間を元画像に投影し、描き足しの範囲と再検査済みの候補を返す |
| `join` | `region`, `partId`, `referencePartId`, `parameter`, 任意の `additionalParameters`, `edge`, `center`, `span` | 接続部の重なりを測り、隙間を局所的に閉じる加算キーを比較する |
| `occlusion` | `partId`, `referencePartId`, `parameter`, `frontAt` に `min` か `max`、任意の `switchAt`, `maskPartId` | 同一描画順グループ内で手前に来る方向と切り替え位置を指定する。必要なら既存画像のアルファマスクを追加する |
| `sway` | `partId`, `chainId`, `tipOffset: {x,y}`, 任意の `rootEdge`, `anchorFraction` | 既存の物理出力を使い、根元を固定したまま領域内の揺れの分布を3通り比較する |

### 輪郭から立体形状と遮蔽を推定する

`head` と `body` で `surface` を指定すると、正面で表示される画像のアルファから中心、主軸、最大9断面の幅を測る。役割と名前から形状を選び、すべての対象に同じ回転中心で3×3の加算キーを作る。指定を省くと従来の投影を使う。

```json
{
  "proposal": {
    "mode": "head",
    "partIds": ["head", "left-eye", "right-eye", "nose", "fringe", "neck"],
    "referencePartId": "head",
    "surface": { "occlusion": true, "shapes": { "fringe": "fringe" } }
  }
}
```

- `referencePartId` は顔の肌または胴体。基準パーツは処理対象の外に置ける。返却値の `surfaces` にある `shape`、`sections`、`joint`、`authoredAxes` を確認する。断面と関節の座標は重心を原点にした主軸座標で、`y` が長手方向。形の推定には正面の情報だけを使うため、奥行きや関節位置は仮説として扱う。
- `surface.shapes` はパーツIDごとに形を指定する。顔は `face`（額、頬、顎）、`eye`、`lid`、`nose`、`mouth`、`ear`。身体は `neck`（傾斜した円柱）、`torso`、`chest`、`limb`（関節を含む腕や脚）、`skirt`（円錐台）、`garment`。髪は `fringe`、`hair`、`back-hair`。基準面に沿う小物は `detail`。
- カメラ距離の既定値は顔幅の4.5倍、胴幅の6倍。標準、奥行き85%、115%の各候補を中間角を含む25姿勢で検査する。投影は全対象に複合キーを使うため `combinedPartIds` は不要。メッシュのない対象には候補内で格子を作り、`newMeshes` に列挙する。無効化済みのメッシュは保持する。
- 親の変形や既存キーで動くパーツは、確認後に `surface.compose: true` を指定する。既存軸には基準投影との差だけを別レイヤーで加える。通常の候補がすべて不合格の場合は、隣接する三角形の補正量を滑らかにした `surface-relaxed` も同じ角度と基準で検査する。ピン、ロック、接着点は固定する。同じ補正の二重適用や置換キーへの重ね掛けは受け付けない。
- `surface.occlusion: true` で奥側の目と耳の不透明度、目や眉の前にある鼻と前髪の反転マスク、顔に隠れる耳の反転マスク、首上部の陰影、胴体と交差する腕や衣装の描画順を提案する。遮る鼻や前髪は同じ選択に含める。既存のマスクや同軸の不透明度、描画順を優先する。横を向いたときにすでに目の幅が縮む場合は、その分だけ追加の縮小と減光を抑える。省略された項目は `notes` も確認する。
- 1回100操作まで。部位を分ける場合は同じ基準と軸を用い、各リビジョンで再評価する。採用前に目の開閉、髪との境界、斜め向き、身体と顔を同時に動かした状態もレンダーで確認する。

### 隠れた部分の描き足し量を見積もる

```json
{
  "proposal": {
    "mode": "extension",
    "region": "jaw-neck",
    "partId": "neck",
    "referencePartId": "head",
    "parameter": "ParamAngleY",
    "additionalParameters": ["ParamAngleX", "ParamAngleZ"],
    "edge": "top",
    "maxPixels": 256,
    "preview": true
  }
}
```

`join` と同じ接続帯を、各軸の中立、中間、端の組合せで最大125姿勢測る。変形した三角形から露出位置を元画像の座標へ戻し、列ごとに必要量の最大値を集計する。`requiredPixels` は描き足す長さの最大値、`padding` は元画像の余白を使い切った後に増やす幅、`addedPixels` は追加画素数。結果は次の3種類。

- `covered` は指定した帯と全検査姿勢で必要な重なりがある。
- `extendable` は画像の端の色を延ばした候補が同じ姿勢、同じ重なり条件とメッシュ検査に合格した。候補IDは `extend`。元画像の不透明・半透明画素と共有元を残す。保存時には画素ハッシュを再確認し、新規PNGを対象パーツにだけ割り当てる。余白を増やす場合はUVと支点を補正し、既存メッシュの外側に三角形を追加する。
- `review-artwork` は境界を特定できない、指定上限（既定256、最大2048px）を超えた、余白を安全に増やせない、または再検査に失敗した。`missingPoses` や `unmapped` がある場合の長さは測れた部分だけを表す。未計測箇所や模様・線画は原画で確認する。

画像は `preview: true` のときだけ返す。`previewDataUrl` は元画像、追加範囲（赤）、候補の比較。候補を作れない場合も測れた位置があれば `exposureDataUrl` に赤で表示する。後者の余白表示は元画像の長さまで。拡張でUV依存のワープやソフト接着が変わる場合、スキニングの原点が移る場合は候補を保留する。測定は指定した帯と軸に限られる。目視確認前の自動採用は避ける。

### 従来の投影と揺れの調整

- 投影は横・縦の中間を含む25姿勢で候補を比較する。`axes` で軸、`bounds` でステージ上の基準矩形（left、top、width、height）、`yawDegrees` と `pitchDegrees` で角度を指定できる。`depth` と `depthOffsets` は基準幅に対する比率。既定は平行投影で、`cameraDistance` を設定すると遠近を加える。
- 既存の単軸キーを保持する。指定された `combinedPartIds` だけに3×3の斜め補正を作る。既存の同じ XY 補正や表面合成がある場合は個別に確認する。1回の投影は16パーツ、合計12,000頂点、100操作まで。超える場合は同じ基準矩形を使って部位ごとに分ける。
- 描画順の切り替えは画像全体に作用する。中立時の前後を変える指定、別グループ、既存の描画順キー、マスクの循環は拒否する。`part-draw-order` の `binding` は省略で既存キーを保持、null で解除する。複数の境界を同時にまたぐ形にはパーツ分割や隠れ面の作画も必要になる。自動分割と画像の生成は行わない。
- 揺れは静止形の検査後、確認済みの髪、衣装、アクセサリーから先端側のメッシュを選ぶ。専用パラメーターに出力する有効な単一のスプリングを使う。既存の物理設定は保持する。既定では上端から20%を固定する。根元は `top`、`bottom`、`left`、`right` から指定できる。物理の応答がない場合や停止後に収束しない場合は候補を不合格にする。

## 参照画像から変形を調整する

`reference` は既存の2軸のキーに加算する補正を提案する。参照は同じキャラクター、画角、縮尺の透過 PNG を用意する。モデルの `public` と同じ階層に `references` フォルダーを作り、ファイル名と SHA-256 の小文字64桁を指定する。下のハッシュは例なので実際の値に差し替える。小さな画像は `{"png":"data:image/png;base64,…"}` でも指定できる。

```json
{
  "proposal": {
    "mode": "reference",
    "axes": ["ParamAngleX", "ParamAngleY"],
    "partIds": ["left-eye", "right-eye", "mouth"],
    "stageRect": {"x": 64, "y": 0, "width": 192, "height": 192},
    "samples": [{
      "inputs": [30, 30],
      "image": {"file": "right-up.png", "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}
    }],
    "maxShift": 16,
    "preview": true
  }
}
```

- `stageRect` はステージ座標の切り抜き範囲。全 PNG を同じサイズ、同じ縦横比でそろえる。各辺16〜1024 px、1枚4 MiBまで。1〜8パーツ、1〜8姿勢で積は24以内。計算量は幅×高さ×姿勢数×（パーツ数+1）で1200万以下にする。各軸の最小・既定・最大から正面を除いた異なる組み合わせを指定する。
- `image` は合成した目標画像。`renderPartIds` で比較範囲をパーツ単位に絞れる。重なった目・口のように対応が難しい場合、各サンプルの `layers` にパーツ ID と同じ画角の単体透過画像の組を渡す。輪郭の重心、面積、幅の比を直接測定できる。`maxShift` は参照画像上の探索半径で1〜48 px。素材の違い、大きな形状変化、遮蔽で対応が不確かな場合は `review-reference` で保留する。見た目の同一性は人も確認する。
- 局所的な画像の一致から移動量を求め、投影の逆変換と隣接頂点を考慮した最小二乗法でメッシュを調整する。前後の合成画像の色・輪郭・特徴点を比較し、補正量100%、75%、50%から選ぶ。`objective` と `targetError` は小さいほどよい複合スコア。遠近感は見かけの幅と面積で評価する。既存の加算キーと固定点を保持し、正面と未指定の格子点は補正ゼロにする。同じ参照補正がある場合は重ねない。
- 検査対象の接続を `"contacts":[{"a":"head","b":"neck","minPixels":16}]` のように任意で指定する。少なくとも片方を補正対象に含める。指定範囲内で双方のアルファが128以上の重なりを5×5姿勢で検査する。狭い箇所の隙間は別途 `join` で調べる。`preview` を有効にした場合、合格候補があれば左から参照・現在・補正案の比較画像を返す。
- HTTP の `referenceBackend` は探索、画像比較、メッシュの反復計算で使った実装を示す。Rust 拡張を使えないときは TypeScript で動く。プレビュー画面の「参照画像と比較」では、同じピクセル寸法の PNG または現在の表示を基準にできる。WebGL 2 が使えない場合は CPU に切り替わる。ここで選んだ画像はブラウザー内で比較し、モデルには保存しない。

## 髪・衣服・アクセサリーの物理

`dynamics` は役割を確認したパーツと有効な単段の物理チェーンを1対1で選ぶ。1回に最大8組。出力には両方向に動ける既定値0の独立したパラメーターを使う。既存の変形先を持つチェーンと設定済みの XPBD は保護する。

```json
{"proposal":{"mode":"dynamics","strands":[{"partId":"ribbon","chainId":"sway","rootEdge":"top","anchorFraction":0.2,"constraints":{"travel":0.4,"obstacles":[{"a":{"x":0.21,"y":0.72},"b":{"x":0.22,"y":1.2},"radius":0.07}]}}]}}
```

- 固定する端 `rootEdge` と根元の固定率 `anchorFraction`（既定は上端から20%）を決める。可動長を1として、根元を原点、毛先方向を y、横揺れ方向を x とする。上端固定なら x は右向き、y は下向き。`travel` は最大横移動量。`segments` は2〜16で、距離と形状の柔らかさを `compliance` と `shapeCompliance` で設定する。衣服は振幅を小さく、アクセサリーは `tipMass` を重くする初期値を持つ。
- 肩などは線分 a〜b と半径で表す。障害物は手動で配置する。`motion` を付けると `parameter` 値に `dx`, `dy` を掛けて移動する。複数の毛束に `"coupling":{"group":"hair","strength":0.25}` を指定すると、同じグループのほかの毛束の前ステップの動きを取り込む。
- 両方向に1秒駆動した後、風・重力を切って4秒の収束を検査する。残留振幅、伸び、接触、物理出力先と形状を確認する。標準の候補検査は60 fps。設定は `strand-constraints`、変形は通常の単軸キーとして記録する。設定単体を解除する操作は `constraints: null`。変形キーも戻す場合はトランザクションの復元を使う。
- 固定した障害物に接触する位置を単軸キーにも反映する。動く障害物や毛束の連動は、対象のチェーンを同時に有効にして再生中の動きを確認する。

## 3D骨格を使った変形

プレビュー画面で「3D投影を確認」を開き、輪郭が分かる顔や胴体を選んで「25方向を計算」を押す。回転幅をスライダーで変えながら、中心の正面と周囲のメッシュを比較できる。この表示は選んだ1枚を基準にした投影で、既存の動きは含まない。検査結果は回転幅100%の補正候補に対するもの。ここでの操作でモデルは変更されない。

複数の画像に共通の骨格を使う場合は `POST /api/modeling/geometry-candidates` または `standrig_geometry_candidates` に次のように指定する。例の ID は合成モデルのもの。

```json
{
  "proposal": {
    "mode": "spatial",
    "region": "head",
    "partIds": ["head", "left-eye", "right-eye", "mouth"],
    "referencePartId": "head",
    "light": {
      "partIds": ["head"],
      "direction": {"x": -1, "y": -0.5, "z": 1}
    }
  }
}
```

- `region` は `head` または `body`。顔または胴体の輪郭から断面を推定し、基準と回転用のボーンを作る。既定の回転幅は顔が左右24度・上下18度、胴体が左右16度・上下10度。立体データは不要。奥行きは推定値なので、必要なら `shapes` や基準幅に対する `depthOffsets` で調整する。
- `axes` は既定値を挟む2軸。既定は顔が `ParamAngleX` と `ParamAngleY`、胴体が `ParamBodyAngleX` と `ParamBodyAngleY`。各軸の最小・既定・最大で3×3の加算キーを作り、中間も含む25姿勢で検査する。`samples: 5` は25姿勢すべてをキーにする。画像10枚、合計12,000頂点、100操作まで。メッシュ生成、色、描画順も操作に数える。
- 既存の動きを検出したら、先に表示を確認する。`compose: true` で加算を許可したとき、自動骨格では動きがある軸の標準回転分を差し引き、目・まぶた・鼻・口の中心がずれにくいように補正する。手動骨格では指定した動きをそのまま加算する。同じ組み合わせで作った補正キーは上書きしない。
- 保存するのは通常の2軸メッシュキーと、指定に応じて描画順・色のキー。骨格やIKの設定は候補生成時だけ使う。再調整に備えてリクエストも手元に残す。`targetError` は25姿勢で投影目標とキー適用後の頂点を比較した平均距離。合格後も正面・斜め・最大角度でパーツの位置と重なりを確認する。

### 顔の曲面に合わせる

次の例は合成モデルで、顔の向き、視線、瞬き、口形を組み合わせる。全機能は任意。通常の `spatial` のヘッド用自動骨格に追加する。既存のポーズを調べ、加算が必要なときだけ `compose` を有効にする。

```json
{
  "proposal": {
    "mode": "spatial", "region": "head", "partIds": ["head","left-eye","right-eye","mouth"],
    "face": {"bind":["left-eye","right-eye","mouth"], "follow":1, "contour":0.65, "depthFit":0.6},
    "eyes": [
      {"iris":"left-eye","blink":"ParamEyeLOpen","aperture":true},
      {"iris":"right-eye","blink":"ParamEyeROpen","aperture":true}
    ],
    "correctives": [{
      "partId":"mouth", "axes":["ParamAngleX","ParamMouthForm"],
      "samples":[{"inputs":[30,1],"x":1,"y":-1},{"inputs":[30,0],"x":0,"y":0},{"inputs":[0,1],"x":0,"y":0}]
    }]
  }
}
```

- `face.bind` は基準の顔も選択し、その三角形に追従させるパーツを列挙する。中にある各点の位置と面からの高さを保持し、`follow`（0〜1）で元の動きと混ぜる。固定点と面の外は追従させない。`attachments` に結び付いた頂点数を返す。既存の動きがあるパーツでは中心を保持する。
- `contour` は頬と顎の断面から投影幅を補う強さ。`depthFit` は既存の左右・上下の変形差から推定した奥行きを混ぜる強さ。どちらも0〜1。平行移動だけの軸や形状と相関しない軸は使わない。`relief.confidence` は軸ごとの採用度で、実際の奥行きを保証する値ではない。
- `correctives` は2〜3個の入力値と、その姿勢でのステージ座標の補正量を指定する。正面の補正量は自動で0にする。ガウス型の放射基底関数（RBF）で中間値を求め、通常の加算キーに記録する。`spread` は正規化された姿勢間の広がり。`centre` と `radius` を両方指定すると画像の一部に限定できる。2軸では中間点も記録するため操作数に注意する。
- `eyes` は片目ごとに虹彩 `iris`、任意の上まぶた `upper`、下まぶた `lower`、ハイライト `shine` を指定する。全て選択に含める。楕円体を仮定して `gaze` の2軸（既定は左右・上下の視線）で動かす。開閉の既定値が最大なら `blink` と連動できる。`aperture` は閉じたときに虹彩とハイライトの表示範囲を狭める。既存の開閉キーに追加する場合は二重に閉じていないか確認する。
- `previewBatch` は単一の初期メッシュ専用。これらの補正は候補の操作を取り出し、通常のトランザクションで検査する。

### ボーン・重み・IKを指定する

次の例では2本のボーンの先にリボンを付ける。手足では各関節を画像に合わせ、上腕と前腕、または太ももとすねを1組にする。

```json
{
  "proposal": {
    "mode": "spatial", "region": "body", "partIds": ["ribbon"],
    "bones": [
      {"id": "arm", "from": {"x": 120, "y": 170, "z": 0}, "to": {"x": 120, "y": 200, "z": 0}},
      {"id": "forearm", "parent": "arm", "from": {"x": 120, "y": 200, "z": 0}, "to": {"x": 120, "y": 230, "z": 0}}
    ],
    "skins": [{"partId": "ribbon", "bones": ["forearm"]}],
    "goals": [{
      "upper": "arm", "lower": "forearm", "pole": {"x": 0, "y": 0, "z": 1},
      "horizontal": {"x": 6, "y": -1, "z": 0}
    }]
  }
}
```

- `bones` は最大64本。始点と終点は正面でのステージ座標。右が +X、下が +Y、手前が +Z。ボーンの `horizontal` と `vertical` には各軸の正側の端での回転角を XYZ の度数で渡す。クォータニオンの球面補間で親から順に回転する。
- `skins` はパーツごとのボーン候補。距離と `radius` から重みを求める。個別指定は `"weights":{"頂点ID":[{"bone":"forearm","weight":1}]}`。固定点は保持し、他の頂点には最大4本のデュアルクォータニオンによるスキニングを使う。
- `goals` では FK 後の先端からの移動量を `horizontal` と `vertical` にステージ座標の単位で指定する。`pole` は肘や膝の曲がる方向。つながった2本の長さを保ち、届かない場合は `goals[].miss` に最大の残り距離を返す。子孫が重なる組は同時に指定できない。

### 遮蔽と陰影

- `"occlusion":[{"partId":"ribbon","referencePartId":"body","axis":"horizontal"}]` のように、選択した画像同士で最大4組を指定する。軸は横または `vertical`。96×96の深度バッファで透明部分を除き、重なる画素が8以上、前後の一致率が95%以上で、もう一方の軸を動かしても同じ向きに1回だけ切り替わるときに描画順を提案する。マスク・既存の描画順キー・半透明のパーツは保持する。`visibility` で保留理由を確認する。
- `light` は三角形の法線と光の方向から明るさを求め、128×128の深度画像を8方向に調べて周囲からの遮蔽を近似する。対象は選択した画像だけ。`strength` と `ambientOcclusion` は0〜1。正面との差をパーツごとに平均し、乗算色とスクリーン色のキーにする。既存の色キーは保護する。既定では局所的な影の形状は保存されない。

#### パーツ内の明暗を変える

`light` に `local` を指定すると、各姿勢で面の向きと縦方向の接線をテクスチャ座標に写し、拡散光・環境遮蔽・投影影を32×32の明暗マップに記録する。下の例では顔に影を落とすパーツを前髪に限定する。対象と遮蔽物の両方を選択する。

```json
{"proposal":{"mode":"spatial","region":"head","partIds":["head","fringe"],"light":{
  "partIds":["head"],"direction":{"x":-1,"y":-0.6,"z":1},"strength":0.25,"ambientOcclusion":0.25,
  "local":{"casters":["fringe"],"shadow":0.35,"rim":0.2,"anisotropy":0,"bands":5}
}}}
```

光源は手前側に置く。`shadow` は影の濃さ、`rim` は縁の光、`anisotropy` は毛流れの向きに依存した光沢。各0〜1。`bands` は拡散光を2〜12段階に丸める。省略時は連続。正面との差だけを保存し、中間の姿勢は補間する。影は選択した画像の奥行きを使う近似。別のパラメーターで動く前髪や照明の変化は自動で追跡しない。サーバーとブラウザーの描画に対応する。対応前のプレイヤーでは局所陰影が見えない場合がある。

### 髪と衣服の奥行き

揺れを再生する場合は `dynamics` の `constraints.spatial` を指定する。肩などのカプセルは毛束の可動長を1として配置する。下の例は同じ入力から左右と前後の動きを計算する。

```json
{"proposal":{"mode":"dynamics","strands":[{"partId":"ribbon","chainId":"sway","constraints":{"travel":0.4,"spatial":{"depthTravel":0.22,"viewYaw":25,"colliders":[{"a":{"x":0.21,"y":0.72,"z":0.08},"b":{"x":0.22,"y":1.2,"z":0.08},"radius":0.07}]}}}]}}
```

- XYZ の距離・形状制約とカプセル接触を XPBD で解く。`travel` と `depthTravel` の合成振幅は0.6まで。独立した前後入力には `"depthInput":{"parameter":"ParamAngleY","scale":0.02}` を使う。カプセルの `attachment` に `parameter`、回転中心 `pivot`、入力1単位あたりの回転角 `degreesPerUnit` を指定できる。2Dの `obstacles` との併用はできない。
- 既定では再生時に先端を `viewYaw` と `cameraDistance` で投影して1つの揺れパラメーターに渡す。全粒子の3D位置がそのまま画面に出るわけではない。貫通の有無は再生画面でも確認する。
- 姿勢ごとに静止した形を作る場合は `spatial` の提案に `"drapes":[{"partId":"ribbon","travel":0.16,"depthTravel":0.12}]` を追加する。上端からの固定率とカプセルも指定できる。各姿勢で120ステップ計算し、収束した形をスキニング・深度判定に使う。時間変化を伴う揺れは追加されない。

### 中間点の揺れと布

`dynamics` の `constraints.spatial` に次の項目を指定できる。下は合成モデルのリボンを使った例。補助出力には既定値0、範囲 −1〜1 で他のパーツに使っていないパラメーターを用意する。

```json
{"proposal":{"mode":"dynamics","strands":[{"partId":"ribbon","chainId":"sway","constraints":{
  "travel":0.4,
  "spatial":{
    "depthTravel":0.21,"viewYaw":20,"bend":0.48,"twist":0.65,"inertia":0.4,"selfCollision":true,
    "boxes":[{"center":{"x":0.242,"y":0.91,"z":0.108},"half":{"x":0.04,"y":0.2,"z":0.044},"round":0.012}],
    "outputs":[{"parameter":"ParamHairSide","at":0.52,"component":"bend"},{"parameter":"ParamHairBack","at":0.64,"component":"depth"},{"parameter":"ParamHairFront","at":0.83,"component":"twist"}]
  }
}}]}}
```

- `bend` は折れ曲がりへの抵抗、`twist` は節ごとのねじれ、`inertia` は入力の加速度に対する遅れ。いずれも0〜1。`outputs` は最大4本。根元を0、先端を1とした `at`（0.15〜0.95）で、先端の動きからの曲がりの差、前後移動、ねじれのいずれかを取り出す。ねじれは1軸の回転ばねで近似する。候補では中間の曲がり、幅、傾きの加算キーも作る。
- `boxes` は角を丸めた箱の符号付き距離場。`half` は中心から各面までの距離、`round` は外側に加える丸み。同じ長さの単位と座標軸の毛束同士は `"contactGroup":{"id":"hair","origin":{"x":0.2,"y":0,"z":0}}` のように共通のグループと根元の位置を指定する。`selfCollision` は同じ毛束の隣接しない粒子間の接触判定。粒子より細い隙間や高速なすり抜けは再生で確認する。
- `spatial` の `drapes` では各要素に `"cloth":{"columns":4,"rows":6,"shear":0.76,"bend":0.28,"selfCollision":true}` を加えると、上端を固定した布で各姿勢の静止形状を求める。2〜9分割の格子に縦横・斜め・曲げ・ねじれの制約を加え、メッシュに補間する。カプセルは `drapes[].colliders`、箱は `cloth.boxes` に指定する。正面での食い込みや収束しない候補は採用しない。

### 投影の一括計算

`previewBatch: true` で返る `batch` を `@standrig/runtime` の `createSpatialProjector(batch)` に渡す。`project([[0,0],[1,-1]])` は各軸 −1〜1、最大128姿勢を受け取り、姿勢順に XYZ を並べた `Float32Array` と `backend` を返す。FK・IK後のスキニングと投影は WebGL 2 のトランスフォームフィードバックを使い、利用できなければ CPU で計算する。同じ初期形状の間は再利用し、終了時に `dispose()` を呼ぶ。姿勢ごとに初期形状が変わる `drapes` とは併用できない。保存するキーの計算と検査は CPU 側で行う。

### 複数の参考画像で奥行きを調整する

「3D投影を確認」から「左右の参考画像で奥行きを調整」を開く。対象はまだ顔や胴体の2軸に動きがない単体パーツ。Xの最小と最大で描いた同じパーツの透過PNGを用意し、ステージでの切り出し位置と幅・高さを指定する。画像と範囲の縦横比を合わせ、四辺に透明な余白を残す。1枚あたり各辺32〜1024画素、4 MBまで。計算は現在接続中のStandRigサービスに画像を送って行い、モデルへの書き込みは行わない。

比較画像の列は左から参考、初期値による投影、調整後の投影。輪郭の不一致率は各画素のアルファ値の差の絶対値の合計を、各画素の大きい方のアルファ値の合計で割った値。色や表情は採点していない。操作者が角度ごとに見た目を確認する。

HTTP / MCP では `spatial` の `calibrate` に2〜8枚を指定する。以下の画像名とハッシュは例。実際には `references` フォルダーにある画像とそのSHA-256を使う。

```json
{"proposal":{"mode":"spatial","region":"head","partIds":["head"],"samples":5,"calibrate":{
  "stageRect":{"x":66,"y":28,"width":188,"height":188},
  "views":[
    {"inputs":[-30,0],"image":{"file":"min.png","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}},
    {"inputs":[30,0],"image":{"file":"max.png","sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}
  ],
  "volume":0.18,"temporal":0.18,"preview":true
}}}
```

- 各軸の最小・既定・最大とその中間を組み合わせた25姿勢から、正面以外の異なる姿勢を選ぶ。基準画像は選択に含める。標準の自動骨格・5×5のキーを使う。既存の動きがある場合は `face.depthFit` や `reference` を利用する。
- 正面のシルエットを32×32の格子で標本化し、投影点から滑らかなアルファ画像を生成する。この近似描画を微分し、全体の奥行き、左右差、上下差、横と縦の膨らみの差を調整する。単一視点で見えない裏面の復元はしない。
- `volume` は正面の厚みの積分が元の値から大きく離れるのを抑える強さ。`temporal` は等間隔の姿勢での急な変形を中間キーで抑える強さ。いずれも0〜1。正面と3×3の基準姿勢は平滑化しない。任意の再生速度での滑らかさを保証する値ではない。
- `calibration.before` と `after` は近似画像の目的関数。`original.mean` と `baked.mean` は実際のメッシュで描き直したときの平均不一致率。平均が改善せず、またはいずれかの姿勢で2パーセントポイントを超えて悪化した候補は保留する。通常のメッシュ検査も適用する。`preview: true` で比較画像を返す。
- `searchOnly: true` は探索用データだけを返す。ブラウザーでは `searchDepthProfiles(search)` に渡し、11種類の奥行きを全視点でまとめて投影する。WebGL 2が使えない環境ではCPUで計算する。2回目のリクエストには `searchOnly` を外し、返された `seed` を `calibrate.seed`、最初のリビジョンを `expectedRevision` に指定する。初回から通常の処理を行う場合も `previewSearch: true` で探索データを取得できる。保存前にはCPUで最終調整と検査を行う。

## 合成モデルによる検証

`verify-quality.mjs` は曲面追従・表情・局所陰影の組み合わせ、多点の揺れ、布、4方向による推定と未使用の斜め3方向を検査する。`reports/quality/` に `quality.json`、顔と揺れを組み合わせた `face-and-motion.srig`、布の `cloth.srig`、`face.png` と `depth.png` を作る。

`verify-spatial.mjs` は `reports/spatial/` に画像 `poses.png`、検査結果 `checks.json`、再生用の `spatial.srig` を保存する。`benchmark-spatial.mjs` はブラウザーで CPU との誤差、WebGL 2 の初回処理時間、繰り返し時の中央値を出力する。最後の引数は胴体画像の枚数で1〜9を指定できる。

`verify-automation.mjs` は合成モデルで参照補正と30 / 60 / 120 fps の物理を検査し、`reports/automation/` に比較画像、数値と再生確認用の `automated.srig` を出力する。`benchmark-reference.mjs` は同じ画素の処理結果を照合し、初回の GPU 比較と繰り返し時の中央値を分けて表示する。ブラウザーの指定を省けば Node だけを計測する。

`verify-surfaces.mjs` は合成モデルを使い、`reports/geometry/` に投影・描き足し前後の `surfaces.png`、追加範囲の `added.png`、数値結果、再生確認用の `surfaces.srig`、`occlusion.srig`、`padded.srig` を出力する。遮蔽の確認では反転マスクと描画順、首の影では色と不透明度、描き足し後はUVと境界の位置を比較する。

投影結果は通常の単軸キーと複合キーで保持する。形状と描画順は端点と中間姿勢で確認する。物理を有効にした場合は、動き出し、切り返し、停止後の収束も再生して確認する。

```powershell
npm test
node scripts/verify-spatial.mjs
node scripts/verify-quality.mjs
node scripts/verify-light-browser.mjs "<Chrome または Edge の実行ファイル>"
node scripts/benchmark-spatial.mjs "<Chrome または Edge の実行ファイル>" 9
node scripts/verify-projection.mjs
node scripts/verify-joins.mjs
node scripts/verify-surfaces.mjs
node scripts/verify-automation.mjs
node scripts/benchmark-reference.mjs "<Chrome または Edge の実行ファイル>"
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

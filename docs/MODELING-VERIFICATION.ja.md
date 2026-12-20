# StandRig の編集と画質検査の検証手順

## 合成データでの確認

リポジトリ直下で実行します。テストは合成したメッシュと画像、一時ディレクトリを使います。

```sh
npm ci
npm run build
npm test
node scripts/check-modeling-grid.mjs
node scripts/check-modeling-motion.mjs
```

- `npm test` は操作スキーマの整合性、編集前後の座標、参照関係、描画、保存と復元を検査します。
- `check-modeling-grid.mjs` はメッシュの分割・再読込後に姿勢を変え、投影した頂点を比較します。
- `check-modeling-motion.mjs` は連続した姿勢で物理演算の出力と収束、メッシュ編集前後の投影位置を検査します。ブラウザ描画の確認方法は[追加の回帰検査](MODELING-EDIT.md#extended-regression-checks)にあります。

## 複合操作の再現

`node --test tests/modeling-http.test.mjs` で、HTTP と MCP を使う一連の操作を確認できます。個別の入力は[編集例](MODELING-EDIT.md)を参照してください。

1. `GET /api/context` で現在のリビジョンを取得します。`POST /api/modeling/observe` で対象の頂点、変形キー、依存関係を確認します。メッシュを編集した後は `topologyHash` を取得し直します。
2. `POST /api/modeling/transaction` に `expectedRevision`、操作、QA条件を指定し、まず `commit: false` で試します。原画を差し替える場合は `artwork-diff` の結果を確認し、同じ入力と `diffHash` で `artwork-remap` を試します。
3. 自動補正は `repair-local` を単独で試します。中立、最大、中間の各姿勢で `operationResults[0].details.accepted`、単独描画の被覆、接続部と全体の差分を確認します。
4. 保存する場合は、試行と同じリビジョン、操作、QA条件を使い、`expectedCandidateHash` に試行時の `candidateHash` を指定します。補正の保存には `action.autoCommit: true` と `commit: true` の両方が必要です。保存後に再読込して同じ条件で検査し、問題があればチェックポイントから復元します。

## 画質警告とマスクの判定

- `visual.rawFindings: true` で絞り込み前の判定根拠を確認できます。穴の候補は同じカメラの合成画像で全対象画素が完全に不透明な場合に限り、被覆済みと判定します。半透明の画素や別の穴が残る場合は警告を維持します。
- 回転は輪郭の欠け、主軸、回転方向、中間姿勢、移動量を確認します。色差や分離など、別の指標の警告は個別に確認します。
- `visual.requiredPartIds` は指定部位を描画した画像と省いた画像を比較します。意図的に隠れる姿勢では描画順や表示条件も確認してください。
- マスク元は既定で保護します。`maskPolicy: "verify-dependents"` を指定した試行では、依存先の単独描画を画素単位で照合します。画素が変わる場合や、依存先を表示して確認できない場合は保存できません。

数値検査に加え、同じカメラと姿勢で原画と候補を見比べ、輪郭、重なり、接続部の連続性を確認してください。

# StandRig

[日本語](README.md) | [English](README.en.md) | 繁體中文

StandRig 是一套在本機執行的 2D 模型編輯與播放工具。你可以在瀏覽器匯入已拆好圖層的 PSD，透過 MCP 或 HTTP API 編輯網格、變形器與關鍵姿勢，再用參數控制角色。播放器也可以嵌入其他網頁。

**[快速上手：啟動服務、試用範例、匯入 PSD 與設定 MCP](docs/QUICKSTART.zh-TW.md)**

第一次使用時，建議先用幾何圖形範例試試看。只要有 Node.js 和瀏覽器，就可以操作滑桿、檢查姿勢及播放動作。若要讓 AI 協助編輯，請另備支援 MCP 的用戶端。介面目前以日文為主。

## 從分層立繪到可播放的模型

匯入時，StandRig 會讀取支援的影像圖層、位置與階層關係。請先比對原稿的顏色、遮擋與可見性。圖層要如何移動，取決於後續設定的參數和變形。StandRig 不會自動拆圖或替所有部件建立動作。

| 想做的事 | 建議做法 |
| --- | --- |
| 讓頭部轉向 | 用[頭部 XY 工具](docs/HEAD-XY.md)對齊臉部與頭髮，調整旋轉軸和臉部深度，再建立左右 ±40°、上下 ±30° 範圍內的 25 個姿勢。斜向轉頭時，特別檢查眼尾、瀏海與下巴。 |
| 讓身體左右轉動 | 依照[身體 X 指南](docs/BODY-X.md)將軀幹、四肢與衣物對應到圖層。沿著 `ParamBodyAngleX` 檢查 −40° 到 +40° 的九個姿勢，以及姿勢之間的袖口與腰部接縫。 |
| 編輯表情與嘴型 | 依照[臉部指南](docs/FACIAL.md)設定表情、母音嘴型與 ARKit 參數。交換 `.exp3.json` 或 `.motionsync3.json` 檔案前，請先確認支援範圍。 |
| 調整變形與物理模擬 | 先固定關鍵姿勢，再調整頭髮、布料等部件的動態效果。參閱[變形工具](docs/DEFORM.md)、[幾何與參考圖](docs/GEOMETRY.md)和[繪製順序與物理模擬](docs/RIG-FEATURES.md)。 |
| 播放動作 | 載入範例模型，在「モーションJSONを選択」選取[範例動作](examples/sample.standrig-motion.json)，按「モーション再生」。詳見[動作格式](docs/MOTION.md)。 |

## 編輯與檢查

開始建模前，請閱讀[操作規範](AGENTS.md)和[操作指南](AI_OPERATING_GUIDE.md)。備妥臉部特寫、全身與接縫的參考圖及清單，確認轉到極限角度時仍有足夠的底圖覆蓋。

先取得目前版本，保留可還原的檢查點，再用 `commit: false` 試跑編輯交易。檢查數值結果和實際畫面後再儲存。若出現版本不符，請重新取得模型狀態、核對差異並重做試跑。定稿前還要逐一比對極限姿勢與參考圖，確認沒有破洞、錯位或接縫分離。詳見[編輯範例](docs/MODELING-EDIT.md)。

## 儲存與串接

預設資料目錄為 `workspace/`，其中 `checkpoints/` 存放還原點，`exports/` 存放匯出檔。這些資料不會隨 Git 提交或發行檔備份。請另行備份工作目錄、原始 PSD 和參考圖。

- 要把模型帶到另一台電腦，請選「画像込みモデルを書き出す（.srig）」，將模型和部件圖片存成單一檔案。
- OBS 可用瀏覽器來源開啟本機服務的 `/player` 透明播放頁面。攝影機追蹤與原生串流可另搭配 StandRig Connect。OBS 和 Connect 均須另行安裝。
- 若要讀取 Cubism Editor 的模型資料或暫時覆寫參數，請另行設定 [Cubism API Bridge](docs/CUBISM-BRIDGE.md) 並授予連線權限。

## 開發與授權

[架構](docs/ARCHITECTURE.md)將建模核心、播放執行環境、本機服務、預覽介面與 MCP 分開。請在原始碼根目錄使用 npm workspaces。安裝與建置後執行 `npm test`。開發預覽介面時，保持服務執行，在另一個終端機執行 `npm run dev`，再開啟 http://127.0.0.1:5181/ 。`npm run verify` 用於核對發行套件的檔案雜湊值。

延伸閱讀：[貢獻指南](CONTRIBUTING.md)、[HTTP API](docs/API.md)、[操作清單](docs/OPERATIONS.md)、[嵌入與介接](docs/ADAPTERS.md)。

原創程式碼、文件文字與合成範例採用 [Apache-2.0](LICENSE)。請一併閱讀 [NOTICE](NOTICE) 和[第三方聲明](THIRD_PARTY_NOTICES.md)。匯入的 PSD、角色美術及[截圖中的角色](docs/images/NOTICE.md)各有其權利歸屬，分享前請確認授權範圍。

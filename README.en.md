# StandRig

[**Download the v0.3.2 source ZIP**](https://github.com/sayaka-aiart/StandRig/archive/refs/tags/v0.3.2.zip) · [日本語](README.md) | [English](README.en.md) | [繁體中文](README.zh-TW.md)

**A 2D modeling core that AI can edit, with an embeddable playback runtime.**

Import a PSD with separate artwork layers, edit meshes, deformers and keyforms through an MCP-compatible AI client, and drive the model with numeric parameters. A browser UI is included for PSD import and visual checks.

![StandRig displaying a character imported from a parts-separated PSD](docs/images/character-preview.jpg)

This is an actual screenshot of an imported character PSD. The character's PSD and model are not included. The “Try sample” button loads a geometric model. The screenshot uses test port 5196; the default service port is 5180. See the [screenshot artwork notice](docs/images/NOTICE.md).




## Features and scope

**This repository contains StandRig itself. Connect and Cubism API Bridge are separate applications, installed only when needed.**

### StandRig: modeling and browser playback

| Feature | Included in StandRig |
| --- | --- |
| Artwork import | Image layers, positions, hierarchy and other supported properties from a parts-separated PSD |
| 3D head fitting | [Fit a head to layered artwork](docs/HEAD-XY.md), select which hair layers to include, and compare the projected head with 25 editable 2D poses covering ±40° yaw and ±30° pitch. Reuse [shape settings](templates/head-xy.head.json) across drawings while fitting each face separately. |
| Body X (left and right turns) | [Create body turns from a layered PSD](#create-body-turns-from-a-layered-psd). Generate nine poses from −40° to +40° and compare the 3D figure with the 2D model. |
| Modeling | Edit, dry-run, run numeric QA, commit and restore through MCP / HTTP APIs. AI operation requires a separate MCP-compatible client |
| Reference images | [Generate candidate keyforms from reference images](docs/GEOMETRY.md#参照画像から変形を調整する) using Rust feature matching and compare images in the WebGL 2 preview. |
| Shading, motion and warps | [Set up neck shading, XPBD hair and cloth physics, per-part warps and local UV lighting](#add-shading-motion-and-warps) |
| AI deformation | Six deterministic Brush effects and Blend Shapes beyond ArtMesh ([API and limits](docs/DEFORM.md)) |
| 3D projection | [Preview 25 poses and generate mesh keys](docs/GEOMETRY.md#3d骨格を使った変形) with 3D skinning, two-bone IK, surface attachments, gaze, local lighting, strand dynamics and multi-view silhouette fitting |
| Playback | Transparent player page, sliders and numeric parameter input, motion JSON playback and an embeddable browser runtime |
| Faster vertex deformation | Canvas and WebGL playback share key searches across warp controls and reuse vertex indices for additive blend shapes. Reloading the model rebuilds these indices. |
| Expressions and visemes | Register and preview expressions and A/I/U/E/O/Silence mouth poses in `.srig`. Import and export Live2D `.exp3.json` expressions and `.motionsync3.json` mouth profiles ([usage and compatibility limits](docs/FACIAL.md)). |
| ARKit expression authoring | Add and preview all 52 parameters. Author character-specific Blend Shapes and export them with the parameters in an embedded-image .srig model ([authoring guide](docs/FACIAL.md#arkit-52項目の作成と確認)) |
| Export | Model JSON and model JSON with embedded images; use embedded images for Connect |
| External input | APIs accepting numeric values produced by other tools; no camera tracking included |
| OBS player page | A page usable as a Browser Source in a separately running OBS installation; no OBS control or Spout2 sender included |

**Importing a PSD does not automatically create a finished rig or its movements.** Ask your AI client to create the required settings, then inspect the actual result. Automatic part separation, AI models and image generation services are not provided.

### StandRig Connect: camera tracking and native streaming (separate app)

| Feature | Provided by Connect |
| --- | --- |
| Camera tracking | Head, eyelids, gaze and mouth tracking, adjustment and calibration. Optional upper-body tracking estimates body motion from shoulders/hips |
| Perfect Sync | Receive iFacialMocap over UDP and VBridger face output over VMC. Edit custom VMC output mappings in Connect or through its local HTTP API ([setup](https://github.com/sayaka-aiart/standrig-connect/blob/main/docs/FACIAL-API.md#perfect-sync-tracking)) |
| Standalone Windows playback | Open an embedded-image `.srig` to play head turns and [authored shading, physics and warps](https://github.com/sayaka-aiart/standrig-connect/blob/main/docs/MODEL-FORMATS.md#spatial-playback) without running StandRig or a browser. |
| Motion and idle | StandRig motion playback, breathing, sway and smooth random micro-movement |
| External parameter API | Local HTTP discovery, temporary overrides and clear; call Connect directly without running StandRig |
| Audio lip sync | Estimate five speaker-calibrated vowels from recording input and play authored mouth targets; gain/gate and additional mouth delay |
| Expressions and visemes | Select, adjust strength, mix and clear presets authored in StandRig and exported in .srig; Connect UI and HTTP API |
| Model slots | Save a model copy and tracking settings inside the app |
| OBS output | Output window for Game Capture / Window Capture and optional Spout2 sending. OBS is a separate installation |

### Cubism API Bridge: Cubism Editor integration (separate app)

| Feature | Available through the Bridge connection |
| --- | --- |
| Requirements | A separately running Cubism API Bridge, a compatible Cubism Editor and connection permission |
| Reads from StandRig | Retrieve Cubism Editor model, parameter, part, deformer and physics information |
| Temporary operations from StandRig | Set and clear transient Cubism parameter values |
| Independent Bridge API | The Bridge also exposes its own HTTP / Python API; its scope differs from StandRig's adapter |

StandRig can read editor information and set or clear temporary parameter overrides. See [Bridge scope and setup](docs/CUBISM-BRIDGE.md).

## Quick start

You need **Node.js 22.x starting at 22.12, or Node.js 24 or later**, and a browser. The locally tested environment is Windows with Node.js 24. Initial dependency installation requires an internet connection. Viewing the sample and using the sliders do not require an AI subscription or MCP connection.

The browser UI currently uses Japanese labels. The steps below include the exact labels and their English meanings. Some linked guides are also in Japanese.

### 1. Get the files

Clone this repository with GitHub Desktop, or choose **Code → Download ZIP** and extract it. You can also use a source ZIP if one is published under Releases.

Open the folder containing `README.md`, `package.json` and `start-modeling-tools.cmd`. Extract the ZIP before running anything inside it.

### 2. Start the service

**Windows:** With a supported Node.js version already installed, double-click `start-modeling-tools.cmd`. It installs npm dependencies on first use, builds the project and starts the service. Keep the command window open while using StandRig. This launcher does not install Node.js.

**From a terminal:** Change to the repository folder and run:

```sh
npm ci
npm run build
npm start
```

When you see `StandRig local service: http://127.0.0.1:5180`, open **http://127.0.0.1:5180/** in your browser. The browser does not open automatically.

### 3. Try the sample

1. Click **「サンプルを試す」 (Try sample)**. The current model is saved to a checkpoint before it is replaced.
2. Click **「再生画面を開く」 (Open player)**.
3. Scroll down in the original page and move sliders such as **Angle Z** (`ParamAngleZ`, head tilt) and **Mouth** (`ParamMouthOpen`, mouth opening). Check that the player page reflects the changes.

The sample is a geometric model. Parameters without bindings will not produce movement. **「再生」 (Play)** advances time and physics, and plays the loaded motion when present. It does not start camera tracking.

### 4. Try a motion demo

Choose a mode under **「動作デモ」 (Motion demo)** above the preview, then click **「デモを開始」 (Start demo)**.

- **Showcase — Fast & Wide:** Automatically exercises head, body, gaze and expressions.
- **Mouse + Expressions:** Head, body and gaze follow your pointer within the preview, with automatic blinks, winks and mouth opening. Moving the pointer outside the preview returns it to the center.

Both modes appear in the preview and the player page. **「デモを停止」 (Stop demo)** restores the starting pose and playback state. Sliders, external parameter input, Play/Pause/Reset and model changes also end the demo. The saved model is unchanged. Demos run in the service, so closing a browser tab alone does not stop them.

Only parts with authored bindings move. The sample demonstrates basic movements such as head tilt and mouth opening, not every expression. A demo does not automatically rig an imported PSD or replace maximum-pose quality checks.

## Import your PSD

1. Click **「PSDを選択」 (Select PSD)**, choose one file, then click **「PSDを読み込む」 (Import PSD)**.
2. Check the positions, stacking order, colors and visibility against your intended artwork.
3. Connect your AI client and describe the parts you want to move and their intended ranges.

The import screen accepts **PSD files only**, with at least two image layers containing artwork. Direct PNG import, flattened or single-layer PSDs, PSB files and automatic part separation are unsupported. Layer count alone cannot establish whether artwork is separated appropriately. Not all Photoshop features are reproduced. See the [PSD input guide](docs/PSD.md).

## Create body turns from a layered PSD

The `body:x` command turns a front-facing drawing from the neck down. It uses the depth of the torso, arms, legs and clothing to create nine editable poses on `ParamBodyAngleX` from −40° to +40°. You can adjust each pose's mesh in StandRig. Set up head turns, hair and physics separately.

1. **Inspect the layers.** After building StandRig, create a `work` folder alongside the StandRig folder and place your artwork in `work/source.psd`. Run this command from the StandRig folder.

   ```sh
   npm run --silent body:x -- --inspect ../work/source.psd
   ```

2. **Assign the parts.** Copy the [example plan](templates/body-x.json) to `../work/body.json`. Set the canvas size and the neck and sole coordinates to match your drawing. For each part, set `psdId` to the layer's `id` from step 1, `bind` to a body surface or clothing profile, and `order` to the draw order at each chosen angle.
3. **Check and export.** The first command checks for flipped triangles and samples draw-order transitions. Once it passes, run the second command to export a new model. Use a fresh directory for each `--out` path. Your current model stays unchanged.

   ```sh
   npm run body:x -- --plan ../work/body.json --psd ../work/source.psd --out ../work/check
   npm run body:x -- --plan ../work/body.json --psd ../work/source.psd --out ../work/result --phase import
   ```

Open `../work/result/Body-X.html` in a browser. Drag the slider through both extremes and the angles in between. Check for gaps at the shoulders, sleeves and waist, and watch how the legs overlap as the body turns. The same folder contains the editable `Body-X.srig`, a 10-second motion clip (`Body-X.standrig-motion.json`) and the 3D figure (`Body.glb`). See the [Body X guide](docs/BODY-X.md) for measurements and clothing profiles.

## Create head turns with the 3D head tool

1. Click **「汎用3Dヘッドで頭部XYを作る ↗」** to open the current model. To try it without your own artwork, start StandRig and open the [sample head](http://127.0.0.1:5180/head.html).
2. Select the face base and hair layers, then click **「原画に合わせる」 (Fit to artwork)**. Under **「回転軸と顔の奥行き」**, use the preview-only neck to adjust the yaw axis forward or back, the height of the pitch axis, and the depth of the face. These settings are saved per model and in presets. After adjusting the chin or nose, click **「25姿勢のXYを生成」 (Generate 25 poses)**. Drag the face to compare the 3D projection on the left with the 2D mesh on the right. Check the outer corners of the eyes and the hairline at diagonal angles.
3. Click **「.srig を書き出す」** to save the artwork and the yaw (`ParamAngleX`) and pitch (`ParamAngleY`) keyforms in one file. Open this file in Connect. To reuse the head and hair settings on another drawing, use **「設定を書き出す」** to save a `.head.json` preset.

Under **「髪の立体感」 (Hair volume)**, adjust the curvature of the bangs, upward pitch, far-side wrap, pull toward the crown and rear volume on downward turns. Assign twin tails to **「結び髪・ツインテール」**. Older hair setups open with the new gains at zero. Use **「髪の標準値に戻す」** to try the new defaults without changing the facial fit. [Hair controls and preset keys](docs/HEAD-XY.md#髪の立体感)

Previewing and exporting leave the current model unchanged. To continue editing the result in StandRig, choose **「StandRigに反映」**, review the changes and click **「保存して切り替える」**. See the [head fitting and export guide](docs/HEAD-XY.md).

In the editor or after generating head turns, open **「頭部XY・表情を検査」 (Check head XY and expressions)**. Test blinks, mouth poses and saved expressions at straight and diagonal angles. Compare three consecutive poses around a sudden vertex movement or compare a distorted triangle against the neutral expression at the same angle. See the [QA API example](docs/API.md#head-xy-and-expressions).

### Add shading, motion and warps

Configure these four features separately from head fitting. Save the settings in the model and export an embedded-image `.srig` for playback in Connect.

| Feature | What to set up in StandRig |
| --- | --- |
| [Neck shading](docs/GEOMETRY.md#輪郭から立体形状と遮蔽を推定する) | Use the `neck` profile of `contourShade` on the neck layer so the shadow under the chin follows the head angle. |
| [XPBD hair and cloth physics](docs/GEOMETRY.md#髪と衣服の奥行き) | Bind bending, depth and twist to hair or cloth deformations. Set up contacts with the shoulders or other surfaces. |
| Per-part warps | Combine `part.warp` and animated pins with the parent’s deformation. For example, bend the tip of a lock of hair while the whole head turns. |
| [Local UV lighting](docs/GEOMETRY.md#パーツ内の明暗を変える) | Use `light.local` to record how light varies across a part for each pose. Examples include a shadow cast by bangs across the face and highlights on a strand of hair. |

### Arm and hand physics

Confirm the parts as `upper-arm`, `forearm` and `hand`. Use `clothing` for sleeves. Bind spring or pendulum output parameters to ArtMesh keys or blend shapes. Check continuity at the shoulder, elbow and wrist while turning and watch the arm settle after the turn.

Arm and hand physics is limited to mesh deformation. Direct part transforms and shared deformer outputs remain restricted. Compatible older meshes load without rewriting roles. See [arm and hand physics](docs/API.md#arm-and-hand-physics) for the matching rules.

## Connect an AI client

Use a separate AI client that supports stdio MCP. AI subscriptions, fees and tool execution settings are managed by that client. Keep the StandRig service running.

For clients that accept the `mcpServers` format, add the following configuration. Replace `args` with the **absolute path** to your copy of StandRig.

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

Configuration locations and formats vary by client. See the [MCP setup guide](docs/MCP.md) for connection checks.

Example first prompt:

> Read StandRig's MCP resources standrig://docs/contract and standrig://docs/guide. Use standrig_context to inspect the current model and explain its parts and configured movements. Do not modify the model yet.

Example modeling request:

> Start by setting up eye opening and closing for this PSD. Inspect the existing part IDs and structure. Follow the modeling contract to prepare the required reference images and manifest before editing, then proceed through dry-run, numeric QA, commit and actual visual inspection. If you cannot prepare the references with your available tools, explain what materials are needed.

MCP alone cannot paint new reference images or save arbitrary files. Use the AI client's file and image tools, or materials supplied by the operator. Passing numeric QA does not establish visual completion. See the [AI operating guide](AI_OPERATING_GUIDE.md) and [modeling contract](AGENTS.md).

## Play a motion file

Load the sample model, choose `examples/sample.standrig-motion.json` using **「モーションJSONを選択」**, then click **「モーション再生」**. The UI supports pause, stop, seek, speed, loop and JSON export. AI clients use `standrig_motion`.

The player accepts StandRig motion JSON. See [motion format and API](docs/MOTION.md).

## Repair and check an existing model

Use HTTP or MCP to split and merge meshes, insert vertices, copy or mirror keyforms, and deform parts along curves. Blend constraints can limit an ARKit blink to the remaining eyelid opening when two controls close the same eye. Each Glue stitch can have its own influence and pinned endpoint.

**Use StandRig and Connect 0.3.2 or later for these playback settings.** Models with enabled blend constraints or per-pair influence or pins use bundle v2 to preserve those settings in an embedded-image `.srig`. Other models still export as v1. If an older export lost the original influence values, export again from the workspace that still has them.

Use the modeling API or MCP to preview head motion and seam repairs or to register revised PSD layers. The optional `visual` checks detect holes, detached regions and abrupt changes in position or colour at intermediate poses. Use `visual.requiredPartIds` to check that specific parts contribute to the final image. Check dependent pixels before editing a mask source and compare the candidate with the original artwork before saving. See the [editing examples](docs/MODELING-EDIT.md) and [verification steps in Japanese](docs/MODELING-VERIFICATION.ja.md).

## Save, restore and share models

- Imports and committed edits are saved on the server. Slider values and playback state are transient and do not edit the model.
- The default data directory is **`workspace/`**: the model is stored in `workspace/public/rig.json`, recovery checkpoints in `workspace/checkpoints/`, and exported bundles in `workspace/exports/`.
- The service creates a checkpoint after validation passes and immediately before saving PSD/sample imports, HTTP/MCP edits and restores. List checkpoints with `standrig_checkpoint`, then call `standrig_restore` with the checkpoint ID and current revision.
- For Connect, [export a `.srig` with embedded images](#export-a-model-with-embedded-images). With MCP, `standrig_export` can also package the model and its artwork as a **bundle**. See the [bundle import instructions](docs/API.md#portable-bundle-import).
- Back up the original PSD and reference images separately. `workspace/` is excluded from Git and distribution ZIPs, so pushing the repository does not back up your model data.

To use a separate data directory for another model:

```sh
npm start -- --data-dir "C:/Models/My Character"
```

Do not run multiple services against the same data directory. Stop the service with **Ctrl+C** in its command window. Use the launcher or `npm start` to restart it. After updating the source, rerun `npm ci` and `npm run build`.

### Export a model with embedded images

Embedded-image models use `.srig`; the content remains JSON. Both StandRig and Connect still accept existing embedded-image `.json` files. In StandRig, use the model file selector under the import panel to reopen a `.srig` for editing. It does not include the original PSD or Connect settings.

Click **「画像込みモデルを書き出す（.srig）」 (Export model JSON with embedded images)** to combine the saved model and part images into one file for Connect or another environment. This does not include the original PSD or external application tracking settings. The ordinary JSON export can retain external image references; use the embedded-image export when moving the model to another app.

### Import a model JSON

Under the import panel, choose a model JSON and press the model import button. Plain rig.json, image-embedded model JSON and StandRig bundles are supported. External image references must resolve in this StandRig instance; use an image-embedded export when moving between machines. The transaction validates the model and assets, then checkpoints the current model before replacing it. Tracking settings from bundles are not imported.

## External application integrations

The following setup is optional and requires separate applications.

### StandRig Connect: tracking and streaming

[**StandRig Connect**](https://github.com/sayaka-aiart/standrig-connect) is a separate Windows app that animates StandRig models with a camera and sends output to OBS. Download the [Connect Windows ZIP](https://github.com/sayaka-aiart/standrig-connect/releases) and follow the [Connect setup and build instructions](https://github.com/sayaka-aiart/standrig-connect/blob/main/README.en.md).

- Head, eyelid, gaze and mouth tracking, adjustment and neutral calibration.
- Local slots containing a model copy and tracking settings.
- StandRig motion playback and breathing, sway and smooth random idle presets.
- OBS Game Capture / Window Capture and optional Spout2 output.

After modeling and checking the movement in StandRig, click **「画像込みモデルを書き出す（.srig）」 (Export model JSON with embedded images)** and open the `.srig` in Connect’s Model tab. To preview head turns without a camera, choose **「自動動作デモ（顔・体・目・口）」** in the Motion (`モーション`) tab.

The `.srig` includes the artwork. Connect can play it without the original PSD, StandRig or a browser.

Processing continues while Connect's control window is minimized or in the system tray. Keep the output window visible for OBS Game Capture / Window Capture. Spout2 allows it to be hidden, but requires a Spout-enabled build and a separately installed OBS receiver plugin. Optional upper-body tracking estimates body orientation from shoulders/hips; arms and full-body tracking are not supported.

Connect exposes its external parameter API at `http://127.0.0.1:22036`: discover parameter IDs and ranges, temporarily override values, and clear selected or all overrides. AI scripts and other tools can call it directly without running StandRig. Credentials are stored in `%LOCALAPPDATA%\StandRigConnect\api-session.json`; Connect's API tab shows the location. Never share or commit this file.

Overrides affect only supplied parameters and expire after one second by default (configurable from 100 to 10000ms), restoring ordinary input. Renew before expiry for continuous control. Retrieve a new model session ID after switching models. Stream Deck integration can use scripts or actions supporting HTTP calls; a dedicated plugin and built-in hotkey configuration are not implemented.

Author expressions and visemes in StandRig and export an embedded-image `.srig`. Update/build a compatible Connect and select entries in its `表情・母音` tab. Connect's **GET / POST `/api/v1/facial`** discovers catalog/state, selects expressions, selects/mixes vowels and clears layers, using the same authentication/model session as numeric input. Commands are applied on the renderer thread. Selection persists until cleared and coexists with camera tracking/motion; explicit numeric overrides take precedence. See [Connect facial usage/API](https://github.com/sayaka-aiart/standrig-connect/blob/main/docs/FACIAL-API.md). Older Connect builds cannot play the new catalog.

Registration/editing and Live2D `.exp3.json` import/export belong to StandRig; camera/OBS output and selection from external applications belong to Connect. Connect provides calibrated audio vowel matching through a Unity-free uLipSync MFCC adaptation. Its `リップシンク` tab selects recording input, calibrates your five vowels and enables application, with 0–2000ms additional mouth-only delay. Register A/I/U/E/O/Silence in the model. Connect does not forward broadcast audio or automatically synchronize it. See [audio routing/settings](https://github.com/sayaka-aiart/standrig-connect/blob/main/docs/LIPSYNC.md). Audio estimation/capture and synchronization adjustment belong to Connect, not StandRig itself. Connect is optional; StandRig's browser playback and external numeric input remain available.

### Connect to Cubism API Bridge

The separate [Cubism API Bridge](https://github.com/sayaka-aiart/cubism-api-bridge) lets StandRig MCP read Cubism Editor information and set transient poses/expressions. The Bridge runs as a separate process; no Cubism SDK is added to the StandRig core.

1. Build the Bridge and permit its connection in Cubism, following its README.
2. Start HTTP from the Bridge directory:

```powershell
npm run http -- --port 22035 --session-file "$env:LOCALAPPDATA\StandRigCubismBridge\http-session.json"
```

3. In another terminal, start the built StandRig from its own directory:

```powershell
npm start -- --bridge-session-file "$env:LOCALAPPDATA\StandRigCubismBridge\http-session.json"
```

Use the UI's **Cubism Bridge** button to check status, or MCP tools `standrig_bridge_status`, `standrig_bridge_read`, and `standrig_bridge_pose`. Credentials stay in the service; never share or commit the session file. Restart StandRig after restarting the Bridge to reload its new credentials.

The connection requires an idle Bridge with API 1.1.0. See the [connection guide and API examples](docs/CUBISM-BRIDGE.md).

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `node` / `npm` not found | Install a supported Node.js version, then reopen your terminal or AI client |
| PowerShell blocks `npm.ps1` | Use `npm.cmd ci` and other `.cmd` commands, or use the Windows launcher |
| Page does not open / `fetch failed` | Check that the service is running and the URL and port match |
| `EADDRINUSE` | Check for an already-running service. To use another port, run `npm start -- --port 5182` and update both browser and MCP URLs to port 5182 |
| MCP cannot find `node` | Set `command` to the absolute path of the Node executable |
| Protocol error immediately after MCP connection | Use `node` with `cli.mjs` as shown above, rather than `npm run mcp` |
| PSD is visible but does not move | Check the parameter bindings; PSD import alone does not create a finished rig |
| `empty-image` | Import a PSD or load the sample; an empty model fails QA |
| `revision mismatch` | Fetch the latest context, review your intended changes and retry the dry-run |

## Development

```text
packages/core/       Model types, modeling, evaluation and QA
packages/runtime/    Browser playback and external input contracts
packages/mcp/        Stdio MCP server for AI tools
apps/service/        Local API, persistence, recovery and playback state
apps/preview/        PSD import, pose inspection and transparent player
examples/            Synthetic sample model and integration examples
```

`core` and `runtime` can be used without MCP. The packages are not published to npm; develop with the npm workspaces in this source tree. See the [architecture](docs/ARCHITECTURE.md), [adapters and embedding](docs/ADAPTERS.md), [API guide](docs/API.md), [operation reference](docs/OPERATIONS.md) and [draw order, colors, clips and pendulum physics](docs/RIG-FEATURES.md).

```sh
npm run build
npm test
```

For UI development, keep the service running on port 5180, run `npm run dev` in another terminal, and open http://127.0.0.1:5181/. Normal startup uses a standalone Node.js service, independent of Vite.

Use `npm run verify` to check the distribution's file hashes. Source edits will cause mismatches, so this is separate from normal development tests. See [release instructions](docs/RELEASING.md) for packaging and verification, and [validation notes](docs/VALIDATION.md) for tested behavior and remaining limits.

Legacy write APIs are disabled by default. Import, editing and restore use the transaction service, SHA-256 revisions and shared strict HTTP/MCP schemas. See the [API reference](docs/API.md) for migration.

## License

Original code, documentation text and synthetic samples are licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) and the [third-party notices](THIRD_PARTY_NOTICES.md). This repository's license does not apply to imported PSDs, character artwork, or the character shown in the screenshot. See the [screenshot artwork notice](docs/images/NOTICE.md).

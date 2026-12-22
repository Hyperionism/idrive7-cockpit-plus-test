<img src="apps/id7_cockpit_plus/icon.png" width="76" align="right" alt="Cockpit+">

# Cockpit+ for BMW iDrive 7 (`id7_cockpit_plus`)

**BMW iDrive 7 (MGU / KOMBI4 液晶仪表 + HUD 抬头显示) 全屏导航与数字驾驶舱套件**  
[简体中文](#简体中文) | [English](#english)

**[♥ 支持 Cockpit+ / Support Cockpit+](https://hyperionism.github.io/cockpit-plus-donate/)** · 微信支付 (WeChat Pay) / 支付宝 (Alipay) / PayPal

如果 Cockpit+ 对你有帮助，欢迎自愿支持项目的实车测试、持续开发和维护；所有开源功能不因是否捐赠而受限。也欢迎点亮 Star、反馈问题或参与测试。

If Cockpit+ is useful to you, voluntary support helps fund real-vehicle testing, continued development and maintenance. All open-source features remain available regardless of donations. Stars, feedback and testing are equally welcome.

---

<a id="简体中文"></a>

## 简体中文

> [!NOTE]
> 测试版 v0.10.1 适用于左右舵。请同时更新 cockpit-fullview 1.2.20 和 waze-on-cluster 2.9.14，cluster-render 沿用 2.9.12。 [车道稳定性、HUD 样式与图形化菜单](docs/releases/v0.10.1.md)

> **实车验证状态（`v0.9.41`）**：全屏透明度羽化地图投屏、中央小地图（原厂 `0x100` + 自绘右侧 BC 卡片）、原厂放大地图模式、GPU 极速重绘车速表（含运动风格与表显校准）、硬件级精准 BC 按键切换（`0x40` 位锁定，免疫闪远光/转向灯误切）、自动车型/防黑框适配、BDC 休眠保护以及简繁英三语菜单均已在 **BMW iDrive 7（MGU + KOMBI4 + CarPlay）** 实车验证通过；`v0.9.41` 针对 MGU 车机资源做了全链路深度优化（消除热路径同步读盘与 20Hz 全量刷新、异步预热中文字库与 LRU 缓存、媒体跑马灯局部重绘、C++ 视觉休眠零帧缓存与单调时钟保护、防断电原子写盘与热点标定动态防火墙适配）。在车机安装或调试前请做好配置备份，**切勿卸载 `mgu-store` 与 `mgu-deploy` 等基础组件**。

**Cockpit+** 是一套完全开源、只读 UDS 采集的 BMW iDrive 7 座舱增强套件。在车机 **MGU Store** 中添加单一开源软件源 `Hyperionism/idrive7-cockpit-plus`，即可一站式安装 `1632px` FullView CarPlay / Android Auto 投屏组件与原生简体中文（`zh-CN`）/ 繁体中文（`zh-TW`）/ 英文界面。

### 核心功能一览

- **三种精简仪表地图模式**（由单一地图模式选项直接控制，移除冗余叠加范围开关）：
  1. **`全屏地图 (fullview_dials`，默认)`**：采用 `cluster-render 2.9.12` **原生视频着色器透明度羽化（SDF Alpha-Feather）**，以透明度渐变为主、黑色遮罩为辅，与 KOMBI4 原生表圈刻度自然融合，底部平滑收敛适度避让原车底栏；支持标准档位及 **`28..160 px` 自定义边缘羽化宽度**；自动启用 GPU 极速重绘车速、右侧 BC 卡片、转向卡、ETA 与外圈车况。
  2. **`中央小地图 (center_panel)`**：回落宝马原生 `0x100` 梯形地图窗口并保留原车数字车速，呈现纯正原厂观感，同时在 `0x203` 覆盖层**完整保留右侧自绘 BC 卡片、顶部转向卡、底部 ETA 与外圈车况**。
  3. **`原厂地图模式 (native)`**：全程释放 `panel 0x203`，100% 回归宝马原生 `0x100` 地图与原厂 `0x200` 右侧 BC 卡片（`waze-on-cluster 2.9.14` 自动对原生小地图做适度放大裁切，道路更清晰），同时 HUD（`0x323`）继续正常增强工作。
- **GPU 极速重绘车速表**：
  - 接入 `cluster-render` 原生 GPU 文本层（4 字节对齐 R8 字形图集）+ `statusCarSpeed2` 事件直驱刷新，动态响应跟手无拖影。
  - 支持 **运动风格（优设标题黑）/ 宝马原厂风格** 两种字体、**4 档字号调节**，以及**可选表显速度偏移**（原厂比例或手动 ±km/h 微调，轻松与原车表显对齐）。
- **右侧多功能 BC 卡片（极稳不掉线）**：
  - 支持高清专辑封面与连续歌词媒体卡、行程与动力总成、四轮胎压胎温与智能预警、插混充电完成时间预估。
  - 锁定左拨杆真正 BC 按键位（`0x40` / `64`），**100% 屏蔽闪远光灯（`0x04`）、左右转向灯、远光常亮、自动远光（HBA）及长按重置行程误触发**；内置 5 秒媒体丢包/语音播报防抖保持，行车稳定不跳页、不闪烁。
- **丰富底板样式与灵活布局**：
  - 所有小组件支持多种透亮玻璃/深浅底板样式；顶部 **5AU 转向提示卡**支持**文字与背景板独立控制**；转向卡与底部 **ETA 胶囊**均支持字号与整体尺寸调节。
  - 内置 **组件自由位置微调工作室（`LAYOUT_POS`）**：可选 `2 / 10 / 30 px` 步长，对转向卡、ETA、车速、外圈读数与 HUD 自由微调 X/Y 坐标。
- **全自动车型识别与防黑框保护**：
  - 自动识别 **纯电（BEV）/ 插混（PHEV）/ 燃油车（ICE）** 及不同仪表变体（含刷 M 仪表），自适应启用 `GEAR_WIN` 防黑框保护；涵盖油温/水温、档位 `D1–D8`、随空调变色的车内温度、只读 DSC 刹车力度/动能回收条、12V/HV 电量等完整外圈车况。
- **HUD 抬头显示增强（`0x323`）与 Apple Maps 纯地图优化**：
  - HUD 支持中文路名与高速出口绿牌、3 行只读车况、前车车距与相对速度、矢量转向与 6 车道引导（原车路口放大图弹出时自动避让）。
  - Apple Maps 使用纯地图请求模式，导航全程不弹出苹果重复灰底卡片。

### 套件组件与版本

| 组件名 | 类型 | 版本 | 说明 |
| :--- | :--- | :--- | :--- |
| **`cluster-render`** | 工具 | `2.9.12` | RAMSES 19 + Dcsm2 仪表与 HUD 合成器，支持 `1632x720`、`host_layers`、原生 GPU 文本层与 KOMBI4 透明度羽化着色器遮罩（基于 `robertnisipeanu/idrive-apps`） |
| **`waze-on-cluster`** | 工具 | `2.9.14` | FullView CarPlay / AA 解码器（`1632x720`、`--safe 560x500+536+110`、熄火保活、`0x100` 原生小地图适度放大裁切、零额外解码 HUD 150m 路口裁切）与 HUD 投影 |
| **`robertn_waze_cluster`** | 应用 | `0.7.1` | *Maps on cluster* 车机控制界面（适配识别 `1632x720` 全屏补丁状态） |
| **`cockpit-fullview`** | 工具 | `1.2.20` | 自动可逆修复 `cluster-render.local.conf` 槽位冲突，内置按需 C++ 中控视觉服务（`cockpit-cid-vision`）、高德原厂车道注入（`cockpit-lane-inject`）与手机扫码标定 Web UI |
| **`id7_cockpit_plus`** | 应用 | `0.10.1` | **Cockpit+ 主程序**：透明度羽化全屏地图、中央小地图（保留自绘 BC）、GPU 极速车速、`0x40` 精准 BC 切换、弯弧能耗与车辆健康卡、HUD/BC 3D 路口实景与双模车道引导、HUD 全组件开关、驾驶员档案记忆、全量中文字库、简繁英三语与手机扫码标定 |

### 通过 MGU Store 安装（Releases 源）

1. 让车机连接手机热点或 Wi-Fi，打开车机 **MGU Store → Sources（软件源）**。
2. 选择 **Releases** 类型添加仓库源：
   ```text
   Hyperionism/idrive7-cockpit-plus
   ```
3. 刷新后安装 **`Cockpit+ 驾驶舱增强`（`id7_cockpit_plus`）**，商店会自动按依赖安装 `cluster-render`、`waze-on-cluster` 与 `cockpit-fullview`。
4. 再安装 **`Maps on cluster`（`robertn_waze_cluster`）** 以管理 CarPlay / Android Auto 投屏补丁。
5. 长按中控音量旋钮约 30 秒重启一次 iDrive 即可生效。

> [!IMPORTANT]
> - 切勿卸载 **`mgu-store`** 和 **`mgu-deploy`**。
> - 如果此前曾通过其他源安装过 `cluster-render` / `waze-on-cluster`，请在 MGU Store 的 **Sources** 中**暂时仅保留 `Hyperionism/idrive7-cockpit-plus` 一个包含这些组件的源**再点击更新，即可平滑升级至 `cluster-render 2.9.12` 与 `waze-on-cluster 2.9.14`。

### 本地构建、测试与桌面模拟器

```sh
# 1. 使用 stub-SDK 构建安装包
python3 vendor/cauliflowermossgrape-idrive7-apps/kit/tools/build.py --app-root . --stub-sdk id7_cockpit_plus

# 2. 运行全部单元测试（核心 67 项 + 伴侣工具/语言包/Schema 2 目录 11 项）
REQUIRE_DIST=1 node test/run_tests.js
node test/fullview_companion_test.js

# 3. 启动本地桌面预览模拟器
npm run bench
```

---

<a id="english"></a>

## English

> [!NOTE]
> Test build v0.10.1 for LHD and RHD requires cockpit-fullview 1.2.20 and waze-on-cluster 2.9.14. Keep cluster-render 2.9.12. [Lane stability, HUD styles and graphical menu](docs/releases/v0.10.1.md)

> **Real-Vehicle Verified (`v0.9.41`)**: Transparency-feathered FullView map projection, OEM-style Center Small Map (`0x100` map + Cockpit+ right BC widgets), zoomed Pure Stock mode, GPU-accelerated speedometer (Sport / OEM fonts + optional speed offset), hardware-verified `0x40` BC stalk detection (100% immune to flash-to-pass high-beam and turn signals), adaptive BEV/PHEV/ICE & anti-blackbox protection, BDC sleep guard, and `zh-CN` / `zh-TW` / `en` localization have been verified on **BMW iDrive 7 (MGU + KOMBI4 + CarPlay)**. `v0.9.41` delivers MGU performance & reliability hardening (cached slot config, lightweight 20Hz HUD lane fast-path, partial media marquee redraw, async CJK warmup + LRU cache, dormant C++ frame buffer release + `CLOCK_MONOTONIC` dead-man's switch, atomic debounced profile writes, and dynamic hotspot firewall calibration). Always back up your configuration and **never uninstall `mgu-store` or `mgu-deploy`**.

**Cockpit+** is an open-source, read-only UDS **BMW iDrive 7 (MGU / KOMBI4 + HUD)** FullView navigation and digital cockpit suite packaged for **MGU Store (Releases feed)**. Adding **`Hyperionism/idrive7-cockpit-plus`** delivers `1632px` CarPlay / Android Auto cluster projection alongside calibrated KOMBI4 & HUD widgets.

### Key Features

- **Three Streamlined Map Modes** (single unified selector, no redundant slot toggle):
  1. **`FullView Map (fullview_dials`, default)**: Uses `cluster-render 2.9.12`'s **transparency-first analytic KOMBI4 bezel SDF shader** for smooth, natural dial blending and gentle bottom clearance, with preset and custom **`28..160 px`** feather widths, auto-enabling the GPU speedometer, right-wing BC cards, turn card, ETA pill, and outer vitals.
  2. **`Center Small Map (center_panel)`**: Unhosts the map cleanly to BMW's native `0x100` trapezoid slot with the native OEM digital speed readout while keeping **Cockpit+'s self-drawn right BC cards, top turn card, bottom ETA pill, and outer vitals** active on `0x203`.
  3. **`Pure Stock Map (native)`**: Releases `panel 0x203` completely for genuine stock `0x100` map (with `waze-on-cluster 2.9.14`'s ~1.33x centered zoom crop) and stock `0x200` BC card, while HUD (`0x323`) remains active.
- **GPU-Accelerated Speedometer**:
  - Uses `cluster-render`'s native GPU text layer (4-byte aligned R8 glyph atlas) + event-driven `statusCarSpeed2` updates for crisp, low-latency speed readouts.
  - Configurable **Sport / Classic BMW OEM** fonts, **4 size scales**, and optional **speed display offset compensation** (OEM curve or manual ±km/h).
- **Rock-Solid Right-Wing BC Widget**:
  - Media card (album art & continuous lyrics), trip/powertrain, 4-wheel TPMS with smart anomaly alerts, and PHEV charging finish prognosis.
  - Strict hardware-verified **bit `0x40` (64)** BC stalk edge detection completely eliminates false triggers from flash-to-pass (`0x04`), turn indicators, steady high beam, HBA, and long-press trip resets, paired with a 5-second anti-flicker hold for transient CarPlay voice/packet drops.
- **Customizable Glass Plates, Sizing & Position Studio**:
  - Multiple translucent glass / minimal backdrop plate styles across all widgets; independent turn-card text and backdrop toggles; scalable ETA and turn cards; in-car **Widget Position Studio (`LAYOUT_POS`, `2 / 10 / 30 px`)**.
- **Adaptive Vehicle & Anti-Blackbox Protection**:
  - Auto-detects **BEV / PHEV / ICE** and cluster variants (including coded M-cluster) to protect `GEAR_WIN` automatically, alongside oil/coolant temps, `D1–D8` gear, HVAC-colored cabin temp, read-only DSC brake/regen bar, and 12V/HV SoC.
- **HUD (`0x323`) & Apple Maps Pure Map-Only Mode**:
  - CJK street & highway exit banner, lead-car headway, 3-line vitals, vector HUD navigation that yields on OEM junction mini-maps, and pure map-only Apple Maps routing without duplicate grey cards.

### Components

| Component | Kind | Version | Purpose |
| :--- | :--- | :--- | :--- |
| **`cluster-render`** | Tool | `2.9.12` | RAMSES 19 + Dcsm2 cluster/HUD compositor with `1632x720`, `host_layers`, native GPU text layers & transparency-feathered KOMBI4 bezel SDF shader |
| **`waze-on-cluster`** | Tool | `2.9.14` | FullView CarPlay / AA H.264 decoder (`1632x720`, `--safe 560x500+536+110`, standby keep-alive, centered `0x100` zoom crop, zero-extra-decode HUD 150m junction crop) + HUD projection |
| **`robertn_waze_cluster`** | App | `0.7.1` | *Maps on Cluster* iDrive UI (recognizes `1632x720` FullView patching) |
| **`cockpit-fullview`** | Tool | `1.2.20` | Reversibly repairs `cluster-render.local.conf` overrides and bundles the on-demand C++ CID vision daemon (`cockpit-cid-vision`), Amap OEM lane injector (`cockpit-lane-inject`) & phone QR calibration web UI |
| **`id7_cockpit_plus`** | App | `0.10.1` | **Cockpit+**: alpha-feathered FullView, OEM-style `0x100` Center Small Map + BC cards, GPU speedometer + offset, `0x40` BC cycling, Efficiency & Vehicle Health BC widgets, HUD/BC 3D junction & dual-mode lane guidance, per-widget HUD toggles, driver-profile memory, full CJK font, `zh-CN`/`zh-TW`/`en`, Position Studio & QR calibration |

### Install via MGU Store (Releases Feed)

1. Connect the head unit to Wi-Fi / hotspot and open **MGU Store → Sources**.
2. Add a **Releases** source:
   ```text
   Hyperionism/idrive7-cockpit-plus
   ```
3. Install **`Cockpit+` (`id7_cockpit_plus`)** (auto-resolves `cluster-render`, `waze-on-cluster`, and `cockpit-fullview`) and **`Maps on cluster` (`robertn_waze_cluster`)**.
4. Reboot iDrive once (hold the volume knob for ~30 seconds).

> [!IMPORTANT]
> - **Never uninstall `mgu-store` or `mgu-deploy`.**
> - **Before installing or updating**, if you previously added any other source that provides `cluster-render` or `waze-on-cluster`, please **remove those other sources in MGU Store → Sources and keep only `Hyperionism/idrive7-cockpit-plus`** (among sources carrying those components), then install/update so `cluster-render 2.9.12` and `waze-on-cluster 2.9.14` upgrade cleanly without version conflicts.

### Local Build & Test

```sh
python3 vendor/cauliflowermossgrape-idrive7-apps/kit/tools/build.py --app-root . --stub-sdk id7_cockpit_plus
REQUIRE_DIST=1 node test/run_tests.js
node test/fullview_companion_test.js
npm run bench
```

---

## Credits & License

- Copyright (C) 2026 **Hyperionism (国境线)** — Official repository: [`Hyperionism/idrive7-cockpit-plus`](https://github.com/Hyperionism/idrive7-cockpit-plus)
- Built upon [`chyiz/idrive7-cluster-plus`](https://github.com/chyiz/idrive7-cluster-plus), [`cauliflowermossgrape/idrive7-apps`](https://github.com/cauliflowermossgrape/idrive7-apps), and [`robertnisipeanu/idrive-apps`](https://github.com/robertnisipeanu/idrive-apps).
- `id7_cockpit_plus`, `waze-on-cluster`, `robertn_waze_cluster`: **GPL-3.0-only / GPL-3.0-or-later** (see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE)).
- **Attribution & Anti-Misrepresentation (GPL-3.0 Sections 7(b), 7(c), 7(e) & 5(d))**: For ID7 Cockpit+ and derivative works (retaining upstream licenses as-is), any redistribution, commercial installation, or modified build MUST preserve author attributions (`Hyperionism / 国境线`), legal notices (`LICENSE`/`NOTICE`), and the in-app **Support & About** legal notice, clearly mark modifications, and convey or offer Corresponding Source Code per GPL-3.0 Section 6 without Section 10 restrictions (rights subject to Section 8).
- `cluster-render` client/protocol/kit: **MPL-2.0**; service: **GPL-3.0-or-later**

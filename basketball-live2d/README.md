# 篮球小黄 · Live2D 风格 WebGL 交互网页

将一张静态 3D 黏土/织物风角色插画拆分为 **17 层独立高清透明 PNG 图层**（结合原图精细抠图与 AI 遮挡区域补全），并使用**零构建原生 WebGL 2D 三角网格变形引擎**驱动，让角色在 100% 还原原画质感的前提下，实现流畅的鼠标 2.5D 视线追踪、柔体呼吸、自动眨眼与多热区趣味动作交互。

![Live2D 交互页面实机效果](./assets/preview.png)

---

## 核心特性

- **原画质感无损拆层（17 层透明 PNG）**：保留哑光黏土皮肤、黑色高领针织纹、灰色褶皱西裤与磨砂篮球的光影质感，同时通过 AI 补全被遮挡的底图（篮球/手臂后的毛衣与双背带、手指后的完整圆形篮球、无瞳孔的 3D 绿色眼白与无嘴部面皮），大动作形变不穿帮。
- **自研轻量 WebGL 2D 网格变形引擎（Live2D 同源原理）**：
  - 逐图层细分三角网格，实现伪 3D 球面转头视差、颈部缩入高领毛衣遮挡、胸口/西裤柔体呼吸形变；
  - 基于 **WebGL Stencil Buffer（模板缓冲）** 将左右瞳孔与眼皮精准裁切在绿色眼白内；
  - 预乘 Alpha（Premultiplied Alpha）渲染，杜绝半透明边缘白边或黑边。
- **丰富的鼠标与点击互动**：
  - **视线与身体 2.5D 跟随**：瞳孔、头、躯干、篮球采用不同刚度/阻尼的弹簧物理，呈现自然的二级运动跟随；
  - **摸头 / 轻点头部**：害羞眯眼、嘴角微笑、Q 弹挤压与实时着色器腮红升温；
  - **点击篮球**：双臂蓄力高抛旋转篮球（支持空中连击颠球），眼神全程追随空中篮球；
  - **戳肚子 / 快速甩动鼠标**：吓一跳缩头钻进高领毛衣并抱紧篮球；
  - **点击裤脚**：开心原地小跳，地面柔光投影联动缩放。
- **棚拍画廊风 + 可折叠调试控制台**：
  - 支持一键展开 **2.5D 图层拆解视图（0%–100%）** 与 **WebGL 三角网格线框叠加**；
  - 支持调节追踪灵敏度、Q 弹物理弹性、开关自然呼吸/自动眨眼；
  - 支持逐层控制 17 个透明图层的显隐与悬停高亮。

---

## 17 层独立透明图层清单

![17 层透明图层总览](./assets/layers_sheet.png)

所有图层均存放在 [`layers/`](./layers) 目录，并附带完整画布坐标、尺寸、旋转锚点与裁切关系的 [`layers/manifest.json`](./layers/manifest.json)（可直接导入 Live2D Cubism、Photoshop 或 Spine 进行二次创作）：

| Z-Index | 图层文件 | 部位说明 | 特殊处理 |
| :---: | --- | --- | --- |
| `00` | `00_ground_shadow.png` | 地面棚拍接触阴影 | 随跳跃高度联动缩放与淡出 |
| `01` | `01_foot_left.png` | 左脚（远景橄榄绿脚掌） | 脚踝向上延伸 16px 藏于裤脚内 |
| `02` | `02_foot_right.png` | 右脚（前景橄榄绿脚掌） | 脚踝向上延伸 16px 藏于裤脚内 |
| `03` | `03_pants.png` | 灰色宽松褶皱西裤 | 取自补全底图，完整保留腰头与纽扣 |
| `04` | `04_head.png` | 黄色哑光头部与颈部 | 颈部向下延伸 44px 藏于高领毛衣后 |
| `05` | `05_eye_left_white.png` | 左眼绿色眼白 | 无瞳孔 3D 立体底色，同时作模板裁切遮罩 |
| `06` | `06_eye_right_white.png` | 右眼绿色眼白 | 无瞳孔 3D 立体底色，同时作模板裁切遮罩 |
| `07` | `07_pupil_left.png` | 左眼黑瞳孔 | 模板裁切在左眼白内，实时追踪鼠标 |
| `08` | `08_pupil_right.png` | 右眼黑瞳孔 | 模板裁切在右眼白内，实时追踪鼠标 |
| `09` | `09_eyelid_left.png` | 左眼哑光眼皮 | 拟合周围皮肤光照梯度，支持眨眼与弯月眯眼 |
| `10` | `10_eyelid_right.png` | 右眼哑光眼皮 | 拟合周围皮肤光照梯度，支持眨眼与弯月眯眼 |
| `11` | `11_mouth.png` | 嘴部表情线条 | 保留立体唇影，网格支持微笑弯曲与惊讶微张 |
| `12` | `12_torso.png` | 黑色高领毛衣与双背带 | AI 完整补全篮球与手臂遮挡区，领口自然遮挡颈部 |
| `13` | `13_arm_left_sleeve.png` | 左臂黑色针织衣袖 | 位于篮球后方，向内补全防移位穿帮 |
| `14` | `14_basketball.png` | 完整磨砂橙色篮球 | 去除双手手指遮挡并补全为完整圆形 |
| `15` | `15_hand_left.png` | 左手前景手指 | 位于篮球左侧前景，握持感与原图一致 |
| `16` | `16_arm_right.png` | 右臂前景衣袖与右手 | 肩部软羽化与黑毛衣无缝衔接 |

---

## 目录结构

```text
basketball-live2d/
├── standalone.html          # 单文件离线版（双击直接打开，零依赖）
├── index.html               # 多文件开发版入口
├── styles.css               # 棚拍画廊样式与玻璃拟态调试面板
├── source_original.jpg      # 原始角色插画
├── assets/
│   ├── preview.png          # 网页运行效果截图
│   └── layers_sheet.png     # 17 层透明图层棋盘格总览图
├── layers/                  # 17 张高清独立透明 PNG + manifest.json
├── src/
│   ├── main.js              # 主循环、热区事件与控制台交互
│   ├── webgl-mesh.js        # 自研 WebGL 2D 网格渲染器与模板遮罩
│   ├── rig-physics.js       # 弹簧阻尼物理引擎与动作状态机
│   └── deformers.js         # 逐图层 Live2D 顶点变形器
└── tools/
    ├── extract_layers.py    # 像素对齐与 17 层透明 PNG 提取脚本
    └── build_standalone.py  # 一键打包 standalone.html 脚本
```

---

## 快速运行

### 方式一：单文件离线直接打开（推荐）
无需任何构建工具或本地服务器，直接用浏览器（Chrome / Safari / Edge）双击打开 [`standalone.html`](./standalone.html) 即可体验。

> 如果修改了 `src/` 代码或替换了 `layers/` 图层，可在 `basketball-live2d` 目录下运行以下命令重新打包单文件版：
> ```bash
> python3 tools/build_standalone.py
> ```

### 方式二：多文件开发模式
由于浏览器安全策略限制 `file://` 直接加载 ES Modules 与外部 WebGL 纹理，可在 `basketball-live2d` 目录下启动任意静态服务器：

```bash
python3 -m http.server 8765
```

然后在浏览器访问 `http://127.0.0.1:8765/`。

---

## 生成本项目的 Prompt 记录

本项目通过 **需求访谈（`/grill-me`）→ 混合拆层（AI 遮挡补全 + Python 像素抠图）→ WebGL 引擎开发 → 单文件离线打包** 的 Agentic 工作流完成，完整提示词如下：

### 1. 初始用户 Prompt（附带原画 `source_original.jpg`）

```text
/grill-me 帮我用这张角色插画拆分成独立图层，然后开发一个live2D风格的交互网页，让角色能跟着鼠标换动作，尽可能还原图片的质感。
```

### 2. `/grill-me` 需求访谈确定的设计规格

在正式编码前，Agent 通过 6 轮单选访谈逐层收敛了技术方案：

1. **图层拆分与质感还原方案**：混合管线 —— 原图精细抠图 + AI 补全被遮挡区域（篮球后的毛衣与背带、眼白底色、手指后的篮球），100% 保留原图 3D 黏土/织物质感且大动作不穿帮。
2. **拆层粒度**：标准 Live2D 精细拆层（最终精拆 17 层：头/颈、左右眼白、左右瞳孔、左右眼皮、嘴部、躯干毛衣+背带、左臂袖、完整篮球、左手前景、右臂+右手、西裤、左右脚、地面阴影）。
3. **鼠标与动作交互**：连续 2.5D 跟随（眼珠/头/身体/篮球带物理阻尼平滑追随 + 自然呼吸与自动眨眼）+ 热区触发趣味动作（摸头眯眼压扁、点击篮球抛球、戳肚子缩头护球、点裤脚跳跃、快速晃动鼠标弹性滞后）。
4. **网页渲染技术**：自研轻量 WebGL 2D 网格变形引擎（Live2D 同源三角网格 UV 变形，60fps 丝滑渲染且质感零损耗）。
5. **页面视觉与控件**：棚拍纯白/柔灰画廊风 + 右侧可折叠调试控制台（支持一键拆层展开、网格线框查看、手动触发动作、物理参数滑块与图层显隐清单）。
6. **交付结构**：零构建静态 Web 项目（原生 ES Modules + WebGL）+ 独立高清透明 PNG 图层包 + 后续追加的单文件离线静态页 `standalone.html`。

### 3. 遮挡区域 AI 补全 Prompt（并行生成的 3 张高清底图）

为了保证大动作时不穿帮且光影材质 100% 一致，拆层阶段并行使用了 3 组局部编辑 Prompt 生成 `864×1152` 补全底图，再通过 Python 做像素级配准与抠图：

- **躯干去球去臂补全（Torso Inpainting）**：
  > Keep the EXACT same framing, camera angle, lighting, pure white background, yellow head, grey pleated trousers, and olive-green feet in the exact same pixel positions. Completely remove the orange basketball and both arms (both black sleeves and both olive-green hands). Seamlessly reconstruct the occluded black knitted turtleneck sweater torso/chest/belly, both grey fabric suspenders with their silver rectangular buckles and metal trouser clips, and the grey pleated trousers waistband underneath. Match the exact matte 3D clay/knit texture and soft diffused studio lighting.

- **篮球去手指补全（Basketball Inpainting）**：
  > Keep the EXACT same framing, scale, lighting, and the exact same orange basketball in the EXACT same position and size. Completely remove the character's olive-green left and right hands/fingers gripping the basketball so that the full, clean, perfectly round orange basketball is completely unobstructed in place. Seamlessly continue the basketball's matte orange rubber texture, soft 3D shading, and black curved seam lines.

- **干净眼白与无嘴面皮补全（Face & Sclera Inpainting）**：
  > Keep the ENTIRE image, framing, scale, pose, body, clothing, basketball, lighting, and matte 3D texture 100% identical EXCEPT two precise removals on the yellow head: (1) Remove the dark black pupils from both green eyes, filling those regions smoothly with the exact same 3D-shaded matte sage-green eyeball surface; (2) Remove the thin dark horizontal mouth line, filling it seamlessly with the exact surrounding matte yellow-orange clay skin texture.

### 4. 追加离线单文件化 Prompt

```text
可以改成纯静态html页面？
```

# LargeModelExamples

大模型与 Agentic AI 实战项目案例集 —— 记录真实需求从 Prompt 构思、交互式需求拆解到端到端落地交付的完整过程。

## 项目目录

| 项目 | 简介 | 技术栈 | 在线/离线体验 |
| --- | --- | --- | --- |
| [basketball-live2d](./basketball-live2d) | **篮球小黄 · Live2D 风格交互网页**：将单张 3D 黏土风插画拆分为 17 层独立高清透明 PNG（含 AI 遮挡补全），并基于自研 WebGL 2D 网格变形引擎实现鼠标视线追踪、抛球/摸头/缩头/跳跃互动与 2.5D 图层拆解视图。 | 原生 WebGL、ES Modules、Python (PIL/NumPy)、AI 图像局部补全 | 双击打开 [`basketball-live2d/standalone.html`](./basketball-live2d/standalone.html) 即可离线体验 |

### 效果预览 · `basketball-live2d`

![篮球小黄 Live2D 交互网页预览](./basketball-live2d/assets/preview.png)

> 每个子项目目录下的 `README.md` 均完整记录了**生成该项目的原始 Prompt、需求拆解对话与实现细节**，方便复用与二次创作。

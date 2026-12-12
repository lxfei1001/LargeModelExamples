import { WebGLLive2DRenderer } from "./webgl-mesh.js";
import { CharacterRigController } from "./rig-physics.js";
import { applyAllDeformers } from "./deformers.js";

// Subdivision density per layer (denser meshes for soft-body head, torso, pants, arms)
const MESH_DENSITY = {
  "00_ground_shadow": [4, 4],
  "01_foot_left": [8, 6],
  "02_foot_right": [8, 6],
  "03_pants": [18, 20],
  "04_head": [18, 18],
  "05_eye_left_white": [10, 10],
  "06_eye_right_white": [12, 12],
  "07_pupil_left": [8, 8],
  "08_pupil_right": [10, 10],
  "09_eyelid_left": [10, 10],
  "10_eyelid_right": [12, 12],
  "11_mouth": [14, 8],
  "12_torso": [20, 18],
  "13_arm_left_sleeve": [10, 14],
  "14_basketball": [14, 14],
  "15_hand_left": [8, 10],
  "16_arm_right": [16, 16],
};

const FRIENDLY_NAMES = {
  "00_ground_shadow": "地面投影",
  "01_foot_left": "左脚（远景）",
  "02_foot_right": "右脚（前景）",
  "03_pants": "灰色褶皱西裤",
  "04_head": "黄色头部与颈部",
  "05_eye_left_white": "左眼白",
  "06_eye_right_white": "右眼白",
  "07_pupil_left": "左瞳孔",
  "08_pupil_right": "右瞳孔",
  "09_eyelid_left": "左眼皮",
  "10_eyelid_right": "右眼皮",
  "11_mouth": "嘴部表情",
  "12_torso": "黑毛衣与双背带",
  "13_arm_left_sleeve": "左臂衣袖",
  "14_basketball": "完整磨砂篮球",
  "15_hand_left": "左手前景手指",
  "16_arm_right": "右臂与右手",
};

const STATUS_LABELS = {
  toss: "🏀 抛球炫技中",
  pet: "💛 摸头贴贴 · 害羞眯眼",
  startle: "🫣 吓一跳 · 缩头护球",
  hop: "✨ 开心原地跳跃",
};

const ZONE_HINTS = {
  head: "轻摸或点击头部 → 害羞眯眼",
  basketball: "点击篮球 → 抛球 / 连击颠球",
  torso: "戳肚子 → 缩头抱紧篮球",
  lower_body: "点击裤脚 → 开心小跳",
};

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${src}`));
    img.src = src;
  });
}

async function init() {
  const canvas = document.getElementById("live2d-canvas");
  const fxLayer = document.getElementById("fx-layer");
  const statusPill = document.getElementById("status-pill");
  const loadingVeil = document.getElementById("loading-veil");
  const loadingText = document.getElementById("loading-text");
  const layerBadge = document.getElementById("layer-count-badge");

  // 1. Load layer manifest
  const manifestRes = await fetch("layers/manifest.json");
  const manifest = await manifestRes.json();
  layerBadge.textContent = `${manifest.layers.length} LAYERS`;

  // 2. Load all independent transparent PNG layers in parallel
  let loadedCount = 0;
  const images = await Promise.all(
    manifest.layers.map(async (layer) => {
      const img = await loadImage(layer.file);
      loadedCount++;
      loadingText.textContent = `正在加载独立图层 (${loadedCount}/${manifest.layers.length})...`;
      return img;
    })
  );

  // 3. Init WebGL 2D mesh renderer & physics controller
  const renderer = new WebGLLive2DRenderer(canvas, manifest);
  manifest.layers.forEach((layerMeta, idx) => {
    const [cols, rows] = MESH_DENSITY[layerMeta.id] || [12, 12];
    renderer.addMesh(layerMeta, images[idx], cols, rows);
  });

  const rig = new CharacterRigController(manifest);

  // UI state
  let showWireframe = false;
  let explodeTarget = 0;
  let highlightedLayerId = null;

  function resize() {
    renderer.resize(window.innerWidth, window.innerHeight);
  }
  resize();
  window.addEventListener("resize", resize);

  // Spawn subtle click ripple feedback
  function spawnRipple(clientX, clientY) {
    const el = document.createElement("div");
    el.className = "click-ripple";
    el.style.left = `${clientX}px`;
    el.style.top = `${clientY}px`;
    fxLayer.appendChild(el);
    setTimeout(() => el.remove(), 560);
  }

  // Pointer interactions (works seamlessly for both mouse & touch)
  window.addEventListener("pointermove", (e) => {
    // Ignore pointer hits when interacting directly with console panel
    const onPanel = e.target.closest && e.target.closest(".console-panel");
    const pt = renderer.screenToCanonical(e.clientX, e.clientY);
    rig.onPointerMove(pt.x, pt.y, !onPanel);
    if (!onPanel) {
      canvas.style.cursor = rig.hoveredZone ? "pointer" : "default";
    }
  });

  window.addEventListener("pointerleave", () => {
    rig.onPointerLeave();
  });

  canvas.addEventListener("pointerdown", (e) => {
    const pt = renderer.screenToCanonical(e.clientX, e.clientY);
    rig.onPointerMove(pt.x, pt.y, true);
    const zone = rig.onPointerDown(pt.x, pt.y);
    if (zone) {
      spawnRipple(e.clientX, e.clientY);
    }
  });

  window.addEventListener("pointerup", () => {
    rig.onPointerUp();
  });

  // Wire up Collapsible Studio Console
  const panel = document.getElementById("console-panel");
  const consoleToggle = document.getElementById("console-toggle");
  const panelClose = document.getElementById("panel-close");

  function setPanelOpen(open) {
    panel.classList.toggle("collapsed", !open);
    consoleToggle.classList.toggle("hidden", open);
    consoleToggle.setAttribute("aria-expanded", String(open));
  }
  // Start collapsed on small screens, open on desktop so user immediately sees layer tools
  setPanelOpen(window.innerWidth >= 960);
  consoleToggle.addEventListener("click", () => setPanelOpen(true));
  panelClose.addEventListener("click", () => setPanelOpen(false));

  // Action buttons
  document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      rig.triggerAction(btn.dataset.action);
    });
  });

  // View & Mesh controls
  const explodeSlider = document.getElementById("explode-slider");
  const explodeVal = document.getElementById("explode-val");
  const explodeToggle = document.getElementById("explode-toggle");
  const wireframeToggle = document.getElementById("wireframe-toggle");
  const breathToggle = document.getElementById("breath-toggle");
  const blinkToggle = document.getElementById("blink-toggle");

  function updateExplodeUI(v01) {
    explodeTarget = v01;
    const pct = Math.round(v01 * 100);
    explodeSlider.value = String(pct);
    explodeVal.textContent = `${pct}%`;
    explodeToggle.checked = pct > 50;
  }

  explodeSlider.addEventListener("input", () => {
    updateExplodeUI(Number(explodeSlider.value) / 100);
  });
  explodeToggle.addEventListener("change", () => {
    updateExplodeUI(explodeToggle.checked ? 1 : 0);
  });
  wireframeToggle.addEventListener("change", () => {
    showWireframe = wireframeToggle.checked;
  });
  breathToggle.addEventListener("change", () => {
    rig.autoBreath = breathToggle.checked;
  });
  blinkToggle.addEventListener("change", () => {
    rig.autoBlink = blinkToggle.checked;
  });

  // Physics sliders
  const sensSlider = document.getElementById("sensitivity-slider");
  const sensVal = document.getElementById("sensitivity-val");
  const elasSlider = document.getElementById("elasticity-slider");
  const elasVal = document.getElementById("elasticity-val");

  sensSlider.addEventListener("input", () => {
    rig.sensitivity = Number(sensSlider.value) / 100;
    sensVal.textContent = `${rig.sensitivity.toFixed(1)}×`;
  });
  elasSlider.addEventListener("input", () => {
    rig.elasticity = Number(elasSlider.value) / 100;
    elasVal.textContent = `${rig.elasticity.toFixed(1)}×`;
  });

  // Build 17-Layer Inspector List (topmost layer first, like Photoshop / Live2D Cubism)
  const layerListEl = document.getElementById("layer-list");
  const layerRows = [];
  const eyeOpenSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>`;
  const eyeOffSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.2 0-10-7-10-7a18.45 18.45 0 0 1 5.06-5.94"/><path d="M1 1l22 22"/></svg>`;

  [...manifest.layers].reverse().forEach((meta) => {
    const mesh = renderer.meshMap.get(meta.id);
    const row = document.createElement("div");
    row.className = "layer-item";
    row.innerHTML = `
      <div class="layer-thumb"><img src="${meta.file}" alt="${meta.id}" loading="lazy" /></div>
      <div class="layer-meta">
        <div class="layer-name">${String(meta.zIndex).padStart(2, "0")} · ${FRIENDLY_NAMES[meta.id] || meta.id}</div>
        <div class="layer-desc">${meta.width}×${meta.height}px</div>
      </div>
      <button class="layer-eye" type="button" title="显示/隐藏此图层">${eyeOpenSvg}</button>
    `;
    const eyeBtn = row.querySelector(".layer-eye");

    function syncRow() {
      row.classList.toggle("muted", !mesh.userVisible);
      eyeBtn.innerHTML = mesh.userVisible ? eyeOpenSvg : eyeOffSvg;
    }

    row.addEventListener("click", () => {
      mesh.userVisible = !mesh.userVisible;
      syncRow();
    });
    row.addEventListener("pointerenter", () => {
      highlightedLayerId = meta.id;
    });
    row.addEventListener("pointerleave", () => {
      if (highlightedLayerId === meta.id) highlightedLayerId = null;
    });

    layerListEl.appendChild(row);
    layerRows.push({ mesh, syncRow });
  });

  document.getElementById("reset-layers-btn").addEventListener("click", () => {
    layerRows.forEach(({ mesh, syncRow }) => {
      mesh.userVisible = true;
      syncRow();
    });
  });

  // Hide loading veil smoothly
  loadingVeil.classList.add("done");

  // 4. Main 60fps Live2D Animation Loop
  let lastTs = performance.now();
  function tick(ts) {
    const dt = (ts - lastTs) / 1000;
    lastTs = ts;

    const state = rig.update(dt, explodeTarget);
    applyAllDeformers(renderer, state);

    // Apply subtle highlight when hovering a layer in the inspector panel
    for (const mesh of renderer.meshes) {
      const targetHl = highlightedLayerId === mesh.id ? 0.55 : 0.0;
      mesh.highlight += (targetHl - mesh.highlight) * 0.22;
    }

    renderer.render({
      showWireframe,
      explodeAmount: state.explode,
    });

    // Update subtle status pill
    if (state.explode > 0.12) {
      statusPill.textContent = `图层拆解预览 · ${Math.round(state.explode * 100)}%`;
      statusPill.classList.add("active");
    } else if (state.actionName !== "idle") {
      statusPill.textContent = STATUS_LABELS[state.actionName] || "动作互动中";
      statusPill.classList.add("active");
    } else if (rig.petEnergy > 0.25) {
      statusPill.textContent = "💛 摸头好舒服...";
      statusPill.classList.add("active");
    } else if (state.hoveredZone && ZONE_HINTS[state.hoveredZone]) {
      statusPill.textContent = ZONE_HINTS[state.hoveredZone];
      statusPill.classList.remove("active");
    } else {
      statusPill.textContent = "视线追踪中 · 移动鼠标互动";
      statusPill.classList.remove("active");
    }

    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
}

init().catch((err) => {
  console.error(err);
  const el = document.getElementById("loading-text");
  if (el) el.textContent = "加载失败：" + err.message;
});

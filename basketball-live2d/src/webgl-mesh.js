/**
 * Lightweight Live2D-style WebGL 2D Mesh Deformation Renderer
 * - Subdivided triangle meshes per layer for smooth non-rigid UV warping
 * - Premultiplied alpha blending (zero halo / crisp 3D clay & knit edges)
 * - WebGL stencil-buffer clipping masks (for pupils & eyelids inside green sclera)
 * - Real-time wireframe overlay & exploded layer view support
 * - Subtle cheek-blush subsurface warmth uniform for interactive petting
 */

const VERT_SRC = `
  attribute vec2 aPos;
  attribute vec2 aUv;
  uniform vec2 uResolution;
  uniform vec2 uStageScale;
  uniform vec2 uStageOffset;
  varying vec2 vUv;
  void main() {
    vUv = aUv;
    vec2 screenPx = aPos * uStageScale + uStageOffset;
    vec2 clip = (screenPx / uResolution) * 2.0 - 1.0;
    gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  }
`;

const FRAG_SRC = `
  precision mediump float;
  varying vec2 vUv;
  uniform sampler2D uTex;
  uniform float uOpacity;
  uniform float uBlushBoost;
  uniform vec2 uBlushCenter;
  uniform float uHighlight;
  void main() {
    vec4 c = texture2D(uTex, vUv);
    if (c.a < 0.004) discard;
    // Un-premultiply momentarily only when applying cheek blush glow
    if (uBlushBoost > 0.001) {
      vec3 rgb = c.rgb / max(c.a, 0.001);
      vec2 d = (vUv - uBlushCenter) * vec2(1.0, 1.25);
      float r2 = dot(d, d);
      float glow = exp(-r2 * 42.0) * uBlushBoost * 0.42;
      vec3 blushColor = vec3(1.0, 0.36, 0.24);
      rgb = mix(rgb, blushColor, clamp(glow, 0.0, 0.55));
      c.rgb = rgb * c.a;
    }
    if (uHighlight > 0.001) {
      c.rgb += vec3(0.18, 0.45, 0.95) * uHighlight * c.a;
    }
    gl_FragColor = c * uOpacity;
  }
`;

const MASK_FRAG_SRC = `
  precision mediump float;
  varying vec2 vUv;
  uniform sampler2D uTex;
  void main() {
    vec4 c = texture2D(uTex, vUv);
    if (c.a < 0.22) discard;
    gl_FragColor = vec4(1.0);
  }
`;

const WIRE_VERT_SRC = `
  attribute vec2 aPos;
  uniform vec2 uResolution;
  uniform vec2 uStageScale;
  uniform vec2 uStageOffset;
  void main() {
    vec2 screenPx = aPos * uStageScale + uStageOffset;
    vec2 clip = (screenPx / uResolution) * 2.0 - 1.0;
    gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  }
`;

const WIRE_FRAG_SRC = `
  precision mediump float;
  uniform vec4 uColor;
  void main() {
    gl_FragColor = uColor;
  }
`;

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error("Shader compile error: " + gl.getShaderInfoLog(s));
  }
  return s;
}

function createProgram(gl, vSrc, fSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, compileShader(gl, gl.VERTEX_SHADER, vSrc));
  gl.attachShader(p, compileShader(gl, gl.FRAGMENT_SHADER, fSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error("Program link error: " + gl.getProgramInfoLog(p));
  }
  return p;
}

export class DeformableMesh {
  constructor(gl, layerMeta, image, cols = 14, rows = 14) {
    this.gl = gl;
    this.meta = layerMeta;
    this.id = layerMeta.id;
    this.cols = cols;
    this.rows = rows;
    this.visible = layerMeta.defaultVisible !== false;
    this.userVisible = true;
    this.opacity = 1.0;
    this.blushBoost = 0.0;
    this.highlight = 0.0;

    // Upload crisp premultiplied WebGL texture
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);

    const numVerts = (cols + 1) * (rows + 1);
    this.restPositions = new Float32Array(numVerts * 2);
    this.positions = new Float32Array(numVerts * 2);
    this.uvs = new Float32Array(numVerts * 2);

    let vi = 0;
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      const py = layerMeta.y + v * layerMeta.height;
      for (let c = 0; c <= cols; c++) {
        const u = c / cols;
        const px = layerMeta.x + u * layerMeta.width;
        this.restPositions[vi] = px;
        this.restPositions[vi + 1] = py;
        this.positions[vi] = px;
        this.positions[vi + 1] = py;
        this.uvs[vi] = u;
        this.uvs[vi + 1] = v;
        vi += 2;
      }
    }

    // Triangle indices
    const triIndices = [];
    const wireIndices = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i0 = r * (cols + 1) + c;
        const i1 = i0 + 1;
        const i2 = i0 + (cols + 1);
        const i3 = i2 + 1;
        triIndices.push(i0, i1, i2, i1, i3, i2);
        wireIndices.push(i0, i1, i0, i2, i1, i2);
        if (c === cols - 1) wireIndices.push(i1, i3);
        if (r === rows - 1) wireIndices.push(i2, i3);
      }
    }
    this.triCount = triIndices.length;
    this.wireCount = wireIndices.length;

    this.posBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.positions, gl.DYNAMIC_DRAW);

    this.uvBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.uvs, gl.STATIC_DRAW);

    this.triBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.triBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(triIndices), gl.STATIC_DRAW);

    this.wireBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.wireBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(wireIndices), gl.STATIC_DRAW);
  }

  uploadPositions() {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.positions);
  }
}

export class WebGLLive2DRenderer {
  constructor(canvas, manifest) {
    this.canvas = canvas;
    this.manifest = manifest;
    this.gl = canvas.getContext("webgl", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      stencil: true,
      preserveDrawingBuffer: true,
    });
    if (!this.gl) {
      throw new Error("WebGL is not supported in this browser.");
    }

    const gl = this.gl;
    this.texProg = createProgram(gl, VERT_SRC, FRAG_SRC);
    this.maskProg = createProgram(gl, VERT_SRC, MASK_FRAG_SRC);
    this.wireProg = createProgram(gl, WIRE_VERT_SRC, WIRE_FRAG_SRC);

    this.texLoc = {
      aPos: gl.getAttribLocation(this.texProg, "aPos"),
      aUv: gl.getAttribLocation(this.texProg, "aUv"),
      uResolution: gl.getUniformLocation(this.texProg, "uResolution"),
      uStageScale: gl.getUniformLocation(this.texProg, "uStageScale"),
      uStageOffset: gl.getUniformLocation(this.texProg, "uStageOffset"),
      uTex: gl.getUniformLocation(this.texProg, "uTex"),
      uOpacity: gl.getUniformLocation(this.texProg, "uOpacity"),
      uBlushBoost: gl.getUniformLocation(this.texProg, "uBlushBoost"),
      uBlushCenter: gl.getUniformLocation(this.texProg, "uBlushCenter"),
      uHighlight: gl.getUniformLocation(this.texProg, "uHighlight"),
    };

    this.maskLoc = {
      aPos: gl.getAttribLocation(this.maskProg, "aPos"),
      aUv: gl.getAttribLocation(this.maskProg, "aUv"),
      uResolution: gl.getUniformLocation(this.maskProg, "uResolution"),
      uStageScale: gl.getUniformLocation(this.maskProg, "uStageScale"),
      uStageOffset: gl.getUniformLocation(this.maskProg, "uStageOffset"),
      uTex: gl.getUniformLocation(this.maskProg, "uTex"),
    };

    this.wireLoc = {
      aPos: gl.getAttribLocation(this.wireProg, "aPos"),
      uResolution: gl.getUniformLocation(this.wireProg, "uResolution"),
      uStageScale: gl.getUniformLocation(this.wireProg, "uStageScale"),
      uStageOffset: gl.getUniformLocation(this.wireProg, "uStageOffset"),
      uColor: gl.getUniformLocation(this.wireProg, "uColor"),
    };

    this.meshes = [];
    this.meshMap = new Map();
    this.stageScale = [1, 1];
    this.stageOffset = [0, 0];
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
  }

  addMesh(layerMeta, image, cols, rows) {
    const mesh = new DeformableMesh(this.gl, layerMeta, image, cols, rows);
    this.meshes.push(mesh);
    this.meshMap.set(layerMeta.id, mesh);
    return mesh;
  }

  resize(cssWidth, cssHeight) {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(cssWidth * this.dpr);
    this.canvas.height = Math.round(cssHeight * this.dpr);
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);

    // Fit characterBounds nicely centered with generous studio gallery breathing room
    const b = this.manifest.characterBounds;
    const padX = 110;
    const padY = 95;
    const availW = Math.max(100, this.canvas.width - padX * this.dpr);
    const availH = Math.max(100, this.canvas.height - padY * this.dpr);
    const scale = Math.min(availW / b.width, availH / b.height);
    const charCenterX = b.x + b.width * 0.5;
    const charCenterY = b.y + b.height * 0.505;

    this.stageScale = [scale, scale];
    this.stageOffset = [
      this.canvas.width * 0.5 - charCenterX * scale,
      this.canvas.height * 0.515 - charCenterY * scale,
    ];
  }

  screenToCanonical(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const px = (clientX - rect.left) * this.dpr;
    const py = (clientY - rect.top) * this.dpr;
    return {
      x: (px - this.stageOffset[0]) / this.stageScale[0],
      y: (py - this.stageOffset[1]) / this.stageScale[1],
    };
  }

  _drawMaskToStencil(maskMesh) {
    const gl = this.gl;
    gl.enable(gl.STENCIL_TEST);
    gl.clearStencil(0);
    gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.ALWAYS, 1, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);

    gl.useProgram(this.maskProg);
    gl.uniform2f(this.maskLoc.uResolution, this.canvas.width, this.canvas.height);
    gl.uniform2fv(this.maskLoc.uStageScale, this.stageScale);
    gl.uniform2fv(this.maskLoc.uStageOffset, this.stageOffset);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, maskMesh.texture);
    gl.uniform1i(this.maskLoc.uTex, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, maskMesh.posBuffer);
    gl.enableVertexAttribArray(this.maskLoc.aPos);
    gl.vertexAttribPointer(this.maskLoc.aPos, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, maskMesh.uvBuffer);
    gl.enableVertexAttribArray(this.maskLoc.aUv);
    gl.vertexAttribPointer(this.maskLoc.aUv, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, maskMesh.triBuffer);
    gl.drawElements(gl.TRIANGLES, maskMesh.triCount, gl.UNSIGNED_SHORT, 0);

    gl.colorMask(true, true, true, true);
    gl.stencilFunc(gl.EQUAL, 1, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
  }

  render(options = {}) {
    const { showWireframe = false, explodeAmount = 0 } = options;
    const gl = this.gl;

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    for (const mesh of this.meshes) {
      if (!mesh.userVisible || !mesh.visible || mesh.opacity <= 0.002) continue;

      // Apply stencil clipping mask for pupils & eyelids (disabled when exploded so user can inspect them cleanly!)
      const clipId = mesh.meta.clipTo;
      let usingStencil = false;
      if (clipId && explodeAmount < 0.08) {
        const maskMesh = this.meshMap.get(clipId);
        if (maskMesh && maskMesh.userVisible) {
          this._drawMaskToStencil(maskMesh);
          usingStencil = true;
        }
      }

      gl.useProgram(this.texProg);
      gl.uniform2f(this.texLoc.uResolution, this.canvas.width, this.canvas.height);
      gl.uniform2fv(this.texLoc.uStageScale, this.stageScale);
      gl.uniform2fv(this.texLoc.uStageOffset, this.stageOffset);
      gl.uniform1f(this.texLoc.uOpacity, mesh.opacity);
      gl.uniform1f(this.texLoc.uBlushBoost, mesh.blushBoost);
      // Cheek blush center in 04_head UV space (approx pixel 352, 162 inside bbox 259,54 284x280)
      gl.uniform2f(this.texLoc.uBlushCenter, 0.34, 0.39);
      gl.uniform1f(this.texLoc.uHighlight, mesh.highlight);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, mesh.texture);
      gl.uniform1i(this.texLoc.uTex, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuffer);
      gl.enableVertexAttribArray(this.texLoc.aPos);
      gl.vertexAttribPointer(this.texLoc.aPos, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.uvBuffer);
      gl.enableVertexAttribArray(this.texLoc.aUv);
      gl.vertexAttribPointer(this.texLoc.aUv, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.triBuffer);
      gl.drawElements(gl.TRIANGLES, mesh.triCount, gl.UNSIGNED_SHORT, 0);

      if (usingStencil) {
        gl.disable(gl.STENCIL_TEST);
      }
    }

    // Optional Live2D Mesh Wireframe Overlay
    if (showWireframe) {
      gl.useProgram(this.wireProg);
      gl.uniform2f(this.wireLoc.uResolution, this.canvas.width, this.canvas.height);
      gl.uniform2fv(this.wireLoc.uStageScale, this.stageScale);
      gl.uniform2fv(this.wireLoc.uStageOffset, this.stageOffset);

      for (const mesh of this.meshes) {
        if (!mesh.userVisible || !mesh.visible || mesh.opacity <= 0.05) continue;
        const isHot = mesh.highlight > 0.05;
        if (isHot) {
          gl.uniform4f(this.wireLoc.uColor, 0.96, 0.45, 0.12, 0.85);
        } else {
          gl.uniform4f(this.wireLoc.uColor, 0.14, 0.62, 0.88, 0.36);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuffer);
        gl.enableVertexAttribArray(this.wireLoc.aPos);
        gl.vertexAttribPointer(this.wireLoc.aPos, 2, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.wireBuffer);
        gl.drawElements(gl.LINES, mesh.wireCount, gl.UNSIGNED_SHORT, 0);
      }
    }
  }
}

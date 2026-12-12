/**
 * Live2D-style Per-Layer Triangle Mesh Deformers
 * Computes smooth non-rigid vertex coordinates in canonical 864x1152 space:
 * - Pseudo-3D spherical head turn & facial parallax
 * - Cozy turtleneck neck tuck occlusion
 * - Soft-body knit sweater breathing & pleated pants sway (anchored at feet)
 * - Two-handed basketball grip kinematics & airborne spin toss
 * - Stencil-clipped pupil gaze tracking & curved eyelid blink/happy-squint
 * - Mouth smile / surprised 'o' warp
 * - 2.5D Exploded Layer Inspector offset
 */

function rotateAround(x, y, px, py, rad) {
  const dx = x - px;
  const dy = y - py;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [px + dx * c - dy * s, py + dx * s + dy * c];
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function applyAllDeformers(renderer, state) {
  // Global character ground anchor & squash/stretch
  const groundY = 1090;
  const rootPivotX = 415;
  const rootPivotY = 1045;

  // Squash & stretch volume conservation
  const sq = clamp(state.squash, -0.45, 0.7);
  const scaleY = 1.0 - sq * 0.11;
  const scaleX = 1.0 + sq * 0.085;
  const hopY = state.hopY;

  // Torso & hip shared kinematics
  const breath = state.breath;
  const torsoShiftX = state.bodyX * 16.0;
  const torsoShiftY = state.bodyY * 9.0 - breath * 4.2 + hopY;
  const torsoRot = state.bodyLean * 0.055; // radians

  // Head kinematics (child of torso + independent turn/nod/roll + neck tuck)
  const neckPivotX = 400;
  const neckPivotY = 248;
  const headShiftX = torsoShiftX + state.headX * 18.0;
  const headShiftY = torsoShiftY + state.headY * 12.0 + state.neckTuck * 30.0 - breath * 2.6;
  const headRot = torsoRot * 0.7 + state.headRoll * 0.13;
  const headSquashY = 1.0 - Math.max(0, state.squash) * 0.07 - state.neckTuck * 0.04;
  const headSquashX = 1.0 + Math.max(0, state.squash) * 0.055 + state.neckTuck * 0.03;

  // Basketball kinematics (held in front of torso, or tossed into the air!)
  const ballBaseX = 264;
  const ballBaseY = 539;
  const ballShiftX = torsoShiftX * 1.15 + state.ballLagX * 17.0 + state.armSqueeze * 18.0;
  const ballShiftY =
    torsoShiftY * 1.05 +
    state.ballLagY * 12.0 -
    state.armLift * 24.0 +
    state.ballAirY;
  const ballRot = torsoRot * 0.6 + state.ballRot;

  // Helper to apply global root squash + hop + exploded layer view
  const totalLayers = renderer.meshes.length;
  function applyExplodeAndRoot(x, y, zIdx, skipGroundSquash = false) {
    let rx = x;
    let ry = y;
    if (!skipGroundSquash) {
      rx = rootPivotX + (rx - rootPivotX) * scaleX;
      ry = rootPivotY + (ry - rootPivotY) * scaleY;
    }
    // 2.5D Exploded Layer Inspector: smoothly fan layers apart diagonally so user sees every split PNG!
    if (state.explode > 0.001) {
      const e = state.explode;
      const norm = (zIdx - (totalLayers - 1) * 0.5) / ((totalLayers - 1) * 0.5); // -1..+1
      // Compact scale slightly so all exploded layers fit comfortably in viewport
      const cx = 425;
      const cy = 575;
      const shrink = 1.0 - 0.24 * e;
      rx = cx + (rx - cx) * shrink + norm * 235 * e;
      ry = cy + (ry - cy) * shrink - norm * 52 * e;
    }
    return [rx, ry];
  }

  // Helper: transform a head-space point with pseudo-3D spherical turn + head roll + torso anchor
  function transformHeadPoint(rx, ry, depthWeight = 1.0) {
    // Head center in canonical space
    const hcx = 372;
    const hcy = 148;
    // Normalized coordinates on head sphere
    const nx = (rx - hcx) / 135;
    const ny = (ry - hcy) / 115;
    const r2 = clamp(nx * nx + ny * ny, 0, 1.4);
    const domeZ = Math.sqrt(Math.max(0.05, 1.0 - Math.min(0.95, r2)));

    // Pseudo-3D spherical turn: center/front features travel further than outer silhouette!
    const p3dX = state.headX * 17.5 * (0.42 + 0.68 * domeZ) * depthWeight;
    const p3dY = state.headY * 12.5 * (0.42 + 0.68 * domeZ) * depthWeight;
    // Subtle perspective foreshortening horizontally on turning edge
    const foreshorten = 1.0 - Math.abs(state.headX) * 0.045 * (1.0 - domeZ);

    let x = hcx + (rx - hcx) * foreshorten * headSquashX + p3dX;
    let y = hcy + (ry - hcy) * headSquashY + p3dY;

    // Taper displacement smoothly near bottom of extended neck so it stays anchored inside turtleneck
    const neckPin = clamp((285 - ry) / 70, 0.25, 1.0);
    x = rx + (x - rx) * neckPin;
    y = ry + (y - ry) * neckPin;

    // Rotate around neck pivot
    [x, y] = rotateAround(x, y, neckPivotX, neckPivotY, headRot);
    x += headShiftX - state.headX * 10.0; // avoid double-counting base shift
    y += headShiftY - state.headY * 6.0;
    return [x, y];
  }

  for (const mesh of renderer.meshes) {
    const id = mesh.id;
    const rest = mesh.restPositions;
    const pos = mesh.positions;
    const zIdx = mesh.meta.zIndex;
    const nVerts = rest.length / 2;

    // Reset dynamic visual props
    mesh.visible = true;
    mesh.opacity = 1.0;
    mesh.blushBoost = 0.0;

    // -----------------------------------------------------------------------
    // 00. GROUND SHADOW
    // -----------------------------------------------------------------------
    if (id === "00_ground_shadow") {
      const airRatio = clamp(-hopY / 85, 0, 1);
      const sScale = 1.0 - airRatio * 0.26 + Math.max(0, sq) * 0.08;
      mesh.opacity = 1.0 - airRatio * 0.42;
      const sx0 = 395;
      const sy0 = 1088;
      for (let i = 0; i < nVerts; i++) {
        let x = sx0 + (rest[i * 2] - sx0) * sScale + torsoShiftX * 0.25;
        let y = sy0 + (rest[i * 2 + 1] - sy0) * sScale;
        [x, y] = applyExplodeAndRoot(x, y, zIdx, true);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 01 & 02. FEET (grounded during normal sway, lift playfully during hop)
    // -----------------------------------------------------------------------
    if (id === "01_foot_left" || id === "02_foot_right") {
      const isLeft = id === "01_foot_left";
      const toeTilt = (-hopY / 72) * (isLeft ? 0.16 : -0.14);
      const px = mesh.meta.pivotX;
      const py = mesh.meta.pivotY;
      for (let i = 0; i < nVerts; i++) {
        let x = rest[i * 2];
        let y = rest[i * 2 + 1] + hopY;
        if (Math.abs(toeTilt) > 0.001) {
          [x, y] = rotateAround(x, y, px, py + hopY, toeTilt);
        }
        // Subtle weight shift squish
        const groundWeight = clamp((y - 1020) / 80, 0, 1);
        x += torsoShiftX * 0.08 * (1 - groundWeight);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 03. PANTS (anchored cleanly at ankles, sways smoothly at waistband!)
    // -----------------------------------------------------------------------
    if (id === "03_pants") {
      for (let i = 0; i < nVerts; i++) {
        const rx = rest[i * 2];
        const ry = rest[i * 2 + 1];
        // Weight = 0 at pant cuffs (y ~ 1055), 1 at waistband (y ~ 530)
        const w = clamp((1055 - ry) / 520, 0, 1);
        const wSmooth = w * w * (3 - 2 * w);

        let x = rx + torsoShiftX * wSmooth * 0.92;
        let y = ry + torsoShiftY * wSmooth * 0.72 + hopY * (1 - wSmooth);

        // Soft waist sway rotation around ankles
        const [rotX, rotY] = rotateAround(x, y, 415, 1050, torsoRot * 0.75 * wSmooth);
        x = rotX;
        y = rotY;

        // Subtle breathing belly expansion around upper hip
        const bellyW = Math.exp(-Math.pow((ry - 635) / 140, 2));
        x += (rx - 415) * breath * 0.014 * bellyW;

        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 04. HEAD (yellow matte clay head + extended neck + cheek blush shader)
    // -----------------------------------------------------------------------
    if (id === "04_head") {
      mesh.blushBoost = clamp(state.blush, 0, 1.2);
      for (let i = 0; i < nVerts; i++) {
        let [x, y] = transformHeadPoint(rest[i * 2], rest[i * 2 + 1], 1.0);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 05 & 06. EYE WHITES (2.5D foreground parallax + startled widen / happy squish)
    // -----------------------------------------------------------------------
    if (id === "05_eye_left_white" || id === "06_eye_right_white") {
      const isLeft = id === "05_eye_left_white";
      const ecX = mesh.meta.eyeCenter[0];
      const ecY = mesh.meta.eyeCenter[1];
      // Startled widens eyes slightly; turning left widens left eye slightly
      const widen = state.actionName === "startle" ? 1.07 : 1.0;
      const perspX = isLeft ? (1.0 - state.headX * 0.14) : (1.0 + state.headX * 0.05);
      const squintY = 1.0 - state.happySquint * 0.22;

      for (let i = 0; i < nVerts; i++) {
        let rx = ecX + (rest[i * 2] - ecX) * perspX * widen;
        let ry = ecY + (rest[i * 2 + 1] - ecY) * squintY * widen;
        let [x, y] = transformHeadPoint(rx, ry, isLeft ? 1.18 : 1.24);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 07 & 08. PUPILS (crisp gaze tracking, stencil-clipped inside eyeballs!)
    // -----------------------------------------------------------------------
    if (id === "07_pupil_left" || id === "08_pupil_right") {
      const isLeft = id === "07_pupil_left";
      const pcX = mesh.meta.pivotX;
      const pcY = mesh.meta.pivotY;
      // Pupil gaze offset in canonical pixels (compressed on foreshortened left eye)
      const rangeX = isLeft ? 5.5 : 14.5;
      const rangeY = isLeft ? 9.5 : 11.5;
      const gazeDX = state.eyeX * rangeX;
      const gazeDY = state.eyeY * rangeY;
      // Subtle pupil dilation when excited/petted or tiny shrink when startled!
      const pupilScale =
        state.actionName === "startle"
          ? 0.86
          : 1.0 + state.blush * 0.06 + (state.actionName === "toss" ? 0.05 : 0);

      for (let i = 0; i < nVerts; i++) {
        let rx = pcX + (rest[i * 2] - pcX) * pupilScale + gazeDX;
        let ry = pcY + (rest[i * 2 + 1] - pcY) * pupilScale + gazeDY;
        let [x, y] = transformHeadPoint(rx, ry, isLeft ? 1.22 : 1.30);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 09 & 10. EYELIDS (smooth upper-lid blink wipe + adorable curved happy squint!)
    // -----------------------------------------------------------------------
    if (id === "09_eyelid_left" || id === "10_eyelid_right") {
      const isLeft = id === "09_eyelid_left";
      const blink = clamp(state.blink, 0, 1);
      // Show eyelid whenever blinking, squinting, OR in exploded inspector view!
      if (blink < 0.012 && state.explode < 0.08) {
        mesh.visible = false;
        continue;
      }
      const topY = mesh.meta.y;
      const h = mesh.meta.height;
      const midX = mesh.meta.x + mesh.meta.width * 0.5;
      const halfW = mesh.meta.width * 0.5;
      const effectiveBlink = state.explode > 0.15 ? Math.max(blink, 0.9) : blink;

      for (let i = 0; i < nVerts; i++) {
        const rx = rest[i * 2];
        const ry = rest[i * 2 + 1];
        const vNorm = (ry - topY) / Math.max(1, h); // 0 at top edge, 1 at bottom edge
        const uNorm = (rx - midX) / Math.max(1, halfW); // -1..+1

        // Slide eyelid downward from upper eye rim by effectiveBlink!
        // When happySquint > 0, arch the bottom rim slightly upward in the middle for cozy "^ ^" look!
        const archLift = state.happySquint * (1.0 - uNorm * uNorm) * 10.0 * vNorm;
        const lidY = topY - h * (1.0 - effectiveBlink) * 1.04 + vNorm * h - archLift;

        let [x, y] = transformHeadPoint(rx, lidY, isLeft ? 1.24 : 1.31);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 11. MOUTH (neutral -> gentle smile bend -> surprised 'o' open)
    // -----------------------------------------------------------------------
    if (id === "11_mouth") {
      const mx0 = mesh.meta.pivotX;
      const my0 = mesh.meta.pivotY;
      const halfW = mesh.meta.width * 0.5;
      const smile = clamp(state.smile, -0.8, 1.1);
      const open = clamp(state.mouthOpen, 0, 1.1);

      for (let i = 0; i < nVerts; i++) {
        let rx = rest[i * 2];
        let ry = rest[i * 2 + 1];
        const u = (rx - mx0) / Math.max(1, halfW); // -1..+1 across mouth width
        const dy = ry - my0;

        // Smile curves the corners UP (especially right corner on 3/4 view!) and widens slightly
        const cornerCurve = u * u * (u > 0 ? 1.25 : 0.75);
        ry -= smile * cornerCurve * 8.5;
        rx = mx0 + (rx - mx0) * (1.0 + smile * 0.08 - open * 0.14);

        // Open mouth gently expands vertical lip separation in center
        const centerBell = Math.max(0, 1.0 - u * u * 1.1);
        ry += dy * open * 0.85 * centerBell;

        let [x, y] = transformHeadPoint(rx, ry, 1.26);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 12. TORSO (black knitted turtleneck + suspenders, overlaps extended neck!)
    // -----------------------------------------------------------------------
    if (id === "12_torso") {
      for (let i = 0; i < nVerts; i++) {
        const rx = rest[i * 2];
        const ry = rest[i * 2 + 1];
        // Collar area (top, y ~ 230) follows head/breath slightly more than waist (y ~ 635)
        const hRatio = clamp((640 - ry) / 400, 0, 1);

        // Breathing chest expansion
        const chestBell = Math.sin(hRatio * Math.PI);
        let x = rx + (rx - 405) * breath * 0.022 * chestBell;
        let y = ry - breath * 4.5 * hRatio;

        // Pseudo-3D torso twist/shift following mouse
        const nx = (rx - 405) / 240;
        x += torsoShiftX * (0.78 + 0.32 * hRatio) + state.bodyX * 7.5 * (1.0 - nx * nx * 0.5);
        y += torsoShiftY * (0.72 + 0.28 * hRatio);

        // Gentle lean around hip pivot
        [x, y] = rotateAround(x, y, 415, 645, torsoRot);

        // Slight turtleneck collar cozy rise during neck tuck
        if (ry < 310) {
          const collarW = clamp((310 - ry) / 85, 0, 1);
          y -= state.neckTuck * 5.0 * collarW;
        }

        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 13. ARM LEFT SLEEVE (back black sleeve pivoting from left shoulder)
    // -----------------------------------------------------------------------
    if (id === "13_arm_left_sleeve") {
      const shX = 250;
      const shY = 355;
      // Rotate sleeve to follow ball lift & squeeze
      const armAngle = -state.armLift * 0.19 - state.armSqueeze * 0.12 - state.ballLagX * 0.06;
      for (let i = 0; i < nVerts; i++) {
        const rx = rest[i * 2];
        const ry = rest[i * 2 + 1];
        // Blend from shoulder (pinned to torso) to wrist (follows arm swing)
        const dist = clamp(Math.hypot(rx - shX, ry - shY) / 210, 0, 1);
        let [x, y] = rotateAround(rx, ry, shX, shY, armAngle * dist);
        x += torsoShiftX * 0.95 + state.ballLagX * 8.0 * dist + state.armSqueeze * 12.0 * dist;
        y += torsoShiftY * 0.95 - breath * 2.0 + state.ballLagY * 6.0 * dist;
        [x, y] = rotateAround(x, y, 415, 645, torsoRot);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 14. BASKETBALL (complete unobstructed round ball — tracks hands & tosses!)
    // -----------------------------------------------------------------------
    if (id === "14_basketball") {
      const bx = mesh.meta.pivotX;
      const by = mesh.meta.pivotY;
      const airS = state.ballAirScale;
      const sqBallX = 1.0 / airS;
      const sqBallY = airS;
      for (let i = 0; i < nVerts; i++) {
        let rx = bx + (rest[i * 2] - bx) * sqBallX;
        let ry = by + (rest[i * 2 + 1] - by) * sqBallY;
        let [x, y] = rotateAround(rx, ry, bx, by, ballRot);
        x += ballShiftX;
        y += ballShiftY;
        // Apply torso lean ONLY when held (less when flying freely in air)
        const heldFactor = clamp(1.0 + state.ballAirY / 110, 0.2, 1.0);
        [x, y] = rotateAround(x, y, 415, 645, torsoRot * heldFactor);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 15. HAND LEFT (olive-green left fingers gripping left side of ball)
    // -----------------------------------------------------------------------
    if (id === "15_hand_left") {
      // Follows ball when held, stays at raised catch position when ball flies up!
      const heldAirFollow = Math.max(-28, state.ballAirY * 0.22);
      const hx = mesh.meta.pivotX;
      const hy = mesh.meta.pivotY;
      const handRot = -state.armLift * 0.16 + state.ballRot * 0.18 * (state.ballAirY < -20 ? 0 : 1);
      for (let i = 0; i < nVerts; i++) {
        let [x, y] = rotateAround(rest[i * 2], rest[i * 2 + 1], hx, hy, handRot);
        x += torsoShiftX * 1.12 + state.ballLagX * 15.5 + state.armSqueeze * 17.0;
        y += torsoShiftY * 1.04 + state.ballLagY * 11.0 - state.armLift * 24.0 + heldAirFollow;
        [x, y] = rotateAround(x, y, 415, 645, torsoRot);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }

    // -----------------------------------------------------------------------
    // 16. ARM RIGHT (foreground right black sleeve + olive-green right hand!)
    // -----------------------------------------------------------------------
    if (id === "16_arm_right") {
      const shX = 535;
      const shY = 355;
      // Shoulder stays softly glued to torso while forearm/hand bends & tracks the ball!
      const heldAirFollow = Math.max(-32, state.ballAirY * 0.22);
      const targetHandDX = state.ballLagX * 16.0 + state.armSqueeze * 15.0;
      const targetHandDY = state.ballLagY * 11.5 - state.armLift * 26.0 + heldAirFollow;
      const armRot = state.armLift * 0.12 - state.armSqueeze * 0.08 + state.ballLagY * 0.04;

      for (let i = 0; i < nVerts; i++) {
        const rx = rest[i * 2];
        const ry = rest[i * 2 + 1];
        // Distance from right shoulder pivot (0 at shoulder -> 1 at fingertips gripping ball)
        const dSh = Math.hypot((rx - shX) / 245, (ry - shY) / 240);
        const w = clamp((dSh - 0.18) / 0.78, 0, 1);
        const wSmooth = w * w * (3 - 2 * w);

        let [x, y] = rotateAround(rx, ry, shX, shY, armRot * wSmooth);
        x += torsoShiftX * (0.95 + 0.18 * wSmooth) + targetHandDX * wSmooth;
        y += torsoShiftY * (0.95 + 0.08 * wSmooth) - breath * 2.5 * (1 - wSmooth * 0.5) + targetHandDY * wSmooth;

        [x, y] = rotateAround(x, y, 415, 645, torsoRot);
        [x, y] = applyExplodeAndRoot(x, y, zIdx, false);
        pos[i * 2] = x;
        pos[i * 2 + 1] = y;
      }
      mesh.uploadPositions();
      continue;
    }
  }
}

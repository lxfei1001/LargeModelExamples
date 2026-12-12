/**
 * Spring-Damper Kinematics, Idle Alive Loops, Hit-Zone Detection,
 * and Interactive Action State Machine for the Live2D Character.
 */

class Spring1D {
  constructor(value = 0, stiffness = 120, damping = 14) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.stiffness = stiffness;
    this.damping = damping;
  }

  impulse(dv) {
    this.velocity += dv;
  }

  step(dt, stiffnessScale = 1.0, dampingScale = 1.0) {
    const k = this.stiffness * stiffnessScale;
    const c = this.damping * dampingScale;
    const force = -k * (this.value - this.target) - c * this.velocity;
    this.velocity += force * dt;
    this.value += this.velocity * dt;
    return this.value;
  }
}

export class CharacterRigController {
  constructor(manifest) {
    this.manifest = manifest;

    // User-tunable parameters
    this.sensitivity = 1.0;
    this.elasticity = 1.0; // higher = bouncier / livelier springs
    this.autoBlink = true;
    this.autoBreath = true;

    // Pointer tracking (canonical 864x1152 coordinates)
    this.pointer = { x: 405, y: 260, inside: false, down: false };
    this.prevPointer = { x: 405, y: 260 };
    this.pointerSpeed = 0;
    this.idleSeconds = 0;
    this.hoveredZone = null;

    // Petting tracker (rubbing mouse over head)
    this.petEnergy = 0;

    // Spring-driven Live2D channels
    this.springs = {
      eyeX: new Spring1D(0, 260, 22),
      eyeY: new Spring1D(0, 260, 22),
      headX: new Spring1D(0, 115, 13),
      headY: new Spring1D(0, 115, 13),
      headRoll: new Spring1D(0, 95, 11),
      bodyX: new Spring1D(0, 62, 9.5),
      bodyY: new Spring1D(0, 68, 10),
      bodyLean: new Spring1D(0, 58, 9),
      squash: new Spring1D(0, 145, 11.5),      // positive = squash wide/down, negative = stretch tall
      neckTuck: new Spring1D(0, 130, 12),      // positive = tuck chin into turtleneck
      ballLagX: new Spring1D(0, 82, 8.5),
      ballLagY: new Spring1D(0, 82, 8.5),
      ballRot: new Spring1D(0, 75, 8.0),
      armLift: new Spring1D(0, 120, 11),
      armSqueeze: new Spring1D(0, 140, 12),
      smile: new Spring1D(0, 95, 12),          // -1 tense, 0 neutral, +1 happy smile
      mouthOpen: new Spring1D(0, 160, 14),     // 0 closed, 1 open 'o'
      blush: new Spring1D(0, 40, 9),           // 0 normal, 1 warm rosy glow
      happySquint: new Spring1D(0, 110, 13),   // 0 open, 1 happy curved squint
      explode: new Spring1D(0, 70, 12),        // 0 assembled, 1 exploded layer inspector
    };

    // Time & procedural cycles
    this.time = 0;
    this.blinkTimer = 2.6;
    this.blinkPhase = -1; // -1 = open, >= 0 = blinking progress
    this.doubleBlinkQueued = false;
    this.blinkValue = 0;

    // Action state machine
    this.action = {
      name: "idle", // 'idle' | 'toss' | 'startle' | 'pet' | 'hop'
      t: 0,
      duration: 0,
      ballAirY: 0,
      ballAirRot: 0,
      ballAirScale: 1,
      hopY: 0,
      combo: 0,
    };

    // Shake detection accumulator
    this.shakeAccum = 0;
    this.shakeCooldown = 0;
  }

  hitTest(cx, cy) {
    // 1. Basketball (circle around 264, 539, r=98)
    const db = Math.hypot(cx - 264, cy - 539);
    if (db <= 104) return "basketball";

    // 2. Head (ellipse around 390, 165, rx=135, ry=115)
    const dh = Math.hypot((cx - 390) / 138, (cy - 165) / 118);
    if (dh <= 1.0) return "head";

    // 3. Torso / Belly (ellipse around 430, 445, rx=210, ry=185)
    const dt = Math.hypot((cx - 430) / 215, (cy - 445) / 190);
    if (dt <= 1.0) return "torso";

    // 4. Lower body / Pants & Feet
    if (cx >= 170 && cx <= 685 && cy >= 590 && cy <= 1125) return "lower_body";

    return null;
  }

  onPointerMove(cx, cy, inside = true) {
    const dx = cx - this.pointer.x;
    const dy = cy - this.pointer.y;
    const dist = Math.hypot(dx, dy);

    this.prevPointer.x = this.pointer.x;
    this.prevPointer.y = this.pointer.y;
    this.pointer.x = cx;
    this.pointer.y = cy;
    this.pointer.inside = inside;
    this.idleSeconds = 0;

    this.hoveredZone = inside ? this.hitTest(cx, cy) : null;

    // Petting detection when gently rubbing cursor over the head!
    if (this.hoveredZone === "head" && dist > 1.5 && dist < 95) {
      this.petEnergy = Math.min(1.4, this.petEnergy + dist * 0.011);
      // Gentle tactile squish following hand stroke
      this.springs.headRoll.impulse(dx * 0.014);
    }

    // Fast shake detection anywhere on canvas
    if (dist > 45 && this.shakeCooldown <= 0) {
      this.shakeAccum += dist * 0.008;
      this.springs.ballLagX.impulse(Math.max(-18, Math.min(18, -dx * 0.14)));
      this.springs.bodyX.impulse(Math.max(-10, Math.min(10, dx * 0.05)));
      if (this.shakeAccum > 3.2) {
        this.triggerAction("startle");
        this.shakeAccum = 0;
        this.shakeCooldown = 1.3;
      }
    }
  }

  onPointerLeave() {
    this.pointer.inside = false;
    this.hoveredZone = null;
  }

  onPointerDown(cx, cy) {
    this.pointer.down = true;
    this.idleSeconds = 0;
    const zone = this.hitTest(cx, cy);
    if (zone === "basketball") {
      this.triggerAction("toss");
    } else if (zone === "head") {
      this.triggerAction("pet");
    } else if (zone === "torso") {
      this.triggerAction("startle");
    } else if (zone === "lower_body") {
      this.triggerAction("hop");
    } else {
      // Clicking open space makes him blink & glance curiously with a tiny bounce
      this.triggerBlink();
      this.springs.squash.impulse(1.8);
    }
    return zone;
  }

  onPointerUp() {
    this.pointer.down = false;
  }

  triggerBlink() {
    if (this.blinkPhase < 0) {
      this.blinkPhase = 0;
    }
  }

  triggerAction(name) {
    if (name === "toss") {
      const isCombo = this.action.name === "toss" && this.action.t > 0.12 && this.action.t < 0.72;
      this.action.name = "toss";
      this.action.t = isCombo ? 0.12 : 0;
      this.action.duration = 1.05;
      this.action.combo = isCombo ? Math.min(3, this.action.combo + 1) : 0;
      this.springs.squash.impulse(3.2);
      this.springs.smile.target = 0.85;
      this.springs.mouthOpen.impulse(4.0);
    } else if (name === "pet") {
      this.action.name = "pet";
      this.action.t = 0;
      this.action.duration = 1.25;
      this.petEnergy = Math.max(this.petEnergy, 1.15);
      this.springs.squash.impulse(4.8);
      this.springs.headRoll.impulse(3.2);
    } else if (name === "startle") {
      this.action.name = "startle";
      this.action.t = 0;
      this.action.duration = 1.15;
      this.springs.neckTuck.impulse(10.5);
      this.springs.squash.impulse(6.0);
      this.springs.armSqueeze.impulse(9.5);
      this.springs.mouthOpen.impulse(6.5);
      this.springs.ballLagY.impulse(-6.5);
    } else if (name === "hop") {
      this.action.name = "hop";
      this.action.t = 0;
      this.action.duration = 0.82;
      this.springs.squash.impulse(5.5);
      this.springs.smile.target = 0.75;
    } else if (name === "blink") {
      this.triggerBlink();
    }
  }

  update(dt, explodeTarget = 0) {
    const safeDt = Math.min(dt, 0.045);
    this.time += safeDt;
    this.idleSeconds += safeDt;
    this.shakeAccum = Math.max(0, this.shakeAccum - safeDt * 2.4);
    this.shakeCooldown = Math.max(0, this.shakeCooldown - safeDt);
    this.petEnergy = Math.max(0, this.petEnergy - safeDt * 0.72);

    // 1. Compute base look target from pointer (or gentle idle gaze drift)
    let lookX = 0;
    let lookY = 0;
    const eyeAnchorX = 335;
    const eyeAnchorY = 135;

    if (this.pointer.inside && this.idleSeconds < 4.5) {
      const dx = (this.pointer.x - eyeAnchorX) / 290;
      const dy = (this.pointer.y - eyeAnchorY) / 310;
      lookX = Math.tanh(dx * 1.15 * this.sensitivity);
      lookY = Math.tanh(dy * 1.15 * this.sensitivity);
    } else {
      // Gentle organic idle look-around
      const t = this.time;
      lookX = Math.sin(t * 0.52) * 0.24 + Math.sin(t * 1.17) * 0.08;
      lookY = Math.sin(t * 0.37 + 1.1) * 0.14;
    }

    // 2. Breathing cycle (smooth chubby organic rhythm)
    const breathPhase = this.autoBreath ? this.time * 2.05 : 0;
    const breath = this.autoBreath ? Math.sin(breathPhase) : 0;
    const breathLag = this.autoBreath ? Math.sin(breathPhase - 0.55) : 0;

    // 3. Auto-blink controller
    if (this.autoBlink && this.blinkPhase < 0) {
      this.blinkTimer -= safeDt;
      if (this.blinkTimer <= 0) {
        this.blinkPhase = 0;
        this.doubleBlinkQueued = Math.random() < 0.22;
        this.blinkTimer = 2.6 + Math.random() * 3.1;
      }
    }
    if (this.blinkPhase >= 0) {
      this.blinkPhase += safeDt;
      const closeDur = 0.075;
      const holdDur = 0.035;
      const openDur = 0.125;
      const total = closeDur + holdDur + openDur;
      if (this.blinkPhase < closeDur) {
        const u = this.blinkPhase / closeDur;
        this.blinkValue = u * u;
      } else if (this.blinkPhase < closeDur + holdDur) {
        this.blinkValue = 1.0;
      } else if (this.blinkPhase < total) {
        const u = (this.blinkPhase - closeDur - holdDur) / openDur;
        this.blinkValue = 1.0 - (1.0 - (1.0 - u) * (1.0 - u));
      } else {
        this.blinkPhase = -1;
        this.blinkValue = 0;
        if (this.doubleBlinkQueued) {
          this.doubleBlinkQueued = false;
          this.blinkTimer = 0.13;
        }
      }
    }

    // 4. Action state machine overrides
    this.action.ballAirY = 0;
    this.action.ballAirRot = 0;
    this.action.ballAirScale = 1.0;
    this.action.hopY = 0;

    let actEyeX = 0, actEyeY = 0;
    let actHeadX = 0, actHeadY = 0, actHeadRoll = 0;
    let actBodyLean = 0;
    let actSquash = 0;
    let actNeckTuck = 0;
    let actArmLift = 0;
    let actArmSqueeze = 0;
    let actSmile = 0;
    let actMouthOpen = 0;
    let actBlush = 0;
    let actHappySquint = 0;

    if (this.action.name !== "idle") {
      this.action.t += safeDt;
      const p = Math.min(1, this.action.t / Math.max(0.01, this.action.duration));

      if (this.action.name === "toss") {
        // Phase 1: anticipation dip (0..0.14), Phase 2: air arc (0.14..0.72), Phase 3: catch recoil (0.72..1.0)
        const boost = 1 + this.action.combo * 0.22;
        if (p < 0.14) {
          const u = p / 0.14;
          const ease = Math.sin(u * Math.PI * 0.5);
          actArmLift = -0.55 * ease;
          actSquash = 0.35 * ease;
          actHeadY = 0.35 * ease;
          actEyeY = 0.55 * ease;
        } else if (p < 0.72) {
          const u = (p - 0.14) / 0.58;
          // Parabolic arc 4*u*(1-u)
          const arc = 4.0 * u * (1.0 - u);
          this.action.ballAirY = -168 * boost * arc;
          this.action.ballAirRot = u * Math.PI * 2.0 * (1 + this.action.combo * 0.35);
          // Slight vertical stretch near launch/landing, round at apex
          const vel = Math.abs(1.0 - 2.0 * u);
          this.action.ballAirScale = 1.0 + 0.04 * vel;
          actArmLift = Math.sin(u * Math.PI) * 0.85;
          actHeadY = -0.82 * arc;
          actHeadX = -0.25 * arc;
          actEyeY = -0.95 * arc;
          actEyeX = -0.35 * arc;
          actHeadRoll = -0.35 * arc;
          actSmile = 0.9 * Math.sin(u * Math.PI);
          actMouthOpen = 0.55 * arc;
          actSquash = -0.25 * Math.sin(u * Math.PI);
        } else {
          const u = (p - 0.72) / 0.28;
          const damp = Math.exp(-u * 4.0) * Math.sin(u * Math.PI * 2.0);
          actSquash = 0.55 * Math.sin(u * Math.PI) + 0.2 * damp;
          actArmLift = -0.38 * Math.sin(u * Math.PI);
          actHeadY = 0.22 * Math.sin(u * Math.PI);
          actSmile = 0.7 * (1 - u);
          this.action.ballAirScale = 1.0 - 0.06 * Math.sin(u * Math.PI);
        }
      } else if (this.action.name === "pet") {
        const env = Math.sin(p * Math.PI);
        actSquash = 0.45 * env;
        actNeckTuck = 0.38 * env;
        actHappySquint = Math.min(1, env * 1.4);
        actSmile = 1.0 * env;
        actBlush = 1.0 * env;
        actHeadRoll = 0.48 * Math.sin(p * Math.PI * 2.0);
      } else if (this.action.name === "startle") {
        const env = Math.pow(Math.sin(p * Math.PI), 0.7);
        const shiver = Math.sin(p * Math.PI * 10.0) * Math.exp(-p * 3.0);
        actNeckTuck = 1.0 * env;
        actSquash = 0.48 * env;
        actArmSqueeze = 1.0 * env;
        actMouthOpen = 0.85 * Math.exp(-p * 2.2);
        actSmile = -0.55 * env;
        actHeadRoll = 0.25 * shiver;
        actBodyLean = 0.35 * shiver;
        // Eyes widen (suppress blink while startled!)
        this.blinkValue *= (1.0 - env);
      } else if (this.action.name === "hop") {
        if (p < 0.18) {
          const u = p / 0.18;
          actSquash = 0.55 * Math.sin(u * Math.PI * 0.5);
          actArmLift = -0.25 * u;
        } else if (p < 0.72) {
          const u = (p - 0.18) / 0.54;
          const arc = 4.0 * u * (1.0 - u);
          this.action.hopY = -72 * arc;
          actSquash = -0.32 * arc;
          actArmLift = 0.42 * arc;
          actSmile = 0.9 * arc;
          actHeadRoll = 0.32 * Math.sin(u * Math.PI * 2.0);
        } else {
          const u = (p - 0.72) / 0.28;
          actSquash = 0.52 * Math.sin(u * Math.PI);
          actArmLift = -0.22 * Math.sin(u * Math.PI);
          actSmile = 0.6 * (1 - u);
        }
      }

      if (p >= 1) {
        this.action.name = "idle";
        this.action.t = 0;
        this.action.combo = 0;
      }
    }

    // Continuous petting reaction while rubbing head (even without clicking)
    const petFactor = Math.min(1.0, this.petEnergy);
    if (petFactor > 0.15) {
      const pf = (petFactor - 0.15) / 0.85;
      actBlush = Math.max(actBlush, pf * 0.95);
      actSmile = Math.max(actSmile, pf * 0.92);
      actHappySquint = Math.max(actHappySquint, pf * 0.92);
      actSquash = Math.max(actSquash, pf * 0.28);
      actNeckTuck = Math.max(actNeckTuck, pf * 0.22);
    }

    // 5. Assign spring targets & step physics!
    const s = this.springs;
    const kScale = 0.7 + 0.55 * this.elasticity;
    const dScale = 1.25 - 0.38 * this.elasticity; // higher elasticity -> slightly less damping -> juicier bounce

    s.eyeX.target = Math.max(-1.15, Math.min(1.15, lookX + actEyeX));
    s.eyeY.target = Math.max(-1.15, Math.min(1.15, lookY + actEyeY));

    s.headX.target = Math.max(-1.1, Math.min(1.1, lookX * 0.88 + actHeadX));
    s.headY.target = Math.max(-1.1, Math.min(1.1, lookY * 0.82 + actHeadY));
    s.headRoll.target = lookX * 0.38 + actHeadRoll + breath * 0.04;

    s.bodyX.target = lookX * 0.62;
    s.bodyY.target = lookY * 0.42;
    s.bodyLean.target = lookX * 0.55 + actBodyLean;

    s.squash.target = actSquash;
    s.neckTuck.target = actNeckTuck;
    s.ballLagX.target = lookX * 0.72;
    s.ballLagY.target = lookY * 0.55 + breathLag * 0.12;
    s.ballRot.target = lookX * 0.22;
    s.armLift.target = actArmLift + (-lookY * 0.22);
    s.armSqueeze.target = actArmSqueeze;
    s.smile.target = actSmile + (this.hoveredZone === "head" ? 0.22 : 0);
    s.mouthOpen.target = actMouthOpen;
    s.blush.target = actBlush + (this.hoveredZone === "head" ? 0.2 : 0);
    s.happySquint.target = actHappySquint;
    s.explode.target = explodeTarget;

    for (const key in s) {
      if (key === "explode") {
        s[key].step(safeDt, 1.0, 1.15);
      } else {
        s[key].step(safeDt, kScale, dScale);
      }
    }

    return {
      time: this.time,
      breath,
      breathLag,
      blink: Math.max(this.blinkValue, s.happySquint.value * 0.72),
      happySquint: s.happySquint.value,
      eyeX: s.eyeX.value,
      eyeY: s.eyeY.value,
      headX: s.headX.value,
      headY: s.headY.value,
      headRoll: s.headRoll.value,
      bodyX: s.bodyX.value,
      bodyY: s.bodyY.value,
      bodyLean: s.bodyLean.value,
      squash: s.squash.value,
      neckTuck: s.neckTuck.value,
      ballLagX: s.ballLagX.value,
      ballLagY: s.ballLagY.value,
      ballRot: s.ballRot.value + this.action.ballAirRot,
      ballAirY: this.action.ballAirY,
      ballAirScale: this.action.ballAirScale,
      armLift: s.armLift.value,
      armSqueeze: s.armSqueeze.value,
      smile: s.smile.value,
      mouthOpen: s.mouthOpen.value,
      blush: s.blush.value,
      hopY: this.action.hopY,
      explode: s.explode.value,
      actionName: this.action.name,
      hoveredZone: this.hoveredZone,
    };
  }
}

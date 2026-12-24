/* The mascot as a jointed 3D character: model, poses and parachute.
   It knows nothing about the page. mascot-trip.js decides where it is and
   which part of the story it plays. Units: the figure is 10 tall and stands
   on y = 0; the card or panel edge it uses is also y = 0. */
import {
  WebGLRenderer, Scene, OrthographicCamera, Group, Mesh, Color, Vector3, Euler, Quaternion,
  BufferGeometry, BufferAttribute, LineSegments, LineBasicMaterial, MeshPhysicalMaterial,
  MeshStandardMaterial, MeshBasicMaterial, PlaneGeometry, SphereGeometry, HemisphereLight,
  DirectionalLight, PMREMGenerator, DoubleSide, BackSide, NeutralToneMapping, DynamicDrawUsage,
  GLTFLoader, MeshoptDecoder
} from "../vendor/three-mascot.min.js";

/* The picture's frame, in units. */
export const FRAME = { left: -9, right: 9, bottom: -2.4, top: 20.6 };
export const WIDTH = FRAME.right - FRAME.left;
export const HEIGHT = FRAME.top - FRAME.bottom;

const clamp = (n, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
const bump = (t, a, b) => (t <= a || t >= b ? 0 : Math.sin(Math.PI * (t - a) / (b - a)));

/* ------------------------------ Looks ------------------------------ */
function studio(renderer) {
  const s = new Scene();
  const panel = (x, y, z, w, h, power, tint) => {
    const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(tint || "#ffffff").multiplyScalar(power), side: DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  s.add(new Mesh(new SphereGeometry(20, 24, 16), new MeshBasicMaterial({ color: new Color("#9a918b").multiplyScalar(0.85), side: BackSide })));
  panel(-5, 6, 7, 3.2, 3.2, 9);
  panel(3, 8, 5, 3, 2, 5);
  panel(10, 4, 1, 1.6, 9, 5, "#e6ecff");
  panel(-10, 3, 2, 1.4, 8, 3.5, "#ffe9d8");
  panel(0, -9, 2, 14, 14, 0.35, "#c9ab90");
  const gen = new PMREMGenerator(renderer);
  const map = gen.fromScene(s, 0.02).texture;
  gen.dispose();
  return map;
}

/* A fine fleece grain, fixed to the cloth as it moves. */
function weave(shader) {
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nvarying vec3 vCloth;")
    .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCloth = (bindMatrix * vec4(position, 1.0)).xyz;");
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", `#include <common>
varying vec3 vCloth;
float grain(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  #define H(o) fract(sin(dot(i + o, vec3(127.1, 311.7, 74.7))) * 43758.5453)
  return mix(mix(mix(H(vec3(0,0,0)), H(vec3(1,0,0)), f.x), mix(H(vec3(0,1,0)), H(vec3(1,1,0)), f.x), f.y),
             mix(mix(H(vec3(0,0,1)), H(vec3(1,0,1)), f.x), mix(H(vec3(0,1,1)), H(vec3(1,1,1)), f.x), f.y), f.z);
}`)
    .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= 0.84 + 0.2 * grain(vCloth * 9.0) + 0.14 * grain(vCloth * 21.0);");
}

function dress(model) {
  const looks = {
    cloth: { roughness: 0.95, sheen: 0.3, sheenRoughness: 0.6, sheenColor: new Color("#d9ab90") },
    skin: { roughness: 0.42, clearcoat: 0.15 },
    shell: { roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.05 },
    visor: { roughness: 0.07, clearcoat: 1, clearcoatRoughness: 0.02 }
  };
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.frustumCulled = false;
    const look = looks[o.material.name];
    const cloth = o.material.name === "cloth";
    o.material = look ? new MeshPhysicalMaterial({ vertexColors: true, ...look }) : new MeshBasicMaterial({ vertexColors: true });
    if (cloth) o.material.onBeforeCompile = weave;
  });
}

/* ---------------------------- Parachute ---------------------------- */
/* A round canopy: 24 gores of thin white cloth that bulge between their
   seams, a vent at the top, a scalloped skirt, and a line from every seam
   to the riser in the nearest hand. */
const GORES = 24, SUB = 6, RINGS = 16, RIM = GORES * SUB;
class Parachute {
  constructor() {
    this.group = new Group();
    this.compact = 0; // 1: a smaller canopy on short lines, for tight places
    const count = (RINGS + 1) * RIM;
    this.pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const index = [];
    for (let k = 0; k <= RINGS; k++) for (let i = 0; i < RIM; i++) {
      const seam = i % SUB === 0;
      const hem = k === RINGS ? 0.86 : 1;
      const v = (seam ? 0.66 : 1) * hem;
      const n = (k * RIM + i) * 3;
      col[n] = v; col[n + 1] = v * 0.992; col[n + 2] = v * 0.98;
      if (k < RINGS) {
        const a = k * RIM + i, b = k * RIM + (i + 1) % RIM;
        index.push(a, b + RIM, a + RIM, a, b, b + RIM);
      }
    }
    const g = this.geo = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    g.setAttribute("color", new BufferAttribute(col, 3));
    g.setIndex(index);
    // Light comes through the cloth, so neither side is ever fully dark.
    this.outer = new MeshStandardMaterial({ vertexColors: true, color: "#ffffff", roughness: 0.8, emissive: "#fffaf4", emissiveIntensity: 0.16, transparent: true });
    this.inner = new MeshStandardMaterial({ vertexColors: true, color: "#a8a29c", roughness: 1, emissive: "#8c857d", emissiveIntensity: 0.22, side: BackSide, transparent: true });
    this.canopy = new Group();
    const back = new Mesh(g, this.inner), front = new Mesh(g, this.outer);
    back.renderOrder = 1; front.renderOrder = 3;
    back.frustumCulled = front.frustumCulled = false;
    this.canopy.add(back, front);
    this.linePos = new Float32Array(GORES * 2 * 3 + 12);
    const lg = this.lineGeo = new BufferGeometry();
    lg.setAttribute("position", new BufferAttribute(this.linePos, 3).setUsage(DynamicDrawUsage));
    this.lineMat = new LineBasicMaterial({ color: "#f3efe9", transparent: true, opacity: 0.62 });
    const lines = new LineSegments(lg, this.lineMat);
    lines.frustumCulled = false;
    lines.renderOrder = 2;
    this.group.add(this.canopy, lines);
    this.tmp = new Vector3();
  }
  /* open: 0 a streaming bundle, 1 full, a little over 1 while it catches
     air. fall: 0 flying, 1 lying down. hands: where the risers are held. */
  update(time, open, fall, hands, hips, tilt) {
    this.group.visible = open > 0.01 && fall < 1;
    if (!this.group.visible) return;
    const o = clamp(open, 0, 1.15);
    const breathe = 1 + 0.018 * Math.sin(time * 2.3);
    const small = this.compact;
    const R = mix(0.35, mix(6.6, 5, small), Math.pow(o, 1.25)) * breathe * mix(1, 0.72, fall);
    const H = mix(3.4, mix(4.1, 3, small), o) / breathe * mix(1, 0.12, fall);
    const P = this.pos;
    for (let k = 0; k <= RINGS; k++) {
      const u = 0.035 + 0.965 * (k / RINGS);
      const ph = u * Math.PI * 0.53;
      const low = u * u * u;
      for (let i = 0; i < RIM; i++) {
        const t = (i / RIM) * Math.PI * 2;
        const puff = Math.sin(Math.PI * (i % SUB) / SUB);
        const flap = 0.05 * low * Math.sin(time * 7 + t * 5) + 0.035 * low * Math.sin(time * 11 - t * 9);
        const crumple = (1 - Math.min(1, o)) * 0.4 * Math.sin(t * 7 + u * 9) + fall * 0.22 * Math.sin(t * 6 + u * 12 + 1);
        const r = R * Math.sin(ph) * (1 + 0.05 * puff * u + flap * 0.35 + crumple * 0.5);
        const n = (k * RIM + i) * 3;
        P[n] = r * Math.cos(t);
        P[n + 1] = H * Math.cos(ph) + 0.42 * puff * low * o * (1 - fall) + flap + crumple * 0.5;
        P[n + 2] = r * Math.sin(t);
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.computeVertexNormals();
    // Seen from a little below, so the inside shows under the skirt.
    const c = this.canopy;
    const lift = mix(8.5, mix(14.6, 11.6, small), smooth(o));
    c.position.set(tilt * 9 + fall * 3, mix(lift, 0.8, fall * fall), mix(-0.6, -5, fall));
    c.rotation.set(-0.27 * (1 - fall), 0.13, -tilt * 0.8 - fall * 0.5);
    c.updateMatrix();
    const L = this.linePos, v = this.tmp;
    let m = 0;
    for (let g = 0; g < GORES; g++) {
      const n = (RINGS * RIM + g * SUB) * 3;
      v.set(P[n], P[n + 1], P[n + 2]).applyMatrix4(c.matrix);
      const h = v.x > c.position.x ? hands[0] : hands[1];
      L[m++] = v.x; L[m++] = v.y; L[m++] = v.z;
      L[m++] = h.x; L[m++] = h.y; L[m++] = h.z;
    }
    // The risers carry on from the hands to the harness.
    for (let s = 0; s < 2; s++) {
      const h = hands[s], q = hips[s];
      L[m++] = h.x; L[m++] = h.y; L[m++] = h.z;
      L[m++] = q.x; L[m++] = q.y; L[m++] = q.z;
    }
    this.lineGeo.attributes.position.needsUpdate = true;
    const fade = 1 - smooth((fall - 0.6) / 0.4);
    this.outer.opacity = this.inner.opacity = fade;
    this.lineMat.opacity = 0.62 * fade * (1 - smooth(fall * 2.2));
  }
}

/* ------------------------------ Poses ------------------------------ */
/* Angles in radians around the figure's own axes: x across, y up, z toward
   the viewer. L is the figure's left, on the viewer's right. */
const REST = {
  yaw: 0, pitch: 0, roll: 0, squash: 1,
  bend: 0, lean: 0, twist: 0, nod: 0, turn: 0, tip: 0,
  armLx: 0, armLz: 0, foreLx: -0.2, foreLz: 0, armRx: 0, armRz: 0, foreRx: -0.2, foreRz: 0,
  thighL: 0, thighR: 0, splayL: 0, splayR: 0, shinL: 0, shinR: 0, footL: 0, footR: 0,
  reachL: 0, reachR: 0, lookX: 0, lookY: 0, wide: 1
};
const ELBOW = 0.62; // the model is built with straight arms; at ease they hang
const SEATED = { thighL: -1.2, thighR: -1.2, shinL: 1.12, shinR: 1.12, splayL: 0.16, splayR: -0.16, bend: -0.04 };
const TUCK = { thighL: -1.5, thighR: -1.25, shinL: 1.7, shinR: 1.5, splayL: 0.2, splayR: -0.2 };

/* Blend keys [time, pose] into one pose. Every key lists only what differs
   from REST. */
function track(keys, t) {
  let i = 0;
  while (i < keys.length - 1 && keys[i + 1][0] <= t) i++;
  const a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)];
  const k = b === a ? 0 : smooth((t - a[0]) / (b[0] - a[0]));
  const out = {};
  for (const n in REST) out[n] = mix(n in a[1] ? a[1][n] : REST[n], n in b[1] ? b[1][n] : REST[n], k);
  return out;
}

const SEAT = -1.7; // figure height at which the hem rests on the edge
const ENTER = [
  [0, { reachL: 1, reachR: 1, nod: 0.1 }],
  [0.95, { reachL: 1, reachR: 1, nod: -0.05, yaw: -0.35 }],
  [1.35, { reachL: 1, reachR: 1, turn: -0.55, tip: 0.1, yaw: -0.4, lookX: -0.12 }],
  [1.75, { reachL: 1, reachR: 1, turn: -0.5, tip: 0.1, yaw: -0.4, lookX: -0.12 }],
  [2.15, { reachL: 1, reachR: 1, turn: 0.4, tip: -0.12, yaw: 0, lookX: 0.12 }],
  [2.4, { reachL: 1, reachR: 1, turn: 0.35, tip: -0.12, yaw: 0, lookX: 0.12 }],
  [2.72, { reachL: 1, reachR: 1, nod: 0.3, bend: 0.2, yaw: -0.2, thighL: -0.9, thighR: -0.9, shinL: 1.4, shinR: 1.4 }],
  [2.95, { reachL: 1, reachR: 1, nod: -0.25, bend: -0.1, yaw: -0.3, thighL: 0.2, thighR: 0.05, footL: 0.6, footR: 0.6 }],
  [3.2, { ...TUCK, nod: -0.1, bend: 0.12, armLz: 1.75, armRz: -1.75, foreLz: 0.5, foreRz: -0.5, yaw: -0.35 }],
  [3.45, { ...SEATED, thighL: -1.0, thighR: -1.15, shinL: 0.7, shinR: 0.8, armLz: 1.9, armRz: -1.9, foreLz: 0.3, foreRz: -0.3, nod: 0.15, yaw: -0.4 }],
  [3.62, { ...SEATED, bend: 0.28, nod: 0.22, armLz: 0.5, armRz: -0.5, squash: 0.93, yaw: -0.42, shinL: 1.0, shinR: 1.1 }],
  [3.95, { ...SEATED, bend: -0.12, nod: -0.1, armLx: 0.25, armRx: 0.25, armLz: 0.12, armRz: -0.12, yaw: -0.4 }],
  [4.35, { ...SEATED, yaw: -0.4 }]
];
/* Height during the entrance: pull-up, a look around, dip, jump, sit. */
function enterHeight(t) {
  const hang = -6.35, low = -7.6;
  if (t < 0.55) return mix(-12.5, low, smooth(t / 0.55));
  if (t < 1.0) return mix(low, hang, smooth((t - 0.55) / 0.45));
  if (t < 2.45) return hang + 0.08 * Math.sin((t - 1) * 5);
  if (t < 2.72) return mix(hang, -7.9, smooth((t - 2.45) / 0.27));
  // One push and gravity: up over the edge, down onto it.
  const T = 0.9, q = (t - 2.72) / T;
  if (q < 1) {
    const top = 0.9, up = 0.6;
    return q < up ? mix(top, -7.9, Math.pow(1 - q / up, 2)) : mix(top, SEAT, Math.pow((q - up) / (1 - up), 2));
  }
  const s = t - 3.62;
  return SEAT - 0.22 * Math.exp(-s * 7) * Math.sin(s * 16);
}

/* Walking. A sole swings back LEG * sin(angle) from the hip, so the page can
   move the figure exactly as far as the planted foot pushes it. */
const LEG = 2.3, STEP = 0.58, PACE = 6.4, WALK_YAW = 1.12;
/* One leg through its cycle: planted for half a turn, then lifted forward. */
function leg(phase, size) {
  const q = ((phase / (Math.PI * 2)) % 1 + 1) % 1 * 2;
  if (q < 1) {
    const thigh = -Math.asin(Math.sin(size) * (1 - 2 * q));
    const shin = 0.16 * bump(q, 0, 0.5) + 0.35 * smooth((q - 0.75) / 0.25) * size / STEP;
    return { thigh, shin, foot: mix(-thigh - shin, 0.15, smooth((q - 0.7) / 0.3)) };
  }
  const f = q - 1;
  return { thigh: mix(size, -size, smooth(f / 0.9)) - 0.25 * size * bump(f, 0.1, 0.9), shin: mix(0.35 * size / STEP, 0, smooth(f)) + 1.9 * size * bump(f, 0, 0.85), foot: mix(0.15, size * 0.8, smooth(f)) };
}
/* Up off the ground and down behind the edge it stands on. */
const CROUCH = 0.3, HOP = 15.5, FALL = 55;
const hop = (t) => HOP * t - FALL * t * t / 2;
const LEAVE = [
  [0, { yaw: 0.2 }],
  [CROUCH - 0.02, { yaw: 0, thighL: -0.95, thighR: -0.95, shinL: 1.5, shinR: 1.5, footL: -0.55, footR: -0.55, splayL: 0.15, splayR: -0.15, bend: 0.4, nod: 0.15, armLx: 0.9, armRx: 0.9 }],
  [CROUCH + 0.2, { bend: -0.1, nod: -0.15, thighL: 0.15, thighR: 0.05, footL: 0.6, footR: 0.6, armLz: 1.6, armRz: -1.6, foreLz: 0.6, foreRz: -0.6, squash: 1.04 }],
  [CROUCH + 0.5, { nod: 0.15, thighL: -0.7, thighR: -0.5, shinL: 0.8, shinR: 0.9, armLz: 1.7, armRz: -1.7, foreLz: 0.6, foreRz: -0.6 }]
];
/* A small party: up from behind the edge, two jumps, a raised fist. */
const UP = { armLz: 1.6, armRz: -1.6, foreLz: 0.65, foreRz: -0.65 };
const KNEES = { thighL: -0.85, thighR: -0.85, shinL: 1.35, shinR: 1.35, footL: -0.5, footR: -0.5, splayL: 0.18, splayR: -0.18, bend: 0.32 };
const CHEER = [
  [0, { ...UP }],
  [0.35, { ...UP, nod: -0.1 }],
  [0.62, { ...UP, thighL: -0.3, thighR: -0.3, shinL: 0.3, shinR: 0.3 }],
  [0.8, { ...KNEES, armLz: 0.9, armRz: -0.9 }],
  [1.02, { ...KNEES, armLx: 0.8, armRx: 0.8 }],
  [1.24, { ...UP, thighL: 0.45, thighR: -0.9, shinL: 0.9, shinR: 1.1, nod: -0.2, yaw: 0.35 }],
  [1.55, { ...UP, yaw: 0.2 }],
  [1.7, { ...KNEES, armLx: 0.8, armRx: 0.8 }],
  [1.92, { ...UP, thighL: -0.9, thighR: 0.45, shinL: 1.1, shinR: 0.9, nod: -0.2, yaw: -0.35 }],
  [2.23, { ...UP, yaw: -0.2 }],
  [2.4, { ...KNEES, armRz: -0.3, armLz: 0.5 }],
  [2.62, { armRz: -1.75, foreRz: -0.55, armLz: 0.15, lean: 0.1, tip: 0.1, nod: -0.15 }],
  [2.82, { armRz: -1.15, foreRz: -1.35, armLz: 0.2, lean: 0.03, tip: 0.05, bend: 0.1 }],
  [3.0, { armRz: -1.75, foreRz: -0.55, armLz: 0.15, lean: 0.1, tip: 0.1, nod: -0.15 }],
  [3.4, { armRz: -1.7, foreRz: -0.6, armLz: 0.15, lean: 0.08, tip: 0.1, nod: -0.1 }]
];
const APEX = 0.42;
function cheerHeight(t) {
  if (t < APEX) return mix(2.6, -12.5, Math.pow(1 - t / APEX, 2));
  if (t < APEX + 0.25) return mix(2.6, 0, Math.pow((t - APEX) / 0.25, 2));
  for (const at of [1.04, 1.72]) {
    const q = (t - at) / 0.52;
    if (q > 0 && q < 1) return 2.3 * 4 * q * (1 - q);
  }
  return 0;
}

export class Mascot {
  static async load(canvas, base) {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const file = await loader.loadAsync(base + "mascot.glb");
    return new Mascot(canvas, file.scene);
  }

  constructor(canvas, model) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "low-power" });
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.setClearColor(0, 0);
    const scene = this.scene = new Scene();
    scene.environment = studio(this.renderer);
    scene.environmentIntensity = 1;
    scene.add(new HemisphereLight("#ffffff", "#8a7566", 0.55));
    const key = new DirectionalLight("#fff4ea", 1.5);
    key.position.set(-4, 7, 8);
    const rim = new DirectionalLight("#dfe8ff", 0.8);
    rim.position.set(8, 4, -3);
    scene.add(key, rim);
    this.camera = new OrthographicCamera(FRAME.left, FRAME.right, FRAME.top, FRAME.bottom, 0, 80);
    this.camera.position.z = 40;

    dress(model);
    this.model = model;
    this.root = new Group();
    this.root.add(model);
    scene.add(this.root);
    // Hides whatever is behind the card, without drawing anything.
    this.card = new Mesh(new PlaneGeometry(40, 30), new MeshBasicMaterial({ colorWrite: false }));
    this.card.position.set(0, -15, -1);
    this.card.renderOrder = -1;
    scene.add(this.card);
    this.chute = new Parachute();
    scene.add(this.chute.group);

    this.bones = {};
    model.updateMatrixWorld(true);
    model.traverse((b) => {
      if (!b.isBone) return;
      this.bones[b.name] = {
        node: b,
        rest: b.getWorldQuaternion(new Quaternion()),
        at: b.getWorldPosition(new Vector3()),
        turn: new Quaternion(), // rotation from the rest pose, in figure space
        parent: b.parent && b.parent.isBone ? b.parent.name : null,
        base: b.position.clone()
      };
    });
    this.armBase = model.quaternion.clone();
    this.pose = { ...REST };
    this.speed = {};
    for (const n in REST) this.speed[n] = 0;
    this.y = -12.5;
    this.x = 0;
    this.scene_ = "wait";
    this.t = 0;
    this.time = 0;
    this.nextBlink = 2;
    this.blink = 0;
    this.drive = 0; // how fast the page is moving, for the flight
    this.sway = 0;
    this.swaySpeed = 0;
    this.string = 0;
    this.stringSpeed = 0;
    this.open = 0;
    this.fall = 0;
    this.walked = 0; // how far the walk has gone, for the page to follow
    this.toWalk = 0;
    this.phase = 0;
    this.pace = 0;
    this.lastY = this.y;
    this.hands = [new Vector3(), new Vector3()];
    this.hips = [new Vector3(), new Vector3()];
    this.card.visible = false;
    this.e = new Euler(); this.q = new Quaternion(); this.v = new Vector3(); this.w = new Vector3(); this.u = new Vector3();
  }

  size(width, ratio) {
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, width * HEIGHT / WIDTH, false);
  }

  play(name) {
    this.scene_ = name;
    this.t = 0;
    this.fromY = this.y;
    this.card.visible = name === "enter" || name === "sit" || name === "leave" || name === "cheer";
    if (name === "walk") { this.walked = this.pace = 0; this.phase = Math.PI * 0.5; }
    if (name === "drop") { this.open = 1; this.y = 0; Object.assign(this.pose, REST); }
  }
  get playing() { return this.scene_; }

  /* What the character wants to do right now. */
  target() {
    const t = this.t, T = this.time;
    switch (this.scene_) {
      case "enter": {
        this.y = enterHeight(t);
        if (t > 4.3) { this.scene_ = "sit"; this.t = 0; }
        return track(ENTER, t);
      }
      case "sit": {
        this.y = SEAT;
        const p = { ...REST, ...SEATED, yaw: -0.4 };
        // Legs swing in turn, in waves, as anyone's do on a high wall.
        const swing = 0.32 + 0.16 * Math.sin(T * 0.7);
        p.shinL += -swing * Math.max(-0.35, Math.sin(T * 3.1));
        p.shinR += -swing * Math.max(-0.35, Math.sin(T * 3.1 + Math.PI));
        p.bend += 0.025 * Math.sin(T * 1.7);
        p.lean = 0.05 * Math.sin(T * 0.9);
        p.turn = 0.3 * Math.sin(T * 0.55) + 0.12 * Math.sin(T * 1.3);
        p.tip = 0.09 * Math.sin(T * 0.8 + 1);
        p.nod = 0.06 * Math.sin(T * 1.1);
        p.armLx = p.armRx = 0.12;
        this.hello(p, t, 0.3, 1);
        this.hello(p, (t % 11), 9, -1);
        return p;
      }
      case "jump": {
        // Crouch forward, throw the arms back, spring off the edge.
        const s = this.fromY;
        this.y = t < 0.24 ? s - 0.35 * smooth(t / 0.24) : mix(s - 0.35, 0, smooth((t - 0.24) / 0.5)) + 2.1 * bump(t, 0.24, 0.95);
        this.open = t < 0.5 ? 0 : this.inflate((t - 0.5) / 0.75);
        if (t > 1.5) { this.scene_ = "fly"; this.t = 0; this.open = 1; }
        return track([
          [0, { ...SEATED, yaw: -0.4 }],
          [0.22, { ...SEATED, yaw: -0.3, bend: 0.5, nod: 0.25, armLx: 1.1, armRx: 1.1, thighL: -1.25, thighR: -1.25, squash: 0.95 }],
          [0.48, { yaw: 0, bend: -0.2, nod: -0.3, armLz: 1.9, armRz: -1.9, foreLz: 0.4, foreRz: -0.4, thighL: 0.35, thighR: 0.1, shinL: 0.25, shinR: 0.5, footL: 0.6, footR: 0.6, squash: 1.05 }],
          [0.78, { yaw: 0.2, bend: 0.25, nod: 0.2, reachL: 1, reachR: 1, thighL: -1.1, thighR: -0.9, shinL: 1.0, shinR: 1.2 }],
          [1.1, { yaw: 0.2, bend: -0.1, nod: -0.35, reachL: 1, reachR: 1, thighL: 0.35, thighR: 0.2, shinL: 0.5, shinR: 0.6 }],
          [1.5, { yaw: 0.2, reachL: 1, reachR: 1, thighL: -0.3, thighR: -0.1, shinL: 0.4, shinR: 0.3 }]
        ], t);
      }
      case "drop":
      case "fly": {
        this.y = 0;
        this.open = 1;
        this.fall = 0;
        const run = clamp(this.drive);
        const beat = T * 5.2;
        const kick = 0.32 + 0.4 * run + 0.22 * smooth(Math.sin(T * 0.6) * 2 - 0.6);
        const p = { ...REST, reachL: 1, reachR: 1 };
        p.yaw = 0.5 * Math.sin(T * 0.5);
        p.thighL = -0.35 - kick * Math.sin(beat);
        p.thighR = -0.35 + kick * Math.sin(beat);
        p.shinL = 0.5 + kick * 0.8 * Math.cos(beat);
        p.shinR = 0.5 - kick * 0.8 * Math.cos(beat);
        p.footL = p.footR = 0.35;
        p.splayL = 0.1; p.splayR = -0.1;
        p.lean = -this.sway * 0.9;
        p.bend = 0.06 * Math.sin(T * 1.4) + 0.12 * run;
        p.nod = 0.16 + 0.12 * Math.sin(T * 0.75);
        p.turn = 0.4 * Math.sin(T * 0.83 + 1);
        p.tip = 0.1 * Math.sin(T * 1.1);
        p.lookY = -0.05;
        return p;
      }
      case "land": {
        // Legs reach for the ground, the knees take the weight, up again.
        this.y = 0;
        this.open = 1;
        this.fall = clamp((t - 0.5) / 1.5);
        if (t > 3.2) { this.scene_ = "stand"; this.t = 0; }
        return track([
          [0, { reachL: 1, reachR: 1, thighL: -0.45, thighR: -0.3, shinL: 0.35, shinR: 0.2, nod: 0.3 }],
          [0.45, { reachL: 1, reachR: 1, thighL: -0.3, thighR: -0.3, shinL: 0.15, shinR: 0.15, nod: 0.35, footL: 0.1, footR: 0.1 }],
          [0.68, { thighL: -1.15, thighR: -1.15, shinL: 1.75, shinR: 1.75, footL: -0.6, footR: -0.6, splayL: 0.22, splayR: -0.22, bend: 0.5, nod: 0.05, armLz: 1.0, armRz: -1.0, armLx: 0.3, armRx: 0.3, squash: 0.95 }],
          [1.0, { thighL: -0.7, thighR: -0.7, shinL: 1.1, shinR: 1.1, footL: -0.4, footR: -0.4, splayL: 0.15, splayR: -0.15, bend: 0.25, nod: -0.05, armLz: 1.25, armRz: -1.25 }],
          [1.4, { bend: -0.12, nod: -0.12, armLz: 1.95, armRz: -1.95, foreLz: 0.35, foreRz: -0.35, squash: 1.03 }],
          [1.75, { bend: -0.08, nod: -0.1, armLz: 1.8, armRz: -1.8, foreLz: 0.6, foreRz: -0.6 }],
          [2.3, { yaw: 0.25 }],
          [3.2, { yaw: 0.32 }]
        ], t);
      }
      case "stand": {
        this.y = 0;
        this.open = 0;
        this.fall = 1;
        const p = { ...REST, yaw: 0.32 };
        const w = Math.sin(T * 0.8);
        p.lean = 0.045 * w;
        p.roll = -0.025 * w;
        p.bend = 0.025 * Math.sin(T * 1.7);
        p.turn = 0.28 * Math.sin(T * 0.5) - 0.05;
        p.tip = 0.08 * Math.sin(T * 0.7 + 2);
        // Now and then it looks down at the button under its feet.
        const peek = smooth(Math.sin(T * 0.42) * 3 - 1.8);
        p.nod = 0.03 * Math.sin(T * 1.1) + 0.32 * peek;
        p.turn = mix(p.turn, -0.1, peek);
        p.armLx = 0.1 * Math.sin(T * 1.7);
        p.armRx = -0.1 * Math.sin(T * 1.7);
        p.armLz = 0.06 + 0.04 * Math.sin(T * 1.7);
        p.armRz = -p.armLz;
        this.hello(p, t, 0.1, 1);
        this.hello(p, (t % 13), 10, 1);
        return p;
      }
      case "walk": {
        // To the viewer's right, toWalk units; then it turns to face us.
        this.y = 0;
        const left = this.toWalk - this.walked, dt = this.dt;
        const want = t < 0.22 || left <= 0.02 ? 0 : Math.min(PACE, Math.sqrt(2 * 14 * left));
        this.pace = Math.min(want, this.pace + 18 * dt);
        this.walked = Math.min(this.toWalk, this.walked + this.pace * dt);
        const go = this.pace / PACE, size = STEP * (0.3 + 0.7 * go);
        this.phase += Math.PI * this.pace * dt / (2 * LEG * Math.sin(size) * Math.sin(WALK_YAW));
        if (left <= 0.02) return { ...REST, yaw: 0.2, armLz: 0.06, armRz: -0.06 };
        const p = { ...REST, yaw: WALK_YAW * smooth(t / 0.3) };
        const lead = this.phase + 0.05 * this.pace / PACE * 6; // the springs run a little late
        const l = leg(lead, size), r = leg(lead + Math.PI, size), k = smooth(go * 2);
        p.thighL = l.thigh * k; p.shinL = l.shin * k; p.footL = l.foot * k;
        p.thighR = r.thigh * k; p.shinR = r.shin * k; p.footR = r.foot * k;
        const w = Math.cos(lead) * k; // 1: left foot forward
        p.armLx = 0.62 * w; p.armRx = -0.62 * w;
        p.foreLx = -0.35 - 0.25 * Math.max(0, -w); p.foreRx = -0.35 - 0.25 * Math.max(0, w);
        p.armLz = 0.1; p.armRz = -0.1;
        p.twist = 0.13 * w;
        p.roll = 0.035 * Math.sin(lead) * k;
        p.bend = 0.07 * k;
        p.turn = -0.35 + 0.1 * Math.sin(T * 1.3); // it looks where we are as it goes
        p.nod = 0.04 * Math.cos(lead * 2);
        return p;
      }
      case "leave": {
        this.y = t < CROUCH ? 0 : Math.max(-12.5, hop(t - CROUCH));
        if (t > CROUCH && this.y <= -12.5) this.scene_ = "gone";
        return track(LEAVE, t);
      }
      case "cheer": {
        this.y = cheerHeight(t);
        if (t > 3.4) this.play("leave");
        return track(CHEER, t);
      }
      default:
        this.y = -12.5;
        return { ...REST };
    }
  }

  /* A wave of the hand that lasts 1.7 s from `at`. side 1 is its left. */
  hello(p, t, at, side) {
    const k = smooth((t - at) / 0.3) * (1 - smooth((t - at - 1.4) / 0.3));
    if (k <= 0) return;
    const s = side > 0 ? "L" : "R";
    p["arm" + s + "z"] = mix(p["arm" + s + "z"], side * 1.3, k);
    p["fore" + s + "z"] = mix(p["fore" + s + "z"], side * (1.15 + 0.45 * Math.sin((t - at) * 13)), k);
    p["fore" + s + "x"] = mix(p["fore" + s + "x"], 0, k);
    p.tip = mix(p.tip, -side * 0.16, k);
    p.nod = mix(p.nod, -0.06, k);
    p.turn = mix(p.turn, 0, k);
    p.lean = mix(p.lean, -side * 0.08, k);
  }

  /* Cloth catching air: a slow start, a snap, and a small rebound. */
  inflate(q) {
    q = clamp(q);
    return q < 0.25 ? 0.16 * smooth(q / 0.25) : mix(0.16, 1, smooth((q - 0.25) / 0.4)) + 0.1 * bump(q, 0.55, 1);
  }

  step(dt) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    this.t += dt;
    this.dt = dt;
    const want = this.target();
    // Every joint chases its target on a soft spring, so parts overlap and
    // settle instead of stopping together.
    const n = 3, h = dt / n;
    for (const k in REST) {
      const quick = k.startsWith("reach") || k === "squash";
      const f = quick ? 26 : this.scene_ === "walk" && /^(thigh|shin|foot)/.test(k) ? 40 : k === "nod" || k === "turn" || k === "tip" ? 13 : 17;
      const z = quick || f === 40 ? 1 : 0.62;
      for (let i = 0; i < n; i++) {
        this.speed[k] += ((want[k] - this.pose[k]) * f * f - 2 * z * f * this.speed[k]) * h;
        this.pose[k] += this.speed[k] * h;
      }
    }
    // Pendulum under the canopy, pushed by the scroll.
    const air = this.scene_ === "fly" || this.scene_ === "drop" || this.scene_ === "jump";
    const push = air ? 0.05 * Math.sin(this.time * 1.25) + (this.pushX || 0) : 0;
    for (let i = 0; i < n; i++) {
      this.swaySpeed += ((push - this.sway) * 9 - this.swaySpeed * (air ? 1.6 : 7)) * h;
      this.sway += this.swaySpeed * h;
    }
    // The cords on the chest swing with the ups and downs.
    const vy = (this.y - this.lastY) / Math.max(dt, 0.001);
    this.lastY = this.y;
    const pull = clamp(-vy * 0.05, -0.2, 1.1) + this.pose.bend * 0.5;
    for (let i = 0; i < n; i++) {
      this.stringSpeed += ((pull - this.string) * 160 - this.stringSpeed * 9) * h;
      this.string += this.stringSpeed * h;
    }
    if (this.time > this.nextBlink) {
      this.blink = 1;
      this.nextBlink = this.time + 1.6 + 3 * Math.abs(Math.sin(this.time * 12.9898));
    }
    this.blink = Math.max(0, this.blink - dt / 0.16);
  }

  /* Turn a joint by an angle set, on top of its parent's turn. */
  joint(name, x, y, z) {
    const b = this.bones[name];
    b.turn.setFromEuler(this.e.set(x, y, z, "YXZ"));
    if (b.parent) b.turn.premultiply(this.bones[b.parent].turn);
  }
  /* Where a point of the rest figure is now, following one joint. */
  place(name, point, out) {
    const chain = [];
    for (let k = name; k; k = this.bones[k].parent) chain.push(k);
    out.copy(point);
    for (const k of chain) {
      const b = this.bones[k], up = b.parent && this.bones[b.parent];
      // local turn = parent's turn undone, then this one
      this.q.copy(b.turn);
      if (up) this.q.premultiply(this.w4.copy(up.turn).invert());
      out.sub(b.at).applyQuaternion(this.q).add(b.at);
    }
    return out;
  }
  /* Two-joint reach: bends shoulder and elbow so the hand gets to a point. */
  reach(s, goal, weight) {
    const A = this.bones["arm" + s], F = this.bones["fore" + s], H = this.bones["hand" + s];
    const side = s === "L" ? 1 : -1;
    const shoulder = this.place("chest", A.at, new Vector3());
    const a = A.at.distanceTo(F.at), b = F.at.distanceTo(H.at) + 0.35;
    const dir = goal.clone().sub(shoulder);
    const d = clamp(dir.length(), 0.5, (a + b) * 0.995);
    dir.normalize();
    const bend = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
    // Elbows point outward and a little down.
    const pole = new Vector3(side, -0.35, -0.2);
    pole.addScaledVector(dir, -pole.dot(dir)).normalize();
    const up = dir.clone().multiplyScalar(Math.cos(bend)).addScaledVector(pole, Math.sin(bend));
    const elbow = shoulder.clone().addScaledVector(up, a);
    const fore = shoulder.clone().addScaledVector(dir, d).sub(elbow).normalize();
    const q1 = new Quaternion().setFromUnitVectors(F.at.clone().sub(A.at).normalize(), up);
    const q2 = new Quaternion().setFromUnitVectors(H.at.clone().sub(F.at).normalize(), fore);
    A.turn.slerp(q1, weight);
    F.turn.slerp(q2, weight);
    H.turn.copy(F.turn);
  }

  draw() {
    const p = this.pose, air = this.scene_;
    this.w4 = this.w4 || new Quaternion();
    this.joint("hips", 0, 0, 0);
    this.joint("chest", p.bend, p.twist, p.lean);
    this.joint("head", p.nod - p.bend * 0.6, p.turn, p.tip - p.lean * 0.5);
    this.joint("armL", p.armLx, 0, p.armLz);
    this.joint("foreL", p.foreLx, 0, p.foreLz - ELBOW);
    this.joint("handL", 0, 0, 0);
    this.joint("armR", p.armRx, 0, p.armRz);
    this.joint("foreR", p.foreRx, 0, p.foreRz + ELBOW);
    this.joint("handR", 0, 0, 0);
    for (const s of ["L", "R"]) {
      this.joint("thigh" + s, p["thigh" + s], p["splay" + s], 0);
      this.joint("shin" + s, p["shin" + s], 0, 0);
      this.joint("foot" + s, p["foot" + s], 0, 0);
      this.joint("eye" + s, 0, 0, 0);
      this.joint("string" + s, -this.string * 0.5 - Math.max(0, p.bend) * 0.8, 0, -p.lean);
    }
    // Feet stay on the ground while the knees bend.
    let drop = 0;
    const grounded = air === "walk" || (air === "leave" && this.t < CROUCH) || (air === "cheer" && this.y === 0 && this.t > APEX);
    if (air === "land" || air === "stand" || grounded) {
      const low = Math.min(this.sole("L"), this.sole("R"));
      drop = -low * (air === "land" ? smooth((this.t - 0.4) / 0.15) : 1);
    }
    const y = this.y + drop;
    const swing = this.sway;
    this.root.position.set(0, y, this.behind(air) ? -8 : 0);
    this.root.rotation.set(p.pitch, p.yaw, p.roll + swing * 0.7, "ZYX");
    this.root.scale.set(1 / Math.sqrt(p.squash), p.squash, 1 / Math.sqrt(p.squash));
    this.root.updateMatrixWorld(true);

    if (p.reachL > 0.01 || p.reachR > 0.01) {
      for (const s of ["L", "R"]) {
        const w = clamp(p["reach" + s]), side = s === "L" ? 1 : -1;
        if (w <= 0.01) continue;
        // The card's edge in the hero, the risers in the air.
        const g = new Vector3();
        if (air === "enter") {
          g.set(side * 3.15, 0.32, this.root.position.z + 1.6);
          this.root.worldToLocal(g);
        } else g.set(side * 3.35, 7.1, 0.5);
        this.reach(s, g, w);
      }
    }
    for (const n in this.bones) {
      const b = this.bones[n];
      this.q.copy(b.turn).multiply(b.rest);
      if (b.parent) {
        const u = this.bones[b.parent];
        this.w4.copy(u.turn).multiply(u.rest).invert();
      } else this.w4.copy(b.node.parent.getWorldQuaternion(new Quaternion())).premultiply(this.root.getWorldQuaternion(new Quaternion()).invert()).invert();
      b.node.quaternion.copy(this.w4.multiply(this.q));
    }
    const lid = 1 - 0.94 * Math.sin(Math.PI * clamp(this.blink));
    for (const s of ["L", "R"]) {
      const e = this.bones["eye" + s];
      e.node.scale.set(1, lid, 1);
      e.node.position.copy(e.base);
      e.node.position.x += p.lookX;
    }
    this.root.updateMatrixWorld(true);
    ["L", "R"].forEach((s, i) => {
      this.bones["hand" + s].node.getWorldPosition(this.hands[i]);
      this.bones["arm" + s].node.getWorldPosition(this.hips[i]);
      this.hands[i].y += 0.35;
    });
    this.chute.update(this.time, air === "fly" || air === "drop" || air === "jump" || air === "land" ? this.open : 0, air === "land" ? this.fall : 0, this.hands, this.hips, -swing);
    this.renderer.render(this.scene, this.camera);
  }
  /* Behind the card until the top of the jump. */
  behind(name) { return name === "wait" || name === "gone" || (name === "enter" && this.t < 3.24) || (name === "leave" && this.t > CROUCH + HOP / FALL) || (name === "cheer" && this.t < APEX); }
  /* Gives the graphics memory back. */
  dispose() {
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
  /* Height of a sole in the current pose, for planting the feet. */
  sole(s) {
    const x = this.bones["foot" + s].at.x;
    let low = 9;
    for (const z of [-0.45, 0.75]) low = Math.min(low, this.place("foot" + s, this.v.set(x, 0.02, z), this.u).y);
    return low;
  }
}

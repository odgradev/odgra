// The Odgra globe: a sphere cut into eight worlds, one of them alive. Ray marched in a single
// WebGL2 fragment shader and drawn in scan lines. Frames are drawn only while something moves.
const FRAGMENT = `#version 300 es
precision highp float;
out vec4 color;
uniform float size;
uniform mat3 turn;
uniform float gap;
uniform float rise;

float smax(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.) / k;
  return max(a, b) + h * h * k * .25;
}
// Distance to the globe. y is 1 on the living octant. Each octant is a ball cut by three planes.
vec2 map(vec3 p) {
  p = turn * p;
  float alive = p.x > 0. && p.y > 0. && p.z > 0. ? 1. : 0.;
  vec3 q = abs(p) - (alive > .5 ? gap + rise : gap);
  float d = smax(length(q) - 1., -min(q.x, min(q.y, q.z)), .06);
  return vec2(d * .6, alive);
}
vec3 normal(vec3 p) {
  vec2 e = vec2(.0015, 0);
  return normalize(vec3(map(p + e.xyy).x - map(p - e.xyy).x, map(p + e.yxy).x - map(p - e.yxy).x,
                        map(p + e.yyx).x - map(p - e.yyx).x));
}
// A soft rectangular studio light, seen in the reflection.
float panel(vec3 r, vec3 d, vec3 up, vec2 half_size, float blur) {
  d = normalize(d);
  vec3 x = normalize(cross(up, d)), y = cross(d, x);
  float z = dot(r, d);
  if (z <= 0.) return 0.;
  vec2 q = abs(vec2(dot(r, x), dot(r, y)) / z) - half_size;
  return smoothstep(blur, -blur, max(q.x, q.y));
}
float studio(vec3 r) {
  return .04 + .05 * r.y + 2.3 * panel(r, vec3(-.6, 1., .8), vec3(0, 0, 1), vec2(.55, .3), .12) +
         1.1 * panel(r, vec3(1., .15, .5), vec3(0, 1, 0), vec2(.12, .9), .08) +
         .5 * panel(r, vec3(-1., -.2, .3), vec3(0, 1, 0), vec2(.1, .8), .1);
}
vec4 shade(vec2 f) {
  vec3 eye = vec3(0, 0, 6.2), ray = normalize(vec3(f, -3.8));
  float t = 3.6;
  vec2 h;
  bool hit = false;
  for (int i = 0; i < 130; i++) {
    h = map(eye + ray * t);
    if (h.x < .0012) { hit = true; break; }
    t += h.x;
    if (t > 8.6) break;
  }
  if (!hit) return vec4(0);
  vec3 p = eye + ray * t, n = normal(p), r = reflect(ray, n);
  float shadow = 0.;
  for (int i = 1; i < 5; i++) {
    float s = float(i) * .08;
    shadow += (s - map(p + n * s).x / .6) / float(i * i + 1);
  }
  float open = clamp(1. - 1.6 * shadow, 0., 1.);
  float edge = pow(1. - max(dot(n, -ray), 0.), 5.);
  float lit = max(dot(n, normalize(vec3(-.5, 1., .8))), 0.);
  float light = studio(r);
  vec3 dark = vec3(.05) + .09 * lit + light * (.14 + .7 * edge) * vec3(.95, .98, 1.);
  vec3 kept = vec3(.70, .72, .75) * (.3 + .9 * lit) + light * (.25 + .5 * edge);
  return vec4(mix(dark, kept, h.y) * (.25 + .75 * open), 1.);
}
void main() {
  vec4 sum = vec4(0);
  for (int i = 0; i < 4; i++) {
    vec2 j = vec2(i % 2, i / 2) * .5 + .25;
    sum += shade((floor(gl_FragCoord.xy) + j) / size * 2. - 1.);
  }
  sum /= 4.;
  vec3 c = sum.rgb * (1. + sum.rgb * .25) / (1. + sum.rgb * .55);
  // Scan lines: the globe is drawn as rows of light with dark gaps, like the rest of the page.
  float period = max(4., floor(size / 110.));
  float on = step(mod(gl_FragCoord.y, period), period * .5);
  color = vec4(pow(c, vec3(1. / 2.2)) * mix(1., sum.a, step(sum.a, .999)), sum.a) * on;
}`;
const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID % 2, gl_VertexID / 2) * 4. - 1., 0, 1); }`;

const REST = { yaw: -0.695, pitch: -0.53 };
const ease = (x) => 1 - (1 - x) ** 4;

function matrix(yaw, pitch) {
  const [a, b, c, d] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  // column-major: pitch around x, then yaw around y
  return [a, 0, b, -b * d, c, a * d, -b * c, -d, a * c];
}

export function globe(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const at = Object.fromEntries(
    ["size", "turn", "gap", "rise"].map((n) => [n, gl.getUniformLocation(program, n)]),
  );
  const state = { ...REST, gap: 0.045, rise: 0.16 };
  let queued = 0,
    motion = null,
    cost = 0;

  const draw = (now) => {
    queued = 0;
    if (motion) {
      const x = Math.min(1, (now - motion.start) / motion.ms);
      for (const k in motion.to)
        state[k] = motion.from[k] + (motion.to[k] - motion.from[k]) * ease(x);
      if (x === 1) {
        const { done } = motion;
        motion = null;
        done();
      }
    }
    // Slow graphics get fewer pixels while moving, never fewer frames.
    const full = Math.min(900, Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 1.5))),
      px = Math.max(160, motion && cost > 24 ? full >> 1 : full);
    if (canvas.width !== px) canvas.width = canvas.height = px;
    gl.viewport(0, 0, px, px);
    gl.uniform1f(at.size, px);
    gl.uniformMatrix3fv(at.turn, false, matrix(state.yaw, state.pitch));
    gl.uniform1f(at.gap, state.gap);
    gl.uniform1f(at.rise, state.rise);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (motion) {
      cost = motion.last ? cost * 0.8 + (now - motion.last) * 0.2 : cost;
      motion.last = now;
      redraw();
    }
  };
  const redraw = () => (queued ||= requestAnimationFrame(draw));
  const move = (to, ms) =>
    new Promise((done) => {
      motion?.done();
      motion = {
        from: Object.fromEntries(Object.keys(to).map((k) => [k, state[k]])),
        to,
        ms: matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : ms,
        start: performance.now(),
        done,
      };
      redraw();
    });

  let grip = null;
  canvas.addEventListener("pointerdown", (e) => {
    grip = { x: e.clientX, y: e.clientY, ...state, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!grip) return;
    const k = 4 / canvas.clientWidth;
    if (Math.hypot(e.clientX - grip.x, e.clientY - grip.y) > 4) grip.moved = true;
    state.yaw = grip.yaw + (e.clientX - grip.x) * k;
    state.pitch = Math.max(-1.3, Math.min(1.3, grip.pitch - (e.clientY - grip.y) * k));
    redraw();
  });
  const release = () => {
    if (!grip) return;
    grip = null;
    const turns = Math.round((state.yaw - REST.yaw) / (2 * Math.PI)) * 2 * Math.PI;
    move({ yaw: REST.yaw + turns, pitch: REST.pitch }, 900);
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  new ResizeObserver(redraw).observe(canvas);
  canvas.addEventListener("webglcontextlost", () => canvas.classList.add("lost"));

  return {
    state,
    open: () => move({ gap: 0.3, rise: 0.12 }, 900),
    close: () => move({ gap: 0.045, rise: 0.16 }, 900),
    intro: async () => {
      Object.assign(state, { gap: 0, rise: 0, yaw: REST.yaw - 1.2 });
      await move({ yaw: REST.yaw - 0.4 }, 500);
      await move({ gap: 0.3, rise: 0.12, yaw: REST.yaw }, 1300);
      await move({ gap: 0.045, rise: 0.16 }, 1000);
    },
  };
}

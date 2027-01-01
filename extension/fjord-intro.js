// The three outlines and the cutout use mark.svg's 64-unit coordinate system.
function arc(cx, cy, radius, from, to, clockwise, count) {
  const start = Math.atan2(from[1] - cy, from[0] - cx);
  let span = Math.atan2(to[1] - cy, to[0] - cx) - start;
  if (clockwise && span < 0) span += 2 * Math.PI;
  if (!clockwise && span > 0) span -= 2 * Math.PI;
  return Array.from({length: count + 1}, (_, i) => {
    const angle = start + span * i / count;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });
}

function curve(a, b, c) {
  return Array.from({length: 13}, (_, i) => {
    const t = i / 12;
    return a.map((v, k) => (1-t)**2 * v + 2*t*(1-t)*b[k] + t*t*c[k]);
  });
}

const ring = [
  ...arc(30.17671, 31.22028, 28, [53, 15], [40, 5], true, 80),
  ...arc(32.11181, 31.88819, 16, [34, 16], [48, 30], false, 58),
];
const crest = [
  ...arc(31.9995, 31.83267, 28, [4, 32], [40, 5], true, 28),
  ...curve([34, 16], [20, 14], [16, 32]),
];
const needle = [...curve([58, 4], [62, 2], [60, 7]), [42, 39], [22, 43], [27, 23]];
const eye = [[34, 30], [29, 37], [37, 34]];

// Each boundary has an extruded wall and an inset, sloping machined edge.
// The eye runs in reverse winding so its inside wall receives light too.
function bevel(points, width) {
  const normals = points.map(([x, y], i) => {
    const [u, v] = points[(i+1) % points.length];
    const length = Math.hypot(u-x, v-y);
    return [(v-y)/length, (x-u)/length];
  });
  const inset = normals.map(([nx, ny], i) => {
    const [mx, my] = normals[(i+points.length-1) % points.length];
    const scale = width / Math.max(.45, 1 + nx*mx + ny*my);
    return [points[i][0] - scale*(nx+mx), points[i][1] - scale*(ny+my)];
  });
  return {points, normals, inset};
}

const dial = bevel(ring, .78);
const pointer = bevel(needle, .68);
const opening = bevel(eye, .38);

function draw(ctx, time) {
  // A damped turn into a front view, with the needle settling independently.
  const t = Math.min(1, time / 1150);
  const amplitude = (1-t)**3;
  const yaw = -1.24 * amplitude * Math.cos(t * 6.4);
  const pitch = .39 * amplitude;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cx = Math.cos(pitch), sx = Math.sin(pitch);
  const scale = ctx.canvas.width / 80 * (1 - .16 * amplitude);
  const center = ctx.canvas.width / 2;
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.save();
  ctx.translate(center, center);
  ctx.scale(scale, scale);
  ctx.lineWidth = .8 / scale;
  ctx.lineJoin = 'round';

  function prism(outlines, angle, z, depth, colors) {
    const c = Math.cos(angle), s = Math.sin(angle);
    function rotate(x, y, h) {
      const u = c*x - s*y, v = s*x + c*y;
      const w = cy*h - sy*u;
      return [cy*u + sy*h, cx*v - sx*w, sx*v + cx*w];
    }
    function project([x, y], height = z) {
      const [u, v, w] = rotate(x-32, y-32, height);
      const perspective = 155 / (155 - w);
      return [u * perspective, v * perspective];
    }
    function trace(points) {
      ctx.moveTo(...points[0]);
      for (let i=1; i<points.length; i++) ctx.lineTo(...points[i]);
      ctx.closePath();
    }
    function shade(start, end, stops) {
      const gradient = ctx.createLinearGradient(...project(start), ...project(end));
      stops.forEach(([at, color]) => gradient.addColorStop(at, color));
      ctx.fillStyle = gradient;
      ctx.fill();
    }

    // Near and far rims are projected separately. Use the projected triangle's
    // winding to skip facets facing away from the camera.
    const faces = [];
    for (const {points, normals, inset} of outlines) {
      const base = points.map(p => project(p, z-depth));
      const rim = points.map(p => project(p, z-.62));
      const top = inset.map(p => project(p));
      faces.push(top);
      for (let i=0; i<points.length; i++) {
        const j = (i+1) % points.length;
        const [nx, ny, nz] = rotate(...normals[i], 0);
        const diffuse = Math.max(0, -.44*nx - .81*ny + .38*nz);
        const specular = Math.max(0, -.52*nx - .74*ny + .42*nz)**16;
        function facet(a, b, color) {
          const [x, y] = a[i], [u, v] = a[j], [w, h] = b[j];
          if ((u-x)*(h-y) <= (v-y)*(w-x)) return;
          ctx.beginPath();
          trace([a[i], a[j], b[j], b[i]]);
          ctx.fillStyle = ctx.strokeStyle = color;
          ctx.fill();
          ctx.stroke();
        }
        facet(base, rim, 'hsl(222 71% ' + (16+22*diffuse+23*specular) + '%)');
        facet(rim, top, 'hsl(204 97% ' + (44+35*diffuse+20*specular) + '%)');
      }
    }

    ctx.save();
    ctx.beginPath();
    faces.forEach(trace);
    ctx.clip('evenodd');
    shade([19, 4], [45, 60], colors);
    ctx.beginPath();
    if (outlines.length === 1) {
      trace(crest.map(p => project(p)));
      shade([10, 4], [29, 33], [[0,'#a4f5ff'],[.47,'#57c6ff'],[1,'#257cf5']]);
    } else {
      trace([[22,43], [61,3], [68,17], [42,49]].map(p => project(p)));
      shade([58, 4], [28, 43], [[0,'#93e7ff'],[.48,'#428efe'],[1,'#2558cd']]);
    }
    const sweep = -46 + time * .101;
    ctx.beginPath();
    ctx.rect(-50, -50, 100, 100);
    shade([sweep-14,32], [sweep+14,43],
      [[0,'#acffff00'],[.43,'#c7ffff20'],[.55,'#edffff83'],[1,'#acffff00']]);
    ctx.restore();
  }

  prism([dial], -.53*amplitude, 0, 5, [[0,'#379bff'],[.55,'#286de1'],[1,'#343fae']]);
  prism([pointer, opening], 1.15*amplitude*Math.cos(8*t), 3.2, 3,
    [[0,'#b3f7ff'],[.52,'#67caff'],[1,'#3283f5']]);
  ctx.restore();
}

let playing = false;

// The caller can tie audio cleanup to the returned signal. No page controls
// are disabled or focused, and the first input still reaches its target.
export function playIntro() {
  if (playing || document.hidden || !document.body) return null;
  const motion = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  if (motion.matches) return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const overlay = document.createElement('div');
  overlay.className = 'fjord-intro';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.inert = true;
  const name = document.createElement('span');
  name.textContent = 'RustChrome';
  overlay.append(canvas, name);
  const controller = new AbortController();
  const {signal} = controller;
  let frame, timeout;
  function stop() {
    if (signal.aborted) return;
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
    overlay.remove();
    playing = false;
    controller.abort();
  }
  const options = {capture:true, passive:true, signal};
  for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'pagehide', 'blur']) {
    window.addEventListener(event, stop, options);
  }
  document.addEventListener('visibilitychange', stop, options);
  motion.addEventListener('change', stop, options);
  canvas.addEventListener('contextlost', stop, options);
  canvas.width = canvas.height = Math.min(810, Math.ceil(270 * Math.max(2, devicePixelRatio)));
  document.body.append(overlay);
  playing = true;
  const start = performance.now();
  timeout = setTimeout(stop, 1800);
  function paint(now) {
    if (signal.aborted) return;
    const time = Math.max(0, now-start);
    if (time >= 1800 || document.hidden) return stop();
    try {
      draw(ctx, time);
      if (time < 1250) frame = requestAnimationFrame(paint);
    } catch {
      stop();
    }
  }
  paint(start);
  return signal.aborted ? null : signal;
}

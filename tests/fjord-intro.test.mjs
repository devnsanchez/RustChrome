import test from 'node:test';
import assert from 'node:assert/strict';
import {playIntro} from '../extension/fjord-intro.js';

// Pure JS fixture. Record projected vertices, without opening a browser.
function fixture(t) {
  const children = new Set(), listeners = new Map(), frames = new Map(), timers = new Map();
  const target = () => ({
    addEventListener(type, fn, options) {
      assert.equal(options.passive, true);
      listeners.set(type, fn);
      options.signal.addEventListener('abort', () => listeners.delete(type), {once:true});
    },
  });
  let path;
  const faces = [];
  const ctx = {
    save(){}, restore(){}, clearRect(){ faces.length = 0 }, translate(){}, scale(){},
    beginPath(){ path = [] }, moveTo(...p){ path.push([p]) }, lineTo(...p){ path.at(-1).push(p) },
    closePath(){}, fill(){}, stroke(){}, rect(){},
    clip(rule){ assert.equal(rule, 'evenodd'); faces.push(path) },
    createLinearGradient(){ return {addColorStop(){}} },
  };
  const document = {
    ...target(), hidden:false, body:{append:node => children.add(node)},
    createElement(tag) {
      return {
        ...target(), tag, setAttribute(k,v){ this[k] = v },
        append(...nodes){ this.nodes = nodes }, remove(){ children.delete(this) },
        getContext(){ ctx.canvas = this; return ctx },
      };
    },
  };
  const media = {...target(), matches:false};
  const globals = {
    document, window:target(), devicePixelRatio:4, matchMedia:() => media,
    requestAnimationFrame:fn => frames.set(1,fn).size,
    cancelAnimationFrame:id => frames.delete(id),
  };
  Object.assign(globalThis, globals);
  t.after(() => { for (const key of Object.keys(globals)) delete globalThis[key] });
  t.mock.method(globalThis, 'setTimeout', (fn, delay) => timers.set(delay,fn) && delay);
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id));
  t.mock.method(performance, 'now', () => 0);
  function tick(time) {
    const fn = frames.get(1);
    frames.clear();
    fn(time);
  }
  function clean() {
    for (const group of [children, listeners, frames, timers]) assert.equal(group.size, 0);
  }
  return {children, listeners, faces, timers, tick, clean, document, media};
}

test('Fjord settles into a front-facing dial and hollow needle, then releases the overlay', t => {
  const {children, faces, timers, tick, clean} = fixture(t);
  const signal = playIntro();
  assert.equal(signal.aborted, false);
  assert.equal(playIntro(), null);
  const [overlay] = children;
  assert.equal(overlay.inert, true);
  assert.equal(overlay['aria-hidden'], 'true');
  const [canvas, name] = overlay.nodes;
  assert.equal(name.textContent, 'RustChrome');
  assert.equal(canvas.width, 810);
  assert.equal(canvas.width, canvas.height);
  const width = () => {
    const x = faces[0][0].map(p => p[0]);
    return Math.max(...x) - Math.min(...x);
  };
  const start = width();
  for (const time of [75, 190, 450, 820, 1250]) {
    tick(time);
    assert.deepEqual(faces.map(loops => loops.length), [1,2]);
    assert.equal(faces[1][1].length, 3);
    for (const coordinate of faces.flat(Infinity)) assert.ok(Math.abs(coordinate) < 40);
  }
  assert.ok(width() > 53 && width() < 56);
  assert.ok(start < width() * .4);
  timers.get(1800)();
  assert.equal(signal.aborted, true);
  clean();
});

test('Hidden pages, reduced motion and unavailable Canvas skip playback completely', t => {
  const {document, media, clean} = fixture(t);
  document.hidden = true;
  assert.equal(playIntro(), null);
  document.hidden = false;
  media.matches = true;
  assert.equal(playIntro(), null);
  media.matches = false;
  document.createElement = () => ({getContext:() => null});
  assert.equal(playIntro(), null);
  clean();
});

test('Each dismissal callback cancels playback, audio signal and pending work', t => {
  const {listeners, clean} = fixture(t);
  for (const key of ['pointerdown','keydown','wheel','touchstart','pagehide',
                     'blur','visibilitychange','change','contextlost']) {
    const signal = playIntro();
    const stop = listeners.get(key);
    stop();
    stop();
    assert.equal(signal.aborted, true);
    clean();
  }
});

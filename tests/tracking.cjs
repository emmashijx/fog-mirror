// Run after building with node tools/build-release.mjs. Exercise the shipped
// inference and gesture paths, substituting only the camera and model output.
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');

// A hand in world coordinates. Joint IDs 4/8/12/16/20 are the five tips.
function handPose(raised = [8], forward = false) {
  const points = [{x:0, y:100, z:0}];
  const thumb = raised.includes(4) ? [[-40,78],[-67,55],[-94,31],[-120,9]] :
    [[-40,78],[-60,55],[-36,39],[-12,32]];
  for (const [x,y] of thumb) points.push({x,y,z:-15});
  for (const [tip,x] of [[8,-45],[12,-12],[16,20],[20,48]]) {
    points.push({x,y:0,z:0});
    if (raised.includes(tip)) {
      for (const d of [38,66,90]) points.push({x,y:forward ? -d*0.12 : -d,z:forward ? -d : 0});
    } else {
      points.push({x,y:-10,z:-34},{x,y:18,z:-48},{x,y:39,z:-32});
    }
  }
  return points;
}

function fixture() {
  let now = 0;
  const elements = new Map();
  function element(id) {
    if (id && elements.has(id)) return elements.get(id);
    const e = {
      width: 960, height: 640, clientWidth: 960, clientHeight: 640,
      dataset: {}, classList: { toggle() {} }, valueAsNumber: 0,
      addEventListener() {}, setAttribute() {}, removeAttribute() {},
      querySelector: () => element(), getContext: () => ({ canvas: e, clearRect() {}, fillRect() {} }),
    };
    if (id) elements.set(id, e);
    return e;
  }
  const ctx = vm.createContext({
    document: { getElementById: element, createElement: () => element(), body: element(),
      addEventListener() {}, hidden: false },
    window: { addEventListener() {} }, navigator: {}, matchMedia: () => ({ addEventListener() {} }),
    performance: { now: () => now }, requestAnimationFrame() {}, AbortController, URL,
    HTMLMediaElement: { HAVE_CURRENT_DATA: 2 }, MediaRecorder: { isTypeSupported: () => false },
  });
  const run = js => vm.runInContext(js, ctx);
  run(readFileSync('dist/app.js','utf8').replaceAll('import.meta.url', '"http://localhost/fog-mirror/app.js"'));
  run(`
    var strokes = [], result, loads = 0;
    mirror.captureFrame = mirror.draw = () => {};
    mirror.wipe = action => strokes.push(action);
    createTracker = async () => {
      loads++;
      return { detect: async () => result, close() {} };
    };
    camera = { playing: true, trackingController: new AbortController() };
  `);
  async function frame(x, { z = -60, dt = 50, latency = 12, side = 'Left', drift = 0, row = 0, gesture = 'Pointing_Up', shape = handPose() } = {}) {
    const t = now;
    const hand = Array.from({ length: 21 }, (_, i) => {
      const [dx, y] = ({ 0: [45, 360], 5: [10, 250], 7: [0, 150],
        8: [drift, 100], 9: [45, 240], 17: [110, 270] })[i] ?? [45, 240];
      return { x: 1 - (x + dx) / 960, y: (y + row) / 640, z: i === 8 ? z / 960 : 0 };
    });
    ctx.result = x == null ? {} : { hand, handWorld:shape, gesture: {name: gesture, score: 0.99},
      handedness: { name: side, score: 0.99 } };
    // Ambiguous world landmarks while the image detector still sees a hand.
    if (x != null && shape === null) ctx.result.handWorld = hand.map(() => ({x:0, y:0, z:0}));
    for (let ms = 16; ms < latency; ms += 16) run('render(camera,' + (t + ms) + ')');
    now = t + latency;
    await run('infer(camera,' + t + ')');
    now = t + Math.max(dt, latency);
  }
  async function press(dt = 50) {
    await run('loadTracking(camera)');
    await frame(180, { z: 0, dt: Math.max(110, dt) });
    await frame(190, { dt });
    await frame(200, { dt });
    await frame(210, { dt });
    assert.equal(run('camera.hand.pointPressed'), true);
    assert.ok(ctx.strokes.length >= 2);
  }
  return { run, frame, press, strokes: ctx.strokes };
}

for (const latency of [80, 150, 180, 220, 300, 350, 500]) {
  test('continuous input with ' + latency + ' ms model latency', async () => {
    const {run, frame, strokes} = fixture();
    await run('loadTracking(camera)');
    for (let i = 0; i < 10; i++) {
      await frame(150 + i * 10, { z: i ? -60 : 0, latency });
      assert.equal(run('camera.dropped'), 0);
      assert.equal(run('camera.stale'), false);
    }
    assert.ok(strokes.length >= 7);
  });
}
for (const dt of [50, 180]) {
  test('skip a missing frame without drawing or losing pressure at ' + dt + ' ms', async () => {
    const {press, frame, strokes} = fixture();
    await press(dt);
    const before = strokes.length;
    await frame(null, {dt});
    assert.equal(strokes.length, before);
    await frame(235, {dt});
    assert.equal(strokes.length, before + 1);
    assert.deepEqual(strokes.at(-1).from, strokes.at(-2).to);
  });
}
test('fast coherent motion follows to the endpoint; a lone tip spike is ignored', async () => {
  const {press, frame, strokes} = fixture();
  await press();
  await frame(460);
  assert.ok(strokes.at(-1).to.x > 435);
  const before = strokes.length;
  await frame(462, {drift: 320});
  assert.equal(strokes.length, before);
  await frame(470);
  await frame(470);
  assert.ok(Math.abs(strokes.at(-1).to.x - 470) < 2);
  assert.ok(strokes.every(s => s.to.x < 480));
});
test('screen edges are drawable; leaving the visible crop ends the stroke', async () => {
  const {press, run, frame, strokes} = fixture();
  await press();
  await frame(40);
  await frame(2);
  assert.ok(strokes.at(-1).to.x < 18);
  await frame(-2);
  assert.equal(run('camera.hand.pointPressed'), false);
  assert.equal(run('mirror.inDrawingArea({x:99,y:100},{x:100,y:0,width:760,height:640})'), false);
});
for (const reason of ['lift', 'long loss', 'hand switch', 'distant return', 'stale result']) {
  test('never bridge ' + reason, async () => {
    const {press, run, frame, strokes} = fixture();
    await press();
    const before = strokes.length;
    if (reason === 'lift') {
      await frame(215, {z:0}); await frame(230, {z:0});
    } else if (reason === 'hand switch') {
      await frame(220, {side:'Right'});
    } else if (reason === 'stale result') {
      await frame(220, {latency:1050});
      assert.equal(run('camera.dropped'), 1);
    } else {
      await frame(null, {dt:reason === 'long loss' ? 600 : 50});
      await frame(reason === 'long loss' ? 223 : 655);
    }
    assert.equal(strokes.length, before);
    assert.equal(run('camera.hand.pointPressed'), false);
  });
}
test('a stalled worker gets one retry, preserving fog, with no infinite restart loop', async () => {
  const {press,run} = fixture();
  await press();
  run('mirror.sinceFog = 3');
  const timeout = 'camera.tracker.detect = async () => { throw Error("Tracking timed out") }; infer(camera,0)';
  await run(timeout);
  assert.equal(run('loads'), 2);
  assert.equal(run('mirror.sinceFog'), 3);
  await run(timeout);
  assert.equal(run('loads'), 2);
  assert.equal(run('camera.tracker'), null);
});
test('a new push after lifting starts at the new position, not the old endpoint', async () => {
  const {press, frame, strokes} = fixture();
  await press();
  await frame(215, {z:0});
  await frame(240, {z:0});
  await frame(310, {z:0});
  await frame(320);
  await frame(330);
  assert.equal(strokes.at(-1).from.x, strokes.at(-1).to.x);
  assert.ok(Math.abs(strokes.at(-1).to.x - 330) < 1);
});
test('repeated misses expire from last confirmed sample and cannot prolong contact', async () => {
  const {press, run, frame, strokes} = fixture();
  await press();
  const before = strokes.length;
  for (let i = 0; i < 8; i++) await frame(null);
  assert.equal(run('camera.hand.pointPressed'), false);
  await frame(218);
  assert.equal(strokes.length, before);
});
test('one frame of pose uncertainty may recover without a blind stroke', async () => {
  const {press, run, frame, strokes} = fixture();
  await press();
  const before = strokes.length;
  await frame(220, {gesture:'None',shape:null});
  assert.equal(run('camera.hand.pointInterrupted'), true);
  assert.equal(strokes.length, before);
  await frame(236);
  assert.equal(strokes.length, before+1);
});

test('two lines at different heights survive variable latency and a missing detection', async () => {
  const {press, frame, strokes, run} = fixture();
  await press();
  for (const latency of [180, 220, 150, 250]) await frame(240 + strokes.length * 12, { latency });
  await frame(310, { z:0 });
  await frame(300, { z:0 });
  await frame(230, { row:90, z:0 });
  await frame(180, { row:180, z:0 });
  await frame(160, { row:255, z:0 });
  const start = strokes.length;
  await frame(160, { row:255, latency:180 });
  await frame(172, { row:255, latency:180 });
  await frame(195, { row:255, latency:180 });
  await frame(null, { latency:180 });
  await frame(215, { row:255, latency:180 });
  await frame(250, { row:255, latency:180 });
  assert.equal(strokes.length - start, 4);
  assert.ok(strokes.slice(start).every(s => s.from.y === 355 && s.to.y === 355));
  assert.equal(run('camera.stats.gaps'), 1);
  assert.equal(run('camera.stats.resumed'), 1);
  assert.equal(run('camera.stats.pauses'), 0);
});

test('a genuine stall counts once and never rejoins the earlier stroke', async () => {
  const {press, frame, run, strokes} = fixture();
  await press();
  const count = strokes.length;
  await frame(220, {latency: 1200});
  await frame(225, {latency: 1200});
  await frame(230);
  assert.equal(run('camera.stats.pauses'), 1);
  assert.equal(run('camera.stats.dropped'), 2);
  assert.equal(strokes.length, count);
});

test('HTML, application, worker and both vision imports share one runtime revision', () => {
  const html = readFileSync('dist/index.html','utf8');
  const app = readFileSync('dist/app.js','utf8');
  const worker = readFileSync('dist/tracking-worker.js','utf8');
  const revision = html.match(/app\.js\?v=([a-f0-9]{12})"/)?.[1];
  assert.ok(revision);
  assert.ok(html.includes('./style.css?v=' + revision));
  assert.ok(app.includes('./tracking-worker.js?v=' + revision));
  for (const js of [app,worker]) assert.ok(js.includes('./vision.js?v=' + revision));
  assert.equal(fixture().run('buildLabel.textContent'), 'Tracking · ' + revision);
});

test('face sampling yields to hand tracking without skipping a single hand frame', async () => {
  let hands = 0, faces = 0;
  const model = impl => ({createFromOptions: async () => impl});
  const vision = readFileSync('dist/vision.js','utf8')
    .replace(/^import .*;$/m,'').replace(/export \{[\s\S]*$/, '')
    .replaceAll('import.meta.url','"http://localhost/fog-mirror/vision.js"');
  const create = vm.runInNewContext(vision + '\ncreateVision', {
    URL, FilesetResolver: { forVisionTasks: async () => ({}) },
    FaceLandmarker:model({detectForVideo:()=>{ faces++; return {faceLandmarks:[],faceBlendshapes:[]}; }}),
    GestureRecognizer:model({recognizeForVideo:()=>{ hands++;return {landmarks:hands <= 5 ? [[]] : []}; }}),
  });
  const tracker = await create();
  const skipped = [0,40,80,120,160,200].map(t=>tracker.detect({},t).faceSkipped);
  assert.deepEqual(skipped,[false,true,true,false,true,false]);
  assert.equal(hands,6);
  assert.equal(faces,3);
});

for (const tips of [[],[4],[12],[16],[20],[4,8],[8,12],[8,16],[8,20],[8,12,16]]) {
  test('wrong finger or multiple tips cannot draw: ' + (tips.join('+') || 'fist'), async () => {
    for (const gesture of ['Pointing_Up', 'None']) {
      const {run,frame,strokes} = fixture();
      await run('loadTracking(camera)');
      const shape = handPose(tips);
      for (let i=0;i<6;i++) await frame(200+i*12,{dt:110,z:i ? -65 : 0,shape,gesture});
      assert.equal(strokes.length, 0, gesture);
      assert.equal(run('camera.hand.pointPressed'),false);
      assert.doesNotMatch(run('liveState.textContent'), /finger detected/i);
    }
  });
}
test('changing fingers during a stroke ends contact without drawing a bridge', async () => {
  for (const tips of [[12],[4],[16],[20],[8,12],[8,20]]) {
    const {press,frame,strokes,run}=fixture();
    await press();
    const count = strokes.length;
    await frame(238,{shape:handPose(tips)});
    assert.equal(run('camera.hand.pointPressed'),false);
    await frame(255);
    assert.equal(strokes.length,count);
  }
});
test('conflicting model gestures cannot continue an index stroke', async () => {
  for (const gesture of ['Victory','Closed_Fist','Thumb_Up','ILoveYou']) {
    const {press,frame,strokes}=fixture();
    await press();
    const count = strokes.length;
    await frame(235,{gesture});
    assert.equal(strokes.length,count);
  }
});
test('lens-facing index and sideways index work with geometry alone on either hand', async () => {
  for (const side of ['Left','Right']) for (const forward of [false,true]) {
    const {run,frame,strokes}=fixture();
    const shape=handPose([8],forward).map(({x,y,z})=>({x:y,y:side==='Left' ? -x : x,z}));
    await run('loadTracking(camera)');
    for(let i=0;i<6;i++) await frame(180+10*i,{side,shape,dt:110,z:i ? -65 : 0,gesture:'None'});
    assert.ok(strokes.length>=3);
  }
});
test('an open hand stays a palm and never produces a line', async () => {
  const {run,frame,strokes}=fixture();
  await run('loadTracking(camera)');
  for(let i=0;i<4;i++) await frame(210,{shape:handPose([4,8,12,16,20]),gesture:'Open_Palm'});
  assert.equal(strokes.filter(a=>a.type==='line').length,0);
});

test('folded thumb can rest across the palm during a push, even with an uncertain label', async () => {
  const {run,frame,strokes}=fixture();
  await run('loadTracking(camera)');
  for (let i=0;i<6;i++) await frame(180+10*i,{dt:110,z:i ? -65 : 0,gesture:'None'});
  assert.ok(strokes.length>=3);
});
test('a second finger pointing at the lens cannot take over a stroke', async () => {
  for (const tip of [12,16,20]) {
    const {press,frame,strokes,run}=fixture();
    await press();
    const count = strokes.length;
    await frame(230,{shape:handPose([8,tip],true)});
    assert.equal(strokes.length,count);
    assert.equal(run('camera.hand.pointPressed'),false);
  }
});

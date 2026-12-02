import * as THREE from './vendor/three.module.js';
import { RoomEnvironment } from './vendor/RoomEnvironment.js';

const canvas = document.querySelector('canvas');
const status = document.querySelector('#status');
const select = document.querySelector('#scene');
const toggle = document.querySelector('#transparent');
const projectionMode = document.querySelector('#projection-mode');
const reset = document.querySelector('#reset');
const assets = new URL('./assets/', import.meta.url);
const assetVersion = new URL(import.meta.url).search;
function assetUrl(path) {
  const url = new URL(path, assets);
  url.search = assetVersion;
  return url;
}
const pointers = new Map();
const worldUp = [0, 0, 1];
const add = (a, b) => a.map((value, index) => value + b[index]);
const subtract = (a, b) => a.map((value, index) => value - b[index]);
const scale = (a, n) => a.map(value => value * n);
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const length = a => Math.hypot(...a);
const unit = a => scale(a, 1 / (length(a) || 1));
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));

let model, renderer, scene, renderCamera, ground, batches, frame, camera;
let sceneIndex = 1, transparent = false, parallel = false;

function initGraphics(data) {
  renderer = new THREE.WebGLRenderer({canvas, alpha: true, antialias: true, powerPreference: 'high-performance'});
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;

  scene = new THREE.Scene();
  renderCamera = new THREE.Camera();
  const environment = new RoomEnvironment();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(environment, 0.06).texture;
  environment.dispose();
  pmrem.dispose();

  const sky = new THREE.HemisphereLight(0xe0edfa, 0x86796a, 0.45);
  sky.position.set(0, 0, 1);
  scene.add(sky);
  const sun = new THREE.DirectionalLight(0xffe9cf, 2.3);
  sun.position.set(-17, -19, 31);
  sun.target.position.set(0, 8, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, {left: -21, right: 21, top: 21, bottom: -21, near: 2, far: 78});
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 0.025;
  sun.shadow.bias = -0.00013;
  scene.add(sun, sun.target);

  ground = new THREE.Mesh(new THREE.PlaneGeometry(65, 65), new THREE.ShadowMaterial({color: 0x50605e, opacity: 0.26, depthWrite: false}));
  ground.position.set(0, 8, -0.18);
  ground.receiveShadow = true;
  ground.renderOrder = 1;
  scene.add(ground);

  const vertices = new Float32Array(data);
  const positions = new THREE.InterleavedBuffer(vertices, 5);
  const xyz = new THREE.InterleavedBufferAttribute(positions, 3, 0);
  const uv = new THREE.InterleavedBufferAttribute(positions, 2, 3);
  const normal = buildNormals(vertices);
  const originals = new Map(model.materials.map(material => [material.id, material]));
  const library = new Map();
  const ghost = new THREE.MeshStandardMaterial({
    color: 0x77a8ad, metalness: 0.08, roughness: 0.48,
    opacity: 0.11, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    flatShading: true, forceSinglePass: true
  });
  const loader = new THREE.TextureLoader();

  batches = model.batches.map(batch => {
    const source = originals.get(batch.material);
    const key = batch.material + '/' + batch.shell;
    if (!library.has(key)) {
      const glass = batch.shell && source.finish === 'glass';
      const metal = batch.shell && source.finish === 'metal';
      // The SketchUp roof has coplanar insulation and sheet-metal faces.
      const underRoofSheet = batch.shell && source.finish === 'roofInsulation';
      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color().setRGB(...source.color, THREE.SRGBColorSpace),
        roughness: glass ? 0.13 : metal ? 0.39 : 0.79,
        metalness: glass ? 0.19 : metal ? 0.55 : 0.01,
        envMapIntensity: glass ? 1.15 : metal ? 0.83 : 0.56,
        opacity: glass ? Math.max(0.27, source.alpha) : source.alpha,
        transparent: source.alpha < 0.995,
        depthWrite: source.alpha >= 0.995,
        side: THREE.DoubleSide,
        flatShading: true,
        forceSinglePass: true,
        polygonOffset: underRoofSheet,
        polygonOffsetFactor: underRoofSheet ? 1 : 0,
        polygonOffsetUnits: underRoofSheet ? 4 : 0
      });
      if (metal && !source.texture) addRoofDetail(material);
      if (source.texture) {
        loader.load(assetUrl(source.texture).href, texture => {
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
          texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
          material.color.set(0xffffff);
          material.map = texture;
          material.alphaTest = 0.15;
          material.needsUpdate = true;
          renderer.shadowMap.needsUpdate = true;
          requestDraw();
        }, undefined, error => console.warn('Texture unavailable:', source.texture, error));
      }
      library.set(key, material);
    }
    const material = library.get(key);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', xyz);
    geometry.setAttribute('uv', uv);
    geometry.setAttribute('normal', normal);
    geometry.setDrawRange(batch.first, batch.count);
    // All batches share one large buffer. Avoid scanning it once per draw call.
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 8, 0), 24);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return {...batch, mesh, material, ghost};
  });
}

function buildNormals(vertices) {
  const normals = new Int8Array(vertices.length / 5 * 3);
  for (let i = 0, j = 0; i < vertices.length; i += 15, j += 9) {
    const ax = vertices[i+5] - vertices[i], ay = vertices[i+6] - vertices[i+1], az = vertices[i+7] - vertices[i+2];
    const bx = vertices[i+10] - vertices[i], by = vertices[i+11] - vertices[i+1], bz = vertices[i+12] - vertices[i+2];
    const x = ay*bz - az*by, y = az*bx - ax*bz, z = ax*by - ay*bx;
    const factor = 127 / (Math.hypot(x, y, z) || 1);
    const nx = Math.round(x*factor), ny = Math.round(y*factor), nz = Math.round(z*factor);
    for (let k = j; k < j + 9; k += 3) {
      normals[k] = nx;
      normals[k+1] = ny;
      normals[k+2] = nz;
    }
  }
  return new THREE.BufferAttribute(normals, 3, true);
}

function addRoofDetail(material) {
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec3 finishPosition;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nfinishPosition = position;'
    );
    shader.fragmentShader = 'varying vec3 finishPosition;\n' + shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec3 finishNormal = normalize(cross(dFdx(finishPosition), dFdy(finishPosition)));
      if (abs(finishNormal.z) > 0.7 && finishPosition.z > 2.7) {
        float phase = finishPosition.x * 2.65;
        float joint = 1.0 - smoothstep(0.015, 0.075, abs(fract(phase + 0.5) - 0.5));
        float fade = 1.0 - smoothstep(0.07, 0.32, fwidth(phase));
        diffuseColor.rgb *= 1.0 - joint * fade * 0.24;
      }`
    );
  };
}

function updateVisibility() {
  const mask = 1 << sceneIndex;
  for (const batch of batches) {
    const ghosted = transparent && batch.shell;
    batch.mesh.visible = Boolean(batch.mask & mask);
    batch.mesh.material = ghosted ? batch.ghost : batch.material;
    batch.mesh.castShadow = !ghosted && batch.material.opacity >= 0.85;
    batch.mesh.receiveShadow = !ghosted;
    batch.mesh.renderOrder = ghosted ? 3 : 0;
  }
  ground.visible = sceneIndex < 2;
  renderer.shadowMap.needsUpdate = true;
}

function draw() {
  frame = null;
  if (!camera) return;
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const pixelRatio = Math.min(devicePixelRatio, 1.65);
  if (canvas.width !== Math.floor(width * pixelRatio) || canvas.height !== Math.floor(height * pixelRatio)) {
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
  }
  renderCamera.position.fromArray(camera.eye);
  renderCamera.up.fromArray(camera.up);
  renderCamera.lookAt(...camera.target);
  renderCamera.updateMatrixWorld(true);
  renderCamera.projectionMatrix.fromArray(projectionMatrix(width / height));
  renderCamera.projectionMatrixInverse.copy(renderCamera.projectionMatrix).invert();
  renderer.render(scene, renderCamera);
}

function requestDraw() {
  if (frame == null) frame = requestAnimationFrame(draw);
}

function basis() {
  const back = unit(subtract(camera.eye, camera.target));
  const right = unit(cross(camera.up, back));
  return [right, cross(back, right), back];
}


function ortho(width, height, near, far) {
  return [2/width,0,0,0, 0,2/height,0,0, 0,0,-2/(far-near),0, 0,0,-(far+near)/(far-near),1];
}

function projectionMatrix(aspect) {
  const near = clamp(length(subtract(camera.eye, camera.target)) * 0.022, 0.1, 0.55), far = 600;
  if (!camera.perspective) {
    const h = camera.height * Math.max(1, (camera.aspect || 1.15) / aspect);
    return ortho(h * aspect, h, near, far);
  }
  const tanY = verticalTangent(aspect);
  return [1/(tanY*aspect),0,0,0, 0,1/tanY,0,0, 0,0,-(far+near)/(far-near),-1, 0,0,-2*far*near/(far-near),0];
}

function verticalTangent(aspect) {
  const tangent = Math.tan(camera.fov * Math.PI / 360);
  const fitAspect = camera.aspect || 1.05;
  return camera.fovVertical ? tangent * Math.max(1, fitAspect / aspect) : tangent / aspect;
}

function applyProjection(useParallel, isSceneEntry = false) {
  if (camera.perspective === !useParallel) return;
  const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
  const offset = subtract(camera.eye, camera.target);
  const fit = Math.max(1, (camera.aspect || 1.15) / aspect);
  if (useParallel) {
    camera.height = 2 * length(offset) * verticalTangent(aspect) / fit;
  } else {
    if (!camera.fov) {
      camera.fov = 32;
      camera.fovVertical = true;
    }
    let distance = camera.height * fit / (2 * verticalTangent(aspect));
    // Leave clearance for the walls above the room's saved target plane.
    if (isSceneEntry) distance += 2.5;
    camera.eye = add(camera.target, scale(unit(offset), distance));
  }
  camera.perspective = !useParallel;
}


function chooseScene(index) {
  sceneIndex = index;
  const source = model.scenes[index];
  // SketchUp's exterior camera target describes the viewing direction and
  // can be far beyond the building. Use the overview's building center.
  const target = index === 0 ? model.scenes[1].target : source.target;
  camera = { ...source, eye: [...source.eye], target: [...target], up: [...source.up] };
  applyProjection(parallel, true);
  updateVisibility();
  requestDraw();
}

function orbit(dx, dy) {
  const [x, y, z] = subtract(camera.eye, camera.target);
  const radius = Math.hypot(x, y, z);
  const [upX, upY] = camera.up;
  const azimuth = (Math.hypot(x, y) < 0.001 ? Math.atan2(-upY, -upX) : Math.atan2(y, x)) - dx * 0.006;
  const elevation = clamp(Math.asin(z/radius) + dy * 0.006, -1.45, Math.PI/2 - 0.001);
  const horizontal = radius * Math.cos(elevation);
  camera.eye = add(camera.target, [horizontal * Math.cos(azimuth), horizontal * Math.sin(azimuth), radius * Math.sin(elevation)]);
  camera.up = worldUp;
  requestDraw();
}

function zoom(factor) {
  if (camera.perspective) {
    const offset = subtract(camera.eye, camera.target);
    camera.eye = add(camera.target, scale(unit(offset), clamp(length(offset) * factor, 0.35, 180)));
  } else camera.height = clamp(camera.height * factor, 0.3, 170);
  requestDraw();
}

function pan(dx, dy) {
  const [right, up] = basis();
  const aspect = canvas.clientWidth / canvas.clientHeight;
  const matrix = projectionMatrix(aspect);
  const distance = camera.perspective ? length(subtract(camera.eye, camera.target)) : 1;
  const units = 2 * distance / (matrix[5] * canvas.clientHeight);
  const offset = add(scale(right, -dx * units), scale(up, dy * units));
  camera.target = add(camera.target, offset);
  camera.eye = add(camera.eye, offset);
  requestDraw();
}

canvas.addEventListener('pointerdown', event => {
  if (!camera) return;
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, [event.clientX, event.clientY]);
});
canvas.addEventListener('pointermove', event => {
  const last = pointers.get(event.pointerId);
  if (!last) return;
  const next = [event.clientX, event.clientY];
  const dx = next[0]-last[0], dy = next[1]-last[1];
  pointers.set(event.pointerId, next);
  if (pointers.size > 1) {
    const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)[1];
    zoom(Math.max(1, length(subtract(last, other))) / Math.max(1, length(subtract(next, other))));
    pan(dx/2, dy/2);
  } else if ((event.buttons & 6) || event.shiftKey) pan(dx, dy);
  else orbit(dx, dy);
});
for (const type of ['pointerup','pointercancel','lostpointercapture']) {
  canvas.addEventListener(type, event => pointers.delete(event.pointerId));
}
canvas.addEventListener('contextmenu', event => event.preventDefault());
canvas.addEventListener('wheel', event => {
  if (!camera) return;
  event.preventDefault();
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 500 : 1);
  zoom(Math.exp(clamp(delta * 0.001, -0.45, 0.45)));
}, { passive: false });
canvas.addEventListener('keydown', event => {
  if (!camera) return;
  const movement = { ArrowLeft: [-20,0], ArrowRight: [20,0], ArrowUp: [0,20], ArrowDown: [0,-20] }[event.key];
  if (movement) (event.shiftKey ? pan : orbit)(...movement);
  else if (['+','='].includes(event.key)) zoom(0.85);
  else if (event.key === '-') zoom(1.18);
  else if (event.key === 'Home') chooseScene(sceneIndex);
  else return;
  event.preventDefault();
});
select.addEventListener('change', () => chooseScene(Number(select.value)));
reset.addEventListener('click', () => chooseScene(sceneIndex));
projectionMode.addEventListener('click', () => {
  parallel = !parallel;
  applyProjection(parallel);
  projectionMode.textContent = parallel ? '投影：平行' : '投影：透視';
  projectionMode.setAttribute('aria-pressed', String(parallel));
  requestDraw();
});
toggle.addEventListener('click', () => {
  transparent = !transparent;
  updateVisibility();
  toggle.setAttribute('aria-pressed', String(transparent));
  requestDraw();
});
new ResizeObserver(requestDraw).observe(canvas);

async function load() {
  if (location.protocol === 'file:') throw new Error('請用本機 HTTP 伺服器或 GitHub Pages 開啟。');
  const description = await fetch(assetUrl('model.json'));
  if (!description.ok) throw new Error('找不到模型檔案。請確認 assets 資料夾已一併放上伺服器。');
  model = await description.json();
  const parts = await Promise.all(model.geometryParts.map(async name => {
    const response = await fetch(assetUrl(name));
    if (!response.ok) throw new Error('模型分段缺失。請上傳完整的 assets 資料夾。');
    return response.arrayBuffer();
  }));
  const compressed = new Blob(parts);
  const vertices = await new Response(compressed.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  if (vertices.byteLength !== model.vertices * 20) throw new Error('模型檔案不完整。');
  initGraphics(vertices);
  select.replaceChildren(...model.scenes.map((scene, index) => new Option(scene.name, String(index))));
  for (const control of [select, projectionMode, toggle, reset]) control.disabled = false;
  select.value = String(sceneIndex);
  chooseScene(sceneIndex);
  status.hidden = true;
}

load().catch(error => {
  console.error(error);
  status.textContent = error.message || '無法載入模型。';
});

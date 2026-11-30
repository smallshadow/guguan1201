const canvas = document.querySelector('canvas');
const status = document.querySelector('#status');
const select = document.querySelector('#scene');
const toggle = document.querySelector('#transparent');
const projectionMode = document.querySelector('#projection-mode');
const reset = document.querySelector('#reset');
const assets = new URL('./assets/', import.meta.url);
const gl = canvas.getContext('webgl2', { alpha: true, antialias: true });
const pointers = new Map();

const add = (a, b) => a.map((v, i) => v + b[i]);
const subtract = (a, b) => a.map((v, i) => v - b[i]);
const scale = (a, n) => a.map(v => v * n);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const length = a => Math.hypot(...a);
const unit = a => scale(a, 1 / (length(a) || 1));
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const worldUp = [0, 0, 1];

let model, program, uniforms, frame, camera, sceneIndex = 0, transparent = false;
let materials, visibleBatches;
let parallel = false;
const vertexSource = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec2 uv;
uniform mat4 projection, view;
out vec3 world;
out vec2 texUV;
void main() {
  world = position;
  texUV = uv;
  gl_Position = projection * view * vec4(position, 1.0);
}`;
const fragmentSource = `#version 300 es
precision highp float;
in vec3 world;
in vec2 texUV;
uniform vec3 tint;
uniform float opacity;
uniform bool hasTexture, ghost;
uniform sampler2D image;
out vec4 pixel;
void main() {
  vec3 normal = normalize(cross(dFdx(world), dFdy(world)));
  vec3 sun = normalize(vec3(-0.5, -0.65, 0.95));
  float diffuse = 0.67 + 0.30 * max(dot(normal, sun), 0.0);
  vec4 texel = hasTexture ? texture(image, texUV) : vec4(tint, 1.0);
  if (texel.a < 0.15) discard;
  vec3 color = ghost ? mix(texel.rgb, vec3(0.40, 0.65, 0.68), 0.51) : texel.rgb;
  pixel = vec4(color * diffuse, texel.a * opacity);
}`;

function initGraphics(data) {
  program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  uniforms = Object.fromEntries(['projection', 'view', 'tint', 'opacity', 'hasTexture', 'ghost'].map(key => [key, gl.getUniformLocation(program, key)]));
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.enable(gl.DEPTH_TEST);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  // Use a complete fallback sampler while textures load.
  const fallback = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, fallback);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255,255,255,255]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
}

function loadTexture(material) {
  if (!material.texture) return;
  const image = new Image();
  image.onload = () => {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    material.handle = texture;
    requestDraw();
  };
  image.src = new URL(material.texture, assets).href;
}

function basis() {
  const back = unit(subtract(camera.eye, camera.target));
  const right = unit(cross(camera.up, back));
  return [right, cross(back, right), back];
}

function viewMatrix() {
  const [x, y, z] = basis();
  return [
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, camera.eye), -dot(y, camera.eye), -dot(z, camera.eye), 1
  ];
}

function projectionMatrix(aspect) {
  const near = 0.10, far = 600;
  if (!camera.perspective) {
    const h = camera.height * Math.max(1, (camera.aspect || 1.15) / aspect);
    return [2/(h*aspect),0,0,0, 0,2/h,0,0, 0,0,-2/(far-near),0, 0,0,-(far+near)/(far-near),1];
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

function draw() {
  frame = null;
  if (!camera) return;
  const pixelRatio = Math.min(devicePixelRatio, 1.75);
  const width = Math.max(1, Math.round(canvas.clientWidth * pixelRatio));
  const height = Math.max(1, Math.round(canvas.clientHeight * pixelRatio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  gl.viewport(0, 0, width, height);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix4fv(uniforms.projection, false, projectionMatrix(width / height));
  gl.uniformMatrix4fv(uniforms.view, false, viewMatrix());
  const drawBatch = (batch, material, ghost, opacity) => {
    gl.uniform3fv(uniforms.tint, material.color);
    gl.uniform1f(uniforms.opacity, opacity);
    gl.uniform1i(uniforms.hasTexture, Boolean(material.handle));
    gl.uniform1i(uniforms.ghost, ghost);
    if (material.handle) gl.bindTexture(gl.TEXTURE_2D, material.handle);
    gl.drawArrays(gl.TRIANGLES, batch.first, batch.count);
  };
  const translucent = [];
  for (const batch of visibleBatches) {
    const material = materials.get(batch.material);
    const ghost = transparent && batch.shell;
    if (ghost || material.alpha < 0.995) translucent.push([batch, material, ghost]);
    else drawBatch(batch, material, false, 1);
  }
  gl.enable(gl.BLEND);
  gl.depthMask(false);
  for (const [batch, material, ghost] of translucent) {
    drawBatch(batch, material, ghost, ghost ? Math.min(material.alpha, 0.115) : material.alpha);
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
}

function requestDraw() {
  if (frame == null) frame = requestAnimationFrame(draw);
}

function chooseScene(index) {
  sceneIndex = index;
  const source = model.scenes[index];
  // SketchUp's exterior camera target describes the viewing direction and
  // can be far beyond the building. Use the overview's building center.
  const target = index === 0 ? model.scenes[1].target : source.target;
  camera = { ...source, eye: [...source.eye], target: [...target], up: [...source.up] };
  applyProjection(parallel, true);
  visibleBatches = model.batches.filter(batch => (batch.mask & (1 << sceneIndex)) !== 0);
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
  toggle.setAttribute('aria-pressed', String(transparent));
  requestDraw();
});
new ResizeObserver(requestDraw).observe(canvas);

async function load() {
  if (location.protocol === 'file:') throw new Error('請用本機 HTTP 伺服器或 GitHub Pages 開啟。');
  if (!gl) throw new Error('目前的瀏覽器無法啟用 WebGL 2。');
  const description = await fetch(new URL('model.json', assets));
  if (!description.ok) throw new Error('找不到模型檔案。請確認 assets 資料夾已一併放上伺服器。');
  model = await description.json();
  const parts = await Promise.all(model.geometryParts.map(async name => {
    const response = await fetch(new URL(name, assets));
    if (!response.ok) throw new Error('模型分段缺失。請上傳完整的 assets 資料夾。');
    return response.arrayBuffer();
  }));
  const compressed = new Blob(parts);
  const vertices = await new Response(compressed.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  if (vertices.byteLength !== model.vertices * 20) throw new Error('模型檔案不完整。');
  initGraphics(vertices);
  materials = new Map(model.materials.map(material => [material.id, material]));
  materials.forEach(loadTexture);
  select.replaceChildren(...model.scenes.map((scene, index) => new Option(scene.name, String(index))));
  for (const control of [select, projectionMode, toggle, reset]) control.disabled = false;
  chooseScene(0);
  status.hidden = true;
}

load().catch(error => {
  console.error(error);
  status.textContent = error.message || '無法載入模型。';
});

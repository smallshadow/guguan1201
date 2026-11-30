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
let meshVao, groundVao, shadowTarget, shadowsDirty = true;
const sunlight = unit([-0.65, -0.85, 1.15]);
const lightEye = add([0, 8, 0], scale(sunlight, 40));
const lightView = lookAt(lightEye, [0, 8, 0], worldUp);
const lightProjection = ortho(42, 42, 15, 65);
const shadowResolution = 1536;
const vertexSource = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec2 uv;
uniform mat4 projection, view, sunView, sunProjection;
out vec3 world;
out vec2 texUV;
out vec4 lightClip;
void main() {
  world = position;
  texUV = uv;
  lightClip = sunProjection * sunView * vec4(position, 1.0);
  gl_Position = projection * view * vec4(position, 1.0);
}`;
const fragmentSource = `#version 300 es
precision highp float;
in vec3 world;
in vec2 texUV;
in vec4 lightClip;
uniform vec3 tint, lightDirection, eye;
uniform float opacity;
uniform int pass;
uniform bool hasTexture, ghost, shell, glass;
uniform sampler2D image;
uniform highp sampler2DShadow shadowMap;
out vec4 pixel;
float sunVisibility(float bias) {
  vec3 p = lightClip.xyz / lightClip.w * 0.5 + 0.5;
  if (any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0)))) return 1.0;
  vec2 stepUV = 1.4 / vec2(textureSize(shadowMap, 0));
  float sum = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      sum += texture(shadowMap, vec3(p.xy + vec2(x, y) * stepUV, p.z - bias));
    }
  }
  return sum / 9.0;
}
void main() {
  vec4 texel = hasTexture ? texture(image, texUV) : vec4(tint, 1.0);
  if (texel.a < 0.15) discard;
  if (pass == 1) return;
  if (pass == 2) {
    pixel = vec4(0.22, 0.27, 0.26, (1.0 - sunVisibility(0.001)) * 0.38);
    return;
  }
  vec3 normal = normalize(cross(dFdx(world), dFdy(world)));
  vec3 viewDirection = normalize(eye - world);
  float incidence = max(dot(normal, lightDirection), 0.0);
  float shadow = sunVisibility(mix(0.00105, 0.00038, incidence));
  vec3 color = texel.rgb;
  bool metal = shell && !hasTexture && world.z > 2.7 && normal.z > 0.65
    && tint.b > tint.r + 0.065;
  if (metal) {
    float fade = 1.0 - smoothstep(0.05, 0.19, fwidth(world.x));
    float seam = smoothstep(0.91, 0.995, cos(world.x * 24.2)) * fade;
    color *= 1.0 - seam * 0.18;
  }
  vec3 base = pow(color, vec3(2.2));
  float sky = normal.z * 0.5 + 0.5;
  vec3 ambient = mix(vec3(0.28, 0.25, 0.22), vec3(0.48, 0.54, 0.60), sky);
  vec3 light = ambient + incidence * shadow * vec3(0.64, 0.54, 0.43);
  float shine = pow(max(dot(normal, normalize(lightDirection + viewDirection)), 0.0), metal ? 32.0 : 17.0);
  vec3 lit = pow(clamp(base * light + shine * shadow * (metal ? 0.17 : 0.025), 0.0, 1.0), vec3(1.0 / 2.2));
  if (glass) {
    float grazing = pow(1.0 - max(dot(normal, viewDirection), 0.0), 3.0);
    lit = mix(lit, vec3(0.56, 0.68, 0.74), 0.24 + 0.44 * grazing);
  }
  if (ghost) lit = mix(lit, vec3(0.40, 0.65, 0.68), 0.51);
  pixel = vec4(lit, texel.a * opacity);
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
  uniforms = Object.fromEntries(['projection', 'view', 'sunProjection', 'sunView', 'lightDirection', 'eye', 'tint', 'opacity', 'hasTexture', 'ghost', 'shell', 'glass', 'pass', 'shadowMap'].map(key => [key, gl.getUniformLocation(program, key)]));
  gl.uniformMatrix4fv(uniforms.sunProjection, false, lightProjection);
  gl.uniformMatrix4fv(uniforms.sunView, false, lightView);
  gl.uniform3fv(uniforms.lightDirection, sunlight);
  gl.uniform1i(uniforms.shadowMap, 1);
  meshVao = buildGeometry(data);
  groundVao = buildGeometry(new Float32Array([
    -25,-20,-0.17,0,0, 25,-20,-0.17,0,0, 25,34,-0.17,0,0,
    -25,-20,-0.17,0,0, 25,34,-0.17,0,0, -25,34,-0.17,0,0
  ]));
  shadowTarget = makeShadowTarget();
  gl.enable(gl.DEPTH_TEST);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  const fallback = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, fallback);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255,255,255,255]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
}

function buildGeometry(data) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  return vao;
}

function makeShadowTarget() {
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, shadowResolution, shadowResolution);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('無法建立陰影緩衝區。');
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.activeTexture(gl.TEXTURE0);
  return { framebuffer, texture };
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
    shadowsDirty = true;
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
  return lookAt(camera.eye, camera.target, camera.up);
}

function lookAt(eye, target, up) {
  const z = unit(subtract(eye, target));
  const x = unit(cross(up, z));
  const y = cross(z, x);
  return [
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
  ];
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
  if (shadowsDirty) updateShadows();
  gl.viewport(0, 0, width, height);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix4fv(uniforms.projection, false, projectionMatrix(width / height));
  gl.uniformMatrix4fv(uniforms.view, false, viewMatrix());
  gl.uniform3fv(uniforms.eye, camera.eye);
  gl.bindVertexArray(meshVao);
  const drawBatch = (batch, material, ghost, opacity) => {
    gl.uniform3fv(uniforms.tint, material.color);
    gl.uniform1f(uniforms.opacity, opacity);
    gl.uniform1i(uniforms.hasTexture, Boolean(material.handle));
    gl.uniform1i(uniforms.ghost, ghost);
    gl.uniform1i(uniforms.shell, batch.shell);
    gl.uniform1i(uniforms.glass, !ghost && batch.shell && material.alpha < 0.995);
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
  if (sceneIndex < 2) {
    gl.bindVertexArray(groundVao);
    gl.uniform1i(uniforms.pass, 2);
    gl.uniform1i(uniforms.hasTexture, false);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(meshVao);
    gl.uniform1i(uniforms.pass, 0);
  }
  for (const [batch, material, ghost] of translucent) {
    drawBatch(batch, material, ghost, ghost ? Math.min(material.alpha, 0.115) : material.alpha);
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
}

function updateShadows() {
  shadowsDirty = false;
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, shadowTarget.framebuffer);
  gl.viewport(0, 0, shadowResolution, shadowResolution);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix4fv(uniforms.projection, false, lightProjection);
  gl.uniformMatrix4fv(uniforms.view, false, lightView);
  gl.uniform1i(uniforms.pass, 1);
  gl.bindVertexArray(meshVao);
  gl.enable(gl.POLYGON_OFFSET_FILL);
  gl.polygonOffset(1.3, 2);
  for (const batch of visibleBatches) {
    const material = materials.get(batch.material);
    if ((transparent && batch.shell) || material.alpha < 0.85) continue;
    gl.uniform1i(uniforms.hasTexture, Boolean(material.handle));
    if (material.handle) gl.bindTexture(gl.TEXTURE_2D, material.handle);
    gl.drawArrays(gl.TRIANGLES, batch.first, batch.count);
  }
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.uniform1i(uniforms.pass, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, shadowTarget.texture);
  gl.activeTexture(gl.TEXTURE0);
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
  shadowsDirty = true;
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
  shadowsDirty = true;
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

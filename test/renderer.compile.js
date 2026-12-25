// How long the driver needs for every program of the renderer, one at a time and without drawing anything.
//   const C = await import('/test/renderer.compile.js');  await C.compileTimes({ only: /static|air/, limit: 8000 });
// On Windows the real compiler is Direct3D's: a program that takes seconds here freezes the game, or loses the context.
import { SketchRenderer } from '../js/render/renderer.js';
import { sketchMaterial, inkMaterial } from '../js/render/materials.js';
import { DEFAULTS } from '../js/core/settings.js';

const pause = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });

export function programs() {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16;
  const R = new SketchRenderer(canvas, { ...DEFAULTS, quality: 'low' }), list = {};
  for (const k of ['static', 'instanced', 'object', 'view']) list[k] = sketchMaterial(k);
  list.decal = inkMaterial({ mode: 'decal', shape: 'splat' }); list.billboard = inkMaterial({ mode: 'billboard', shape: 'puff' });
  list.streak = inkMaterial({ mode: 'streak', shape: 'dash' }); list.mesh = inkMaterial({ mode: 'mesh', shape: 'glass' });
  list.motes = R.motes.material;
  for (let q = 0; q < 3; q++) { list['air-' + q] = R.air[q]; list['trace-' + q] = R.trace[q]; list['page-' + q] = R.post[q]; }
  R.dispose(); R.gl.forceContextLoss();
  return list;
}

export async function compileTimes({ only = /./, limit = 8000 } = {}) {
  const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' }), ext = gl.getExtension('KHR_parallel_shader_compile'), out = {};
  const info = gl.getExtension('WEBGL_debug_renderer_info'); out.gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
  for (const [name, m] of Object.entries(programs())) {
    if (!only.test(name)) continue;
    // A comment nobody has seen before keeps the shader cache out of the measurement.
    const head = '#version 300 es\n// ' + Math.random() + '\n' + Object.entries(m.defines || {}).map(([k, v]) => `#define ${k} ${v}`).join('\n') + '\n#define SALT ' + (Math.random() * 1e6 | 0) + '\n';
    const salt = (s) => s.replace(/void main\(\) \{/, 'void main() {\n  if (gl_' + (s === m.vertexShader ? 'VertexID == -' : 'FragCoord.x == -') + (1 + (Math.random() * 1e6 | 0)) + (s === m.vertexShader ? '' : '.0') + ') return;');
    const p = gl.createProgram(), t = performance.now();
    for (const [type, src] of [[gl.VERTEX_SHADER, m.vertexShader], [gl.FRAGMENT_SHADER, m.fragmentShader]]) { const s = gl.createShader(type); gl.shaderSource(s, head + salt(src)); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p);
    while (ext && !gl.getProgramParameter(p, ext.COMPLETION_STATUS_KHR) && performance.now() - t < limit) await pause();
    const ms = Math.round(performance.now() - t);
    if (ms >= limit) { out[name] = '> ' + ms; break; }
    out[name] = gl.getProgramParameter(p, gl.LINK_STATUS) ? ms : 'ERROR ' + gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join(' ').slice(0, 400);
  }
  return out;
}

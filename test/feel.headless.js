// Runs the whole game without a graphics card, for measurements only (recoil, camera curves, clicks): nothing is drawn.
// Open http://localhost:8123/ in a browser without WebGL2 (the game says it did not start), then in the console:
//   await import('/test/feel.headless.js'); const F = await import('/test/feel.js'); await F.start('podworko'); F.patterns();
const GL = WebGL2RenderingContext, K = {};
for (const k of Object.getOwnPropertyNames(GL)) if (typeof GL[k] === 'number') K[k] = GL[k];
const answers = {
  getContextAttributes: () => ({ alpha: false, antialias: false }), getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
  getSupportedExtensions: () => [], isContextLost: () => false, checkFramebufferStatus: () => K.FRAMEBUFFER_COMPLETE, getError: () => 0,
  getShaderInfoLog: () => '', getProgramInfoLog: () => '', getShaderSource: () => '', getAttribLocation: () => -1, getUniformBlockIndex: () => 0xffffffff,
  clientWaitSync: () => K.ALREADY_SIGNALED, getSyncParameter: () => K.SIGNALED, getShaderParameter: () => true,
  getProgramParameter: (p, n) => (n === K.ACTIVE_UNIFORMS || n === K.ACTIVE_ATTRIBUTES || n === K.ACTIVE_UNIFORM_BLOCKS ? 0 : true),
  getParameter: (n) => (n === K.VERSION ? 'WebGL 2.0' : n === K.SHADING_LANGUAGE_VERSION ? 'WebGL GLSL ES 3.00' : n === K.VENDOR || n === K.RENDERER ? 'none'
    : n === K.VIEWPORT || n === K.SCISSOR_BOX ? new Int32Array([0, 0, 1280, 720]) : n === K.MAX_TEXTURE_SIZE ? 8192 : 16),
};
const made = new WeakMap(), real = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
  if (type !== 'webgl2') return real.call(this, type, ...rest);
  if (!made.has(this)) {
    made.set(this, new Proxy(Object.create(GL.prototype), {
      get: (o, p) => {
        if (p === 'canvas') return this;
        if (p === 'drawingBufferWidth') return this.width;
        if (p === 'drawingBufferHeight') return this.height;
        if (typeof p !== 'string') return undefined;
        if (p in K) return K[p];
        return answers[p] || (p.startsWith('create') ? () => ({}) : p.startsWith('is') ? () => true : () => null);
      },
      set: () => true,
    }));
  }
  return made.get(this);
};
export const errors = [];
const say = console.error; console.error = (...a) => { errors.push(a.map((x) => (x && x.stack) || String(x)).join(' ').slice(0, 700)); say(...a); };
if (!window.GRAFIT) {
  // main.js already failed once in this page, so a second copy of it is started.
  const at = location.origin + '/js/', code = (await (await fetch(at + 'main.js')).text()).replace(/from '\.\//g, "from '" + at).replace(/import\('\.\//g, "import('" + at);
  await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  for (let i = 0; i < 75 && !window.GRAFIT; i++) await new Promise((r) => setTimeout(r, 200));
}

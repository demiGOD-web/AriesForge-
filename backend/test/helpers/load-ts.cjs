// Loads a TypeScript source file for behavioural tests WITHOUT installing NestJS/Prisma:
// the file is transpiled in memory and third-party modules are replaced by test stubs.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

/* P0 #4 (v0.1.0.2): this used to fall back to `npm root -g` and require
   TypeScript from there. On any machine where TypeScript is a local
   devDependency (the normal case) that path does not exist, so the whole
   backend suite died at require time with MODULE_NOT_FOUND before a single
   test ran. Resolution order is now: local node_modules -> global root ->
   a clear, actionable error. */
function loadTypeScript() {
  const tried = [];
  try { return require('typescript'); } catch (e) { tried.push('local node_modules'); }
  try {
    const globalRoot = cp.execFileSync('npm', ['root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const p = path.join(globalRoot, 'typescript');
    tried.push(p);
    return require(p);
  } catch (e) { tried.push('global npm root'); }
  throw new Error(
    'TypeScript is required to run the backend tests but was not found. Tried: ' +
    tried.join(', ') + '. Run `npm install` in backend/ (typescript is a devDependency).'
  );
}
const ts = loadTypeScript();
const root = path.resolve(__dirname, '..', '..');
const cache = new Map();

function loadTs(relPath, stubs = {}) {
  const file = path.resolve(root, relPath);
  const key = file + '|' + Object.keys(stubs).join(',');
  if (cache.has(key)) return cache.get(key).exports;
  const source = fs.readFileSync(file, 'utf8');
  const out = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021, experimentalDecorators: true, emitDecoratorMetadata: false }, fileName: file }).outputText;
  const mod = { exports: {} };
  cache.set(key, mod);
  const localRequire = (name) => {
    if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name];
    if (name.startsWith('.')) {
      const base = path.resolve(path.dirname(file), name);
      for (const cand of [base + '.ts', path.join(base, 'index.ts')]) if (fs.existsSync(cand)) return loadTs(path.relative(root, cand), stubs);
    }
    if (name === 'crypto' || name.startsWith('node:')) return require(name);
    throw new Error(`Unstubbed import "${name}" while loading ${relPath}`);
  };
  new Function('exports', 'require', 'module', '__filename', '__dirname', out)(mod.exports, localRequire, mod, file, path.dirname(file));
  return mod.exports;
}

/** Stand-in for @nestjs/common: any *Exception becomes an Error subclass named after it. */
const nestCommon = new Proxy({}, {
  get(_t, name) {
    if (name === '__esModule') return undefined;
    if (name === 'Injectable') return () => () => undefined;
    return class extends Error { constructor(m) { super(typeof m === 'string' ? m : JSON.stringify(m)); this.name = String(name); } };
  },
});

module.exports = { loadTs, nestCommon, root, ts };

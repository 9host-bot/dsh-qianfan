// Smoke-test the browser client half without a browser:
// evaluate dsh-qianfan/client.js as a CommonJS module with a fake
// window.__ModuleLoader__ + fake ctx services, then drive apply().
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'client.js'), 'utf8');

let loaded = null;
const fakeWindow = {
  __ModuleLoader__: {
    load(entry) {
      loaded = entry;
    },
  },
};

const fakeReact = {
  createElement: (...args) => ({ type: 'el', args }),
  Fragment: 'fragment',
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useMemo: (fn) => fn(),
  useEffect: () => {},
  useSyncExternalStore: (sub, get) => get(),
  useCallback: (fn) => fn,
  useRef: (v) => ({ current: v }),
};

const factory = new Function('window', 'require', 'module', 'exports', src + '\nreturn undefined;');
const moduleShim = { exports: {} };
factory(fakeWindow, (name) => {
  if (name === 'react') return fakeReact;
  throw new Error('unexpected require(' + JSON.stringify(name) + ')');
}, moduleShim, moduleShim.exports);

if (!loaded) {
  console.log('FAIL: __ModuleLoader__.load was not called');
  process.exit(1);
}
console.log('id:', loaded.id);
console.log('has factory:', typeof loaded.factory === 'function');

const mod = loaded.factory((name) => {
  if (name === 'react') return fakeReact;
  throw new Error('unexpected require(' + JSON.stringify(name) + ')');
});
console.log('inject:', JSON.stringify(mod.inject));
console.log('apply:', typeof mod.apply);

const registered = [];
const effects = [];
const ctx = {
  effect(fn, label) {
    effects.push(label);
    return fn();
  },
  slots: {
    inject: (slot, fn) => fn(),
    register(options, component) {
      registered.push({ options, component });
      return () => {};
    },
    entries: () => [],
    getVersion: () => 1,
    subscribe: () => () => {},
  },
  locale: { register: () => {}, bind: () => (k) => k },
  get(name) {
    if (name === 'configForms') {
      // The real ConfigForm: getSnapshot / subscribe / mutate / set / unset.
      const snapshot = {
        status: 'ready',
        value: {
          apiKey: '',
          baseURL: 'https://qianfan.baidubce.com/v2/tokenplan/personal',
          models: ['deepseek-v4.1-flash-1017', 'glm-5.3-flash'],
        },
        base: undefined,
        user: undefined,
        revision: 7,
        writable: true,
        secrets: [{ path: ['apiKey'], set: true }],
      };
      return {
        get: (ns) => ({
          getSnapshot: () => snapshot,
          subscribe: () => () => {},
          mutate: async (ops, expected) => {
            console.log('  mutate called with', JSON.stringify(ops), 'rev', expected);
            return true;
          },
          set: async () => true,
          unset: async () => true,
        }),
        describe: () => ({ namespace: () => undefined }),
        whileServed: () => () => {},
      };
    }
    return undefined;
  },
};

mod.apply(ctx);

console.log('effects:', JSON.stringify(effects));
if (registered.length !== 1) {
  console.log('FAIL: expected 1 slot registration, got', registered.length);
  process.exit(1);
}
for (const reg of registered) {
  console.log('slot:', reg.options.name, 'id:', reg.options.id, 'order:', reg.options.order);
  if (reg.options.label) {
    console.log('  label:', typeof reg.options.label === 'function' ? reg.options.label() : reg.options.label);
  }
  if (reg.options.inject) console.log('  inject faces:', JSON.stringify(Object.keys(reg.options.inject())));
  console.log('  component type:', typeof reg.component, reg.component.name || '');
}

const section = registered.find((r) => r.options.name === 'settings.section');
if (!section) {
  console.log('FAIL: settings.section not registered');
  process.exit(1);
}

// Render the page with a fake element factory: a hook-order bug throws here
// instead of showing a blank page in the GUI.
try {
  const tree = section.component(section.options.inject());
  console.log('settings page renders:', Array.isArray(tree.args) ? 'yes' : 'no');
} catch (error) {
  console.log('FAIL: settings page threw:', error.message);
  process.exit(1);
}

// The account API is the only data source now: make sure the module agrees on
// the route and never falls back to the deleted quota endpoints.
if (src.includes('/api/qianfan-quota')) {
  console.log('FAIL: client still references the removed quota route');
  process.exit(1);
}
for (const needle of ['/api/qianfan-accounts', '新增账号', '设为默认']) {
  if (!src.includes(needle)) {
    console.log('FAIL: client.js is missing', needle);
    process.exit(1);
  }
}
console.log('OK');

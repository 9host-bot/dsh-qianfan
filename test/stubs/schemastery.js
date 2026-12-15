// Minimal chainable Schema stand-in so index.js can load without DSH runtime packages.
function chain() {
  const fn = () => chain()
  return new Proxy(fn, {
    get(_target, prop) {
      if (prop === 'then') return undefined
      return () => chain()
    },
    apply() { return chain() },
  })
}
const Schema = new Proxy({}, {
  get() { return () => chain() },
})
export default Schema

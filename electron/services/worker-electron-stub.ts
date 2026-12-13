import { registerHooks } from 'node:module'

export function stubElectron(electronExports: readonly string[]): void {
  const stub = [
    'export default {}',
    ...electronExports.filter(name => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name)).map(name => `export const ${name} = undefined`),
  ].join('\n')
  registerHooks({
    resolve: (specifier, context, next) => specifier === 'electron'
      ? { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true }
      : next(specifier, context),
  })
}

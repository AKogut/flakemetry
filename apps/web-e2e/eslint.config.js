import base from '@flakemetry/eslint-config'

export default [{ ignores: ['playwright-report/**', 'test-results/**', '.auth/**'] }, ...base]

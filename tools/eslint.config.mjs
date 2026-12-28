// 仅检查发布入口及其自有模块，不把原生桥或其他页面里的函数当成全局常量。
const globals = 'AbortController AbortSignal Blob CompressionStream DecompressionStream FileReader MutationObserver Response TextDecoder TextEncoder URL URLSearchParams atob btoa clearInterval clearTimeout confirm console crypto document fetch indexedDB localStorage location matchMedia navigator performance requestAnimationFrame setInterval setTimeout window';
export default [
  {
    files: ['public/next/*.js','public/lib/**/*.js','public/{ai-local,backup,idb-store,local-api,local-bootstrap,local-handler,sqljs-engine,crop-math}.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      globals: Object.fromEntries(globals.split(' ').map(name => [name, 'readonly'])),
    },
    rules: {
      'no-undef': ['error', { typeof: true }],
      'no-dupe-keys': 'error',
      'no-redeclare': 'error',
      'no-unreachable': 'error',
    },
  },
  { files: ['public/crop-math.js'], languageOptions: {globals: { module: 'readonly' }} },
  { files: ['public/next/sw-local.js'], languageOptions: {globals: { self: 'readonly' }} },
];

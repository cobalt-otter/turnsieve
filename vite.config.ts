import { defineConfig } from 'vite'

export default defineConfig({
  base: '/turnsieve/',
  build: { outDir: 'site', target: 'es2022' },
  plugins: [{
    name: 'offline-policy',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace('<head>', `<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; font-src 'self'; img-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'">`)
      },
    },
  }],
})

import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 10000 },
  plugins: [
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: null,
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,png,svg,webmanifest}'],
        maximumFileSizeToCacheInBytes: 20 * 1024 * 1024,
      },
      manifest: {
        name: '譜面ビューワ',
        short_name: '譜面',
        description: 'MusicXML の譜面を見て、ピアノの音で鳴らす',
        lang: 'ja',
        start_url: './',
        scope: './',
        display: 'standalone',
        background_color: '#1f2328',
        theme_color: '#1f2328',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        share_target: {
          action: './share',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: {
            files: [
              {
                name: 'score',
                accept: [
                  'application/vnd.recordare.musicxml+xml',
                  'application/vnd.recordare.musicxml',
                  'application/xml',
                  'text/xml',
                  'application/octet-stream',
                  'application/zip',
                  '.musicxml',
                  '.mxl',
                  '.xml',
                ],
              },
            ],
          },
        },
      } as any,
    }),
  ],
});

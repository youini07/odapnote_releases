import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [
    react(),
    // Windows + Node 24 환경에서 @tailwindcss/vite 내부 LightningCSS NAPI 크래시(0xC0000409) 방지
    // (CSS 축소는 Vite 기본 esbuild cssMinify가 대신 수행)
    tailwindcss({ optimize: false }),
  ],
  base: './', // Electron 호환을 위한 상대 경로
  server: {
    port: 5177,
    strictPort: true,
    watch: {
      ignored: ['**/data/**', '**/문제집이미지/**', '**/*.json']
    }
  },
  build: {
    minify: 'esbuild',
    // OneDrive 동기화 폴더(dist/) 내 리파스 파일 삭제 시 Windows Node 24에서 발생하는
    // 0xC0000409 크래시를 방지하기 위해 emptyOutDir 비활성화
    emptyOutDir: false,
  }
});

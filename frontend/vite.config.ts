import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 各页面从本地数据服务读取记录，入口位于 src/api/local-service.ts。
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 关掉自动打开页面：起服务时只打印地址，不拉起浏览器
    open: false,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        app: 'index.html',
        desk: 'desk.html',
        audit: 'release-audit.html',
        reader: 'release-notice.html',
        readerGuides: 'reader-guides.html',
        fieldGuidePacket: 'field-guide-packet.html',
        guideMeasure: 'guide-measure.html',
        guideMeasureCheck: 'guide-measure-check.html',
        resourcePlanning: 'reader-resource-planning.html',
        readerReadiness: 'release-readiness.html',
        readerService: 'release-service.html',
        releaseSmoke: 'release-smoke.html',
        routeReadiness: 'route-readiness.html',
        handover: 'release-handover.html',
        site: 'site-notice.html',
        siteArrivals: 'site-arrivals.html',
        receipt: 'site-receipt.html',
        dispatch: 'release-dispatch.html',
        preparation: 'dispatch-preparation.html',
        media: 'release-media.html',
        maintenanceReview: 'maintenance-review.html',
        diagnosticEvidence: 'diagnostic-evidence.html',
        diagnosticArchive: 'diagnostic-archive.html',
        diagnosticRecheck: 'diagnostic-recheck.html',
        shuttle: 'site-shuttle.html',
        shuttleDesk: 'site-shuttle-desk.html',
        shuttleArchive: 'shuttle-station-archive.html',
        shuttleDeparture: 'site-shuttle-departure.html',
        shuttleDisplay: 'site-shuttle-display.html',
        shuttleDriver: 'shuttle-driver.html',
      },
    },
    sourcemap: process.env.INTERNAL_DEBUG === '1' ? 'hidden' : false,
  },
})

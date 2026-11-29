import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  server: {
    host: "0.0.0.0",
    port: 3000,
    hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
  },
  build: {
    rollupOptions: {
      output: {
        // Vendor code changes far less often than game code, so give each big
        // dependency its own hashed chunk: a game update then leaves the
        // browser's copies of three, React and the icon set untouched. The
        // entry keeps the `index-<hash>.js` name that scripts/verify-deploy.mjs
        // reads as the freshness marker.
        manualChunks: {
          three: ["three"],
          react: ["react", "react-dom"],
          icons: ["lucide-react"],
        },
      },
    },
  },
});

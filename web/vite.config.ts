import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// SolarChain web app. Dev server on 5173 (Vite default).
// Reads contract artifacts from public/data at runtime; no addresses hardcoded.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
  },
});

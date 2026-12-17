import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development the page talks to the call server through Vite, so both share one origin.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": { target: `http://127.0.0.1:${process.env.MB_PORT ?? 8787}`, ws: true },
    },
  },
});

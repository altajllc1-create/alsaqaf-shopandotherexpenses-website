import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Two pages: Drivers & Fleet (index.html) and the public driver application (/apply, see vercel.json).
const applyRoute = server => {
  server.middlewares.use((req, _res, next) => {
    if (/^apply\./.test(req.headers.host || "") && req.url === "/") req.url = "/apply"; // like the live Fast Hawks address
    if (/^\/apply\/?(\?|$)/.test(req.url)) req.url = req.url.replace(/^\/apply\/?/, "/drivers/apply.html");
    next();
  });
};

// Served at /drivers/ next to the expenses site, so both share one login.
export default defineConfig({
  base: "/drivers/",
  plugins: [react(), { name: "apply-route", configureServer: applyRoute, configurePreviewServer: applyRoute }],
  build: { rollupOptions: { input: { main: "index.html", apply: "apply.html" } } }
});

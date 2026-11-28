import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// Served at /payroll/ next to the expenses site, so both share one login.
export default defineConfig({ base: "/payroll/", plugins: [react()] });

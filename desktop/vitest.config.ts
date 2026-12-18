import { defineConfig } from "vitest/config";
import renderer from "./vite.renderer.config.ts";

export default defineConfig({ resolve: renderer.resolve, test: { include: ["test/**/*.test.ts"] } });

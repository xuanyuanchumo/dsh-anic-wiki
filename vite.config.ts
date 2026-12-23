/**
 * 唯一构建/测试/检查配置（ADR-005）：pack=Host、build=Client、test=Vitest、lint/fmt=Oxc。
 */
import { defineConfig } from "vite-plus";
import { dshClientLoader } from "./build/plugins/dsh-client-loader";

export default defineConfig({
  plugins: [dshClientLoader()],
  css: {
    modules: { generateScopedName: "_[hash:base64:4]" },
  },
  build: {
    lib: {
      entry: "src/client/index.tsx",
      formats: ["cjs"],
      fileName: () => "client-core.cjs",
    },
    outDir: "dist/.client-tmp",
    emptyOutDir: true,
    minify: true,
    sourcemap: false,
    cssCodeSplit: false,
    rollupOptions: {
      external: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
      output: { exports: "named" },
    },
  },
  pack: {
    entry: { host: "src/index.ts" },
    format: ["esm"],
    dts: true,
    tsconfig: "tsconfig.host.json",
    clean: true,
    sourcemap: false,
    outDir: "dist",
    fixedExtension: false,
    deps: { neverBundle: [/^@deepseek-ai\//, /^node:/] },
  },
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/core/**", "src/engines/**"],
      reporter: ["text"],
      thresholds: { lines: 90, functions: 85 },
    },
  },
  lint: {
    ignorePatterns: ["dist/**", ".audit/**"],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
});

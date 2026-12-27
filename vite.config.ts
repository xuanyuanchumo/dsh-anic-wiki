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
    // Windows 高负载/覆盖率插桩下，真实 git 子进程与 FileGuard fsync 单测可能超过默认 5s；
    // 统一提高到 30s 避免资源竞争假超时（真正挂起仍会在 30s 失败），个别慢测试保持更宽冗余。
    testTimeout: 30_000,
    hookTimeout: 30_000,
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

// @vitest-environment jsdom
/**
 * 客户端打包 loader 回归：模块重载时复用并更新既有 scoped style，避免旧样式残留或重复 style 节点。
 */
import { describe, expect, it } from "vite-plus/test";
import { scopeCss, wrapClientBundle } from "../../build/plugins/dsh-client-loader";

interface ModuleDef {
  id: string;
  factory: (require: (name: string) => unknown) => Record<string, unknown>;
}

describe("client loader style lifecycle", () => {
  it("keeps multiline template literals verbatim without injecting wrapper indentation", () => {
    const g = window as unknown as { __ModuleLoader__?: { load(def: ModuleDef): void } };
    const previous = g.__ModuleLoader__;
    let loaded: ModuleDef | undefined;
    g.__ModuleLoader__ = {
      load(def) {
        loaded = def;
      },
    };
    try {
      // 模拟压缩器把 `\n` 转义输出为跨行模板字符串的真实形态。
      const inner =
        "var encoded = `provider\nmodel`;\n" +
        "var separator = `\n`;\n" +
        "module.exports = { encoded, index: encoded.indexOf(separator) };";
      const wrapped = wrapClientBundle(inner, "");
      expect(wrapped).toContain(inner);
      // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
      new Function(wrapped)();
      const requireStub = (name: string): never => {
        throw new Error(`unexpected require: ${name}`);
      };
      const exported = loaded!.factory(requireStub);
      expect(exported.encoded).toBe("provider\nmodel");
      expect(exported.index).toBe(8);
    } finally {
      if (previous) g.__ModuleLoader__ = previous;
      else Reflect.deleteProperty(g, "__ModuleLoader__");
    }
  });

  it("reuses the scoped style element and refreshes its CSS on module reload", () => {
    const g = window as unknown as { __ModuleLoader__?: { load(def: ModuleDef): void } };
    const previous = g.__ModuleLoader__;
    let loaded: ModuleDef | undefined;
    g.__ModuleLoader__ = {
      load(def) {
        loaded = def;
      },
    };
    try {
      const css = ".fresh { color: red }";
      const code = wrapClientBundle("module.exports = { reloaded: true };", css);
      // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
      new Function(code)();
      expect(loaded?.id).toBe("dsh-anic-wiki");
      const requireStub = (name: string): never => {
        throw new Error(`unexpected require: ${name}`);
      };
      const first = loaded!.factory(requireStub);
      expect(first.reloaded).toBe(true);
      let styles = document.querySelectorAll("style[data-anic-wiki-style]");
      expect(styles).toHaveLength(1);
      expect(styles[0]!.textContent).toBe(scopeCss(css));

      styles[0]!.textContent = "stale rules";
      // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
      new Function(code)();
      loaded!.factory(requireStub);
      styles = document.querySelectorAll("style[data-anic-wiki-style]");
      expect(styles).toHaveLength(1);
      expect(styles[0]!.textContent).toBe(scopeCss(css));
    } finally {
      if (previous) g.__ModuleLoader__ = previous;
      else Reflect.deleteProperty(g, "__ModuleLoader__");
      document.querySelectorAll("style[data-anic-wiki-style]").forEach((el) => el.remove());
    }
  });
});

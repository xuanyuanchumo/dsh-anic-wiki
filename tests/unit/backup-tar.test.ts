/**
 * 备份 tar.gz 编码测试：确定性输出、路径校验与重复条目拒绝。
 */
import { describe, expect, it } from "vite-plus/test";
import zlib from "node:zlib";
import { buildTarGz } from "../../src/host/backup-tar";

describe("buildTarGz", () => {
  it("is deterministic, sorted and produces a valid gzip tar stream", () => {
    const entries = [
      { path: "files/b.txt", data: Buffer.from("beta\n", "utf8") },
      { path: "manifest.json", data: Buffer.from("{}\n", "utf8") },
      {
        path: `files/${"a".repeat(90)}/${"b".repeat(80)}.md`,
        data: Buffer.from("long\n", "utf8"),
      },
    ];
    const first = buildTarGz(entries, 1000);
    const second = buildTarGz([...entries].reverse(), 1000);
    expect(first.equals(second)).toBe(true);
    const tar = zlib.gunzipSync(first);
    expect(tar.length % 512).toBe(0);
    const firstHeader = tar.subarray(0, 512).toString("utf8");
    expect(firstHeader).toContain(`files/${"a".repeat(90)}`);
    expect(tar.toString("utf8")).toContain("files/b.txt");
    expect(tar.subarray(-1024).every((b) => b === 0)).toBe(true);
  });

  it("rejects traversal, duplicate and overlong paths", () => {
    expect(() => buildTarGz([{ path: "../escape", data: Buffer.from("x") }])).toThrow(
      "归档条目路径包含穿越片段",
    );
    expect(() => buildTarGz([{ path: "/abs", data: Buffer.from("x") }])).toThrow("路径非法");
    expect(() =>
      buildTarGz([
        { path: "a.txt", data: Buffer.from("1") },
        { path: "a.txt", data: Buffer.from("2") },
      ]),
    ).toThrow("重复路径");
    expect(() => buildTarGz([{ path: `${"x".repeat(300)}.md`, data: Buffer.from("x") }])).toThrow(
      "路径过长",
    );
  });

  /**
   * TAR-1 回归：USTAR 的 name(100)/prefix(155) 上限是**字节**，旧实现按 UTF-16 码元判断，
   * 中文页面名会在"码元没超"时被字节截断且不抛错（实测 90 个「知」→ 只解出 33 字符），
   * 导致归档条目名与 manifest 不一致、按清单恢复时找不到文件。
   */
  it("round-trips CJK paths byte-exactly instead of silently truncating", () => {
    const readName = (tar: Buffer, offset = 0): string => {
      const raw = tar.subarray(offset, offset + 100);
      const end = raw.indexOf(0);
      return raw.subarray(0, end < 0 ? 100 : end).toString("utf8");
    };
    const readPrefix = (tar: Buffer, offset = 0): string => {
      const raw = tar.subarray(offset + 345, offset + 345 + 155);
      const end = raw.indexOf(0);
      return raw.subarray(0, end < 0 ? 155 : end).toString("utf8");
    };

    // 1) CJK 路径在 100 字节内：必须原样进入 name 字段
    const shortCjk = `files/${"知".repeat(20)}.md`; // 20*3 + 7 = 67 字节
    expect(Buffer.byteLength(shortCjk, "utf8")).toBeLessThanOrEqual(100);
    const tar1 = zlib.gunzipSync(buildTarGz([{ path: shortCjk, data: Buffer.from("x") }], 0));
    expect(readName(tar1)).toBe(shortCjk);
    expect(readPrefix(tar1)).toBe("");

    // 2) 码元 ≤100 但字节 >100 的 CJK 路径：旧实现会静默截断，现在必须抛错而非产出损坏归档
    const cjkOverBytes = `${"知".repeat(40)}.md`; // 40 码元 ≤100，但 123 字节 >100
    expect(Array.from(cjkOverBytes).length).toBeLessThanOrEqual(100);
    expect(Buffer.byteLength(cjkOverBytes, "utf8")).toBeGreaterThan(100);
    expect(() => buildTarGz([{ path: cjkOverBytes, data: Buffer.from("x") }])).toThrow("过长");

    // 3) 需要在 / 处拆成 prefix+name 的 CJK 路径：两段都要按字节校验且拼接后一致
    const dir = `${"目".repeat(30)}`; // 90 字节
    const base = `${"录".repeat(20)}.md`; // 63 字节
    const longCjk = `${dir}/${base}`;
    const tar3 = zlib.gunzipSync(buildTarGz([{ path: longCjk, data: Buffer.from("x") }], 0));
    expect(`${readPrefix(tar3)}/${readName(tar3)}`).toBe(longCjk);
  });
});

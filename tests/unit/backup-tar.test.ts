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
});

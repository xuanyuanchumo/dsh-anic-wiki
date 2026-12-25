/**
 * 只读编译预览表单本地校验单测：条数/字符集/页面 ID 上限与 Host 合约同口径，不静默截断。
 */
import { describe, expect, it } from "vite-plus/test";
import { buildCompilePreviewInput } from "../../src/client/views/compile-preview-form";

const base = {
  docId: "",
  chunkIds: "",
  summary: "",
  title: "",
  type: "",
  tags: "",
  aliases: "",
  related: "",
};

describe("buildCompilePreviewInput", () => {
  it("builds a normalized request and dedupes chunk ids", () => {
    const res = buildCompilePreviewInput({
      ...base,
      docId: " doc-1 ",
      chunkIds: "1, 2，2",
      summary: " 摘要 ",
      related: "deploy-guide, other-page",
    });
    expect(res).toEqual({
      ok: true,
      value: {
        docId: "doc-1",
        chunkIds: [1, 2],
        summary: "摘要",
        relatedPageIds: ["deploy-guide", "other-page"],
      },
    });
  });

  it("rejects related ids over 5, invalid page ids and overlong lists", () => {
    expect(buildCompilePreviewInput({ ...base, summary: "x", related: "a,b,c,d,e,f" })).toEqual({
      ok: false,
      error: "关联页面 ID最多 5 项",
    });
    expect(buildCompilePreviewInput({ ...base, summary: "x", related: "Bad_ID" })).toMatchObject({
      ok: false,
    });
    const manyTags = Array.from({ length: 21 }, (_, i) => `t${i}`).join(",");
    expect(buildCompilePreviewInput({ ...base, summary: "x", tags: manyTags })).toEqual({
      ok: false,
      error: "标签最多 20 项",
    });
    expect(buildCompilePreviewInput({ ...base, summary: "x", aliases: "a".repeat(81) })).toEqual({
      ok: false,
      error: "别名单项最多 80 字符",
    });
    expect(buildCompilePreviewInput({ ...base, docId: "", chunkIds: "1" })).toEqual({
      ok: false,
      error: "指定片段编号前需先选择来源文档",
    });
    expect(buildCompilePreviewInput({ ...base })).toEqual({
      ok: false,
      error: "请选择来源文档或填写摘要",
    });
  });
});

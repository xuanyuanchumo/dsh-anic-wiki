/**
 * 知识入库统一清洗与隐私脱敏规则单测（FR-57 / SEC-03）。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  cleanKnowledgeText,
  cleanSessionExperienceText,
  isUsableExperienceText,
  meaningfulLength,
} from "../../src/core/knowledge-clean";
import { redact, redactSecrets } from "../../src/core/redact";

describe("cleanKnowledgeText", () => {
  it("normalizes line endings, control chars, blank runs and trailing spaces", () => {
    const raw = "\uFEFFtitle  \r\n\r\n\r\n\r\npara \u0001\u200btext  \r\n  \r\nend\r\n";
    const res = cleanKnowledgeText(raw);
    expect(res.text).toBe("title\n\npara text\n\nend");
    expect(res.changed).toBe(true);
    expect(res.stats.removedControlChars).toBeGreaterThanOrEqual(1);
    expect(res.stats.collapsedBlankRuns).toBeGreaterThanOrEqual(1);
  });

  it("dedupes adjacent long repeated lines but preserves short repeated lines", () => {
    const longLine = "this is a repeated knowledge line";
    const raw = [longLine, longLine, "x", "x", "done"].join("\n");
    const res = cleanKnowledgeText(raw);
    expect(res.text).toBe([longLine, "x", "x", "done"].join("\n"));
    expect(res.stats.dedupedLines).toBe(1);
  });

  it("supports maxChars truncation and non-string input safely", () => {
    const res = cleanKnowledgeText("abcdefghijklmnopqrstuvwxyz", { maxChars: 10 });
    expect(Array.from(res.text).length).toBeLessThanOrEqual(11);
    expect(res.text.endsWith("…")).toBe(true);
    const bad = cleanKnowledgeText(123 as unknown as string);
    expect(bad).toMatchObject({ text: "", changed: false });
  });

  it("keeps technical content (code fences, urls, emails) intact", () => {
    const raw = "see https://example.com/a?b=1\nuser@example.com\n```js\nconst a = 1;\n```";
    const res = cleanKnowledgeText(raw);
    expect(res.text).toBe(raw);
    expect(res.stats.redacted).toBe(false);
  });
});

describe("cleanSessionExperienceText", () => {
  it("filters role prefixes and filler lines, neutralizes headings and wikilinks", () => {
    const raw = [
      "User: 帮我总结一下这个结论",
      "Assistant: 好的，我们确认了部署流程需要先迁移索引。",
      "谢谢",
      "收到！",
      "# 标题",
      "参见 [[some-page]] 与 ## 小节",
    ].join("\n");
    const res = cleanSessionExperienceText(raw);
    expect(res.filteredFiller).toBeGreaterThanOrEqual(3);
    expect(res.text).toContain("部署流程需要先迁移索引");
    expect(res.text).not.toContain("User:");
    expect(res.text).not.toContain("Assistant:");
    expect(res.text).not.toContain("谢谢");
    expect(res.text).toContain("＃ 标题");
    expect(res.text).toContain("[ [some-page] ]");
    expect(res.text).not.toContain("[[");
  });

  it("redacts secrets before persistence", () => {
    const raw =
      "使用 ghp_abcdefgh12345678 与 AKIAABCDEFGHIJKLMNOP 访问；api_key=supersecret123，路径 /home/alice/project。";
    const res = cleanSessionExperienceText(raw);
    expect(res.stats.redacted).toBe(true);
    expect(res.text).not.toContain("ghp_abcdefgh12345678");
    expect(res.text).not.toContain("AKIAABCDEFGHIJKLMNOP");
    expect(res.text).not.toContain("supersecret123");
    expect(res.text).not.toContain("/home/alice");
    expect(res.text).toContain("api_key=[secret]");
  });

  it("enforces quality gate for shallow chatter but allows opt-out for capture truncation", () => {
    const chatter = cleanSessionExperienceText("好的\n嗯嗯\n谢谢");
    expect(chatter.text).toBe("");
    expect(isUsableExperienceText(chatter.text)).toBe(false);
    expect(meaningfulLength("hello, world! 你好")).toBeGreaterThanOrEqual(10);

    const opts = { minMeaningfulChars: 0 };
    expect(cleanSessionExperienceText("😀".repeat(5), opts).text).toBe("😀".repeat(5));
    expect(cleanSessionExperienceText("😀".repeat(5)).text).toBe("");
  });

  it("applies maxChars after cleaning", () => {
    const raw = "User: " + "有效结论与实施步骤".repeat(30);
    const res = cleanSessionExperienceText(raw, { maxChars: 20 });
    expect(Array.from(res.text).length).toBeLessThanOrEqual(21);
    expect(res.text.endsWith("…")).toBe(true);
    expect(res.text).not.toContain("User:");
  });

  it("returns empty for blank or non-string input", () => {
    expect(cleanSessionExperienceText("   ").text).toBe("");
    expect(cleanSessionExperienceText(undefined as unknown as string).text).toBe("");
  });
});

describe("redact extended secret rules", () => {
  it("redacts PATs, AWS keys, JWTs, private keys and generic secrets idempotently", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop1234";
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAK\n-----END RSA PRIVATE KEY-----";
    const raw = `pat github_pat_${"a".repeat(24)} aws AKIAABCDEFGHIJKLMNOP jwt ${jwt}\n${pem}\npassword: mySecretValue!`;
    const once = redact(raw);
    expect(once).not.toContain("github_pat_");
    expect(once).not.toContain("AKIAABCDEFGHIJKLMNOP");
    expect(once).not.toContain(jwt);
    expect(once).toContain("[private-key]");
    expect(once).toContain("password: [secret]");
    expect(redact(once)).toBe(once);
  });

  it("redactSecrets redacts credentials but preserves emails and paths for imported docs", () => {
    const raw =
      "联系 dev@example.com 路径 C:\\Users\\alice\\notes.md Bearer abcdefghijklmnop email a@b.co /home/zhang/doc.md";
    const out = redactSecrets(raw);
    expect(out).not.toContain("abcdefghijklmnop");
    expect(out).toContain("Bearer [secret]");
    expect(out).toContain("dev@example.com");
    expect(out).toContain("C:\\Users\\alice\\notes.md");
    expect(out).toContain("/home/zhang/doc.md");
    expect(redactSecrets(out)).toBe(out);
  });
});

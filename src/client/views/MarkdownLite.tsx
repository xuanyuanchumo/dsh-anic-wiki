/**
 * 轻量安全 Markdown 渲染：标题/段落/列表/代码块/引用/分隔线/行内代码/粗体/HTTP(S) 链接/引用锚点。
 * 边界：完全使用 React 文本节点渲染，不使用 innerHTML；原始 HTML 一律按纯文本展示；拒绝非 http(s) 链接；
 * 引用锚点 [kb:docId#chunkId] 与 Wiki 内链 [[pageId|别名]] 仅在提供对应回调时渲染为按钮，否则保持纯文本。
 * 质量属性：FR-39、FR-55、FR-86、SEC-03、SEC-06、RD-04、MNT-01。
 */
import { Fragment, type ReactNode } from "react";
import kbReader from "./kb-reader.module.css";
import { WIKI_LINK_INLINE_SOURCE, parseWikiLinkToken } from "../../shared/wiki-links";

export interface OutlineItem {
  id: string;
  level: number;
  text: string;
}

export type CitationClickHandler = (docId: string, chunkId: number) => void;
export type WikiLinkClickHandler = (pageId: string) => void;

const CITATION_TOKEN_RE = /^\[kb:([a-f0-9]{16})#(\d{1,9})\]$/;
const INLINE_TOKEN_RE = new RegExp(
  `(\`[^\`]+\`|\\*\\*[^*]+\\*\\*|\\[[^\\]]+\\]\\((https?:\\/\\/[^\\s)]+)\\)|\\[kb:[a-f0-9]{16}#\\d{1,9}\\]|${WIKI_LINK_INLINE_SOURCE})`,
  "g",
);

function headingText(raw: string): string {
  return raw
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[[^\]]+\]\]/g, (token) => parseWikiLinkToken(token)?.label ?? token)
    .trim();
}

function isFence(line: string): boolean {
  return /^\s*```/.test(line);
}

/** 从 Markdown 提取标题大纲；与 MarkdownLite 使用相同的 idPrefix 与计数规则。 */
export function extractOutline(markdown: string, idPrefix = "kb-md"): OutlineItem[] {
  const items: OutlineItem[] = [];
  let inFence = false;
  let headingIndex = 0;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (isFence(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line);
    if (!match || !match[1] || !match[2]) continue;
    const text = headingText(match[2]);
    if (!text) continue;
    items.push({
      id: `${idPrefix}-h${headingIndex}`,
      level: match[1].length,
      text,
    });
    headingIndex += 1;
  }
  return items;
}

function renderInline(
  text: string,
  keyPrefix: string,
  onCitationClick?: CitationClickHandler,
  onWikiLinkClick?: WikiLinkClickHandler,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = new RegExp(INLINE_TOKEN_RE.source, "g");
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-i${index}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code key={key} className={kbReader.mdCode}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("[kb:")) {
      const cite = CITATION_TOKEN_RE.exec(token);
      if (cite?.[1] && cite[2] !== undefined && onCitationClick) {
        const docId = cite[1];
        const chunkId = Number(cite[2]);
        const short = `[kb:${docId.slice(0, 8)}…#${chunkId}]`;
        nodes.push(
          <button
            key={key}
            type="button"
            className={kbReader.mdCite}
            title={`定位引用片段 ${docId}#${chunkId}`}
            aria-label={`定位引用片段 ${docId}#${chunkId}`}
            onClick={() => onCitationClick(docId, chunkId)}
          >
            {short}
          </button>,
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith("[[")) {
      const wiki = parseWikiLinkToken(token);
      if (wiki && onWikiLinkClick) {
        nodes.push(
          <button
            key={key}
            type="button"
            className={kbReader.mdWikiLink}
            title={`打开 Wiki 页面 ${wiki.pageId}`}
            aria-label={`打开 Wiki 页面 ${wiki.label}`}
            onClick={() => onWikiLinkClick(wiki.pageId)}
          >
            {wiki.label}
          </button>,
        );
      } else {
        nodes.push(wiki?.label ?? token);
      }
    } else {
      const label = match[1] ?? "链接";
      nodes.push(
        <a key={key} href={match[2]} target="_blank" rel="noopener noreferrer nofollow">
          {label}
        </a>,
      );
    }
    last = pattern.lastIndex;
    index += 1;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

interface Block {
  kind: "heading" | "paragraph" | "ul" | "ol" | "code" | "quote" | "hr";
  level?: number;
  language?: string;
  lines: string[];
  headingIndex?: number;
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: { kind: "ul" | "ol"; lines: string[] } | null = null;
  let headingIndex = 0;
  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", lines: paragraph });
      paragraph = [];
    }
  };
  const flushList = (): void => {
    if (list) {
      blocks.push({ kind: list.kind, lines: list.lines });
      list = null;
    }
  };
  const flushAll = (): void => {
    flushParagraph();
    flushList();
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (isFence(line)) {
      flushAll();
      const language = line.trim().replace(/^```/, "").trim();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !isFence(lines[i] ?? "")) {
        code.push(lines[i] ?? "");
        i += 1;
      }
      blocks.push({ kind: "code", language, lines: code });
      continue;
    }
    const heading = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line);
    if (heading && heading[1] && heading[2]) {
      flushAll();
      blocks.push({
        kind: "heading",
        level: heading[1].length,
        lines: [heading[2]],
        headingIndex,
      });
      headingIndex += 1;
      continue;
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      flushAll();
      blocks.push({ kind: "hr", lines: [] });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      flushAll();
      const quoteLines: string[] = [quote[1] ?? ""];
      while (i + 1 < lines.length) {
        const next = /^>\s?(.*)$/.exec(lines[i + 1] ?? "");
        if (!next) break;
        quoteLines.push(next[1] ?? "");
        i += 1;
      }
      blocks.push({ kind: "quote", lines: quoteLines });
      continue;
    }
    const ul = /^\s*[-*]\s+(.+)$/.exec(line);
    if (ul && ul[1]) {
      flushParagraph();
      if (list && list.kind !== "ul") flushList();
      list = list ?? { kind: "ul", lines: [] };
      list.lines.push(ul[1]);
      continue;
    }
    const ol = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (ol && ol[1]) {
      flushParagraph();
      if (list && list.kind !== "ol") flushList();
      list = list ?? { kind: "ol", lines: [] };
      list.lines.push(ol[1]);
      continue;
    }
    if (line.trim() === "") {
      flushAll();
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushAll();
  return blocks;
}

export function MarkdownLite(props: {
  text: string;
  idPrefix?: string;
  onCitationClick?: CitationClickHandler;
  onWikiLinkClick?: WikiLinkClickHandler;
}) {
  const { text, idPrefix = "kb-md", onCitationClick, onWikiLinkClick } = props;
  const blocks = parseBlocks(text);
  return (
    <div className={kbReader.markdown}>
      {blocks.map((block, index) => {
        const key = `${idPrefix}-b${index}`;
        if (block.kind === "heading") {
          const id = `${idPrefix}-h${block.headingIndex ?? 0}`;
          const content = renderInline(block.lines[0] ?? "", key, onCitationClick, onWikiLinkClick);
          const level = block.level ?? 1;
          if (level === 1)
            return (
              <h2 key={key} id={id} className={kbReader.mdH2}>
                {content}
              </h2>
            );
          if (level === 2)
            return (
              <h3 key={key} id={id} className={kbReader.mdH3}>
                {content}
              </h3>
            );
          return (
            <h4 key={key} id={id} className={kbReader.mdH4}>
              {content}
            </h4>
          );
        }
        if (block.kind === "paragraph") {
          return (
            <p key={key} className={kbReader.mdP}>
              {block.lines.map((line, lineIndex) => (
                <Fragment key={`${key}-l${lineIndex}`}>
                  {lineIndex > 0 ? <br /> : null}
                  {renderInline(line, `${key}-l${lineIndex}`, onCitationClick, onWikiLinkClick)}
                </Fragment>
              ))}
            </p>
          );
        }
        if (block.kind === "ul" || block.kind === "ol") {
          const ListTag = block.kind === "ul" ? "ul" : "ol";
          return (
            <ListTag key={key} className={kbReader.mdList}>
              {block.lines.map((line, lineIndex) => (
                <li key={`${key}-li${lineIndex}`}>
                  {renderInline(line, `${key}-li${lineIndex}`, onCitationClick, onWikiLinkClick)}
                </li>
              ))}
            </ListTag>
          );
        }
        if (block.kind === "code") {
          return (
            <pre key={key} className={kbReader.mdPre} data-language={block.language || undefined}>
              <code>{block.lines.join("\n")}</code>
            </pre>
          );
        }
        if (block.kind === "quote") {
          return (
            <blockquote key={key} className={kbReader.mdQuote}>
              {block.lines.map((line, lineIndex) => (
                <p key={`${key}-q${lineIndex}`}>
                  {renderInline(line, `${key}-q${lineIndex}`, onCitationClick, onWikiLinkClick)}
                </p>
              ))}
            </blockquote>
          );
        }
        return <hr key={key} className={kbReader.mdHr} />;
      })}
    </div>
  );
}

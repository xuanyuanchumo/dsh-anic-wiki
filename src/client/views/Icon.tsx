/**
 * 工作台内联 SVG 线性图标集（不使用表情符号/emoji 或图标字体）。
 * 边界：纯展示；aria-hidden + focusable=false；颜色继承 currentColor；无外部资源。
 * 质量属性：FR-30、RD-04、MNT-01。
 */
import type { ReactNode } from "react";

export type IconName =
  | "status"
  | "health"
  | "search"
  | "recall"
  | "proposals"
  | "compile"
  | "refresh"
  | "back"
  | "general"
  | "experience"
  | "project"
  | "custom"
  | "kb"
  | "settings"
  | "feedback"
  | "github"
  | "external"
  | "plus"
  | "trash";

const PATHS: Record<IconName, ReactNode> = {
  status: (
    <>
      <path d="M4 14h3l2.5-7 5 12 2.5-7H20" />
    </>
  ),
  health: (
    <>
      <path d="M12 3 5 6v5.2c0 4.2 2.8 7.9 7 9.8 4.2-1.9 7-5.6 7-9.8V6z" />
      <path d="m9 12 2.1 2.1L15.2 10" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </>
  ),
  recall: (
    <>
      <path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5" />
      <path d="M4 4v4.5h4.5" />
      <path d="M12 8v4.5l3 1.8" />
    </>
  ),
  proposals: (
    <>
      <path d="M5 5.5h14v13H5z" />
      <path d="M8.5 9h7M8.5 12.5h7M8.5 16h4" />
    </>
  ),
  compile: (
    <>
      <path d="M6 4.5h9l3 3v12H6z" />
      <path d="M15 4.5v3h3M9 11h6M9 14.5h6M9 18h3" />
    </>
  ),
  refresh: (
    <>
      <path d="M19.5 12a7.5 7.5 0 0 1-12.8 5.3L4.5 15" />
      <path d="M4.5 19v-4h4" />
      <path d="M4.5 12a7.5 7.5 0 0 1 12.8-5.3L19.5 9" />
      <path d="M19.5 5v4h-4" />
    </>
  ),
  back: (
    <>
      <path d="M19 12H5" />
      <path d="m11 6-6 6 6 6" />
    </>
  ),
  general: (
    <>
      <path d="M5 5.5A2.5 2.5 0 0 1 7.5 3H19v15H7.5A2.5 2.5 0 0 0 5 20.5z" />
      <path d="M5 20.5A2.5 2.5 0 0 1 7.5 18H19v3H7.5" />
      <path d="M9 7.5h6M9 11h4" />
    </>
  ),
  experience: (
    <>
      <path d="M9.5 18h5M10.5 21h3" />
      <path d="M12 3a6 6 0 0 0-3.4 10.9c.6.4 1 1.1 1 1.9v.2h4.8v-.2c0-.8.4-1.5 1-1.9A6 6 0 0 0 12 3z" />
    </>
  ),
  project: (
    <>
      <path d="M4 7.5h6l2 2h8v9.5H4z" />
      <path d="M4 7.5V5.5h6l2 2" />
    </>
  ),
  custom: (
    <>
      <path d="M12 4v16M4 12h16" />
      <circle cx="12" cy="12" r="8.5" />
    </>
  ),
  kb: (
    <>
      <path d="M12 4 4.5 8v8L12 20l7.5-4V8z" />
      <path d="M4.5 8 12 12l7.5-4M12 12v8" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10M4 12h4M12 12h8" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
      <circle cx="10" cy="12" r="2" />
    </>
  ),
  feedback: (
    <>
      <path d="M5 5.5h14v10H9l-4 3z" />
      <path d="M8.5 9h7M8.5 12h4.5" />
    </>
  ),
  github: (
    <>
      <circle cx="6.5" cy="5.5" r="2" />
      <circle cx="6.5" cy="18.5" r="2" />
      <circle cx="17.5" cy="8" r="2" />
      <path d="M6.5 7.5v9" />
      <path d="M8.5 5.5h4a5 5 0 0 1 5 5v5.5" />
    </>
  ),
  external: (
    <>
      <path d="M14 5h5v5" />
      <path d="m19 5-8.5 8.5" />
      <path d="M18.5 13.5V19h-13V6h5.5" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14M5 12h14" />
    </>
  ),
  trash: (
    <>
      <path d="M5 7h14" />
      <path d="M9.5 7V4.5h5V7" />
      <path d="M7 7l.8 12h8.4L17 7" />
      <path d="M10 10.5v5M14 10.5v5" />
    </>
  ),
};

export function Icon(props: { name: IconName; className?: string | undefined; size?: number }) {
  const { name, className, size = 16 } = props;
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/**
 * 客户端稳定槽位组件：会话页签视图、左侧栏入口图标与全局面板主视图。
 * 边界：模块作用域的稳定函数组件；不接触 Cordis ctx；配置与回调只经 entry.inject 到达；
 *       侧栏图标只使用内联 SVG（宿主侧栏不在 [data-anic-wiki] 样式作用域内）。
 * 质量属性：FR-28、COMPAT-02、MNT-01、RD-04。
 */
import type { ReactElement } from "react";
import { Workbench } from "./workbench";
import type { ClientViewOptions } from "./options";

/** DSH 渲染器注入的 selector hook 形状：源快照经 selector 投影为组件 props。 */
export type ClientViewOptionsHook = <T>(selector: (snapshot: ClientViewOptions) => T) => T;

export interface AnicWikiSlotViewProps {
  useViewOptions?: ClientViewOptionsHook;
}

export interface AnicWikiMainPanelProps extends AnicWikiSlotViewProps {
  /** 由 layout 服务注入；缺失时不显示“返回会话”按钮。 */
  closePanel?: (() => void) | undefined;
}

export interface AnicWikiSidebarIconProps {
  size?: number;
  active?: boolean;
}

const EMPTY_VIEW_OPTIONS: ClientViewOptions = Object.freeze({});

function useFallbackViewOptions<T>(selector: (snapshot: ClientViewOptions) => T): T {
  return selector(EMPTY_VIEW_OPTIONS);
}

function selectAllViewOptions(snapshot: ClientViewOptions): ClientViewOptions {
  return snapshot;
}

/** 会话视图页签的稳定模块级组件（compat: 旧宿主未注入 hook 时回落到默认选项）。 */
export function AnicWikiSlotView({
  useViewOptions = useFallbackViewOptions,
}: AnicWikiSlotViewProps = {}): ReturnType<typeof Workbench> {
  const resolved = useViewOptions(selectAllViewOptions);
  return <Workbench {...resolved} surface="conversation" />;
}

export interface AnicWikiSettingsSectionProps extends AnicWikiSlotViewProps {
  /** 由 DSH settings.section owner 注入：关闭原生设置面板。 */
  close?: (() => void) | undefined;
}

/** 左侧栏全局面板的稳定模块级组件：复用工作台并适配主面板布局与返回动作。 */
export function AnicWikiMainPanel({
  useViewOptions = useFallbackViewOptions,
  closePanel,
}: AnicWikiMainPanelProps = {}): ReturnType<typeof Workbench> {
  const resolved = useViewOptions(selectAllViewOptions);
  return <Workbench {...resolved} surface="main" onBack={closePanel} />;
}

/** DSH 原生设置面板 / 插件页的 Anic Wiki 设置分区：直接打开工作台“设置”页。 */
export function AnicWikiSettingsSection({
  useViewOptions = useFallbackViewOptions,
  close,
}: AnicWikiSettingsSectionProps = {}): ReturnType<typeof Workbench> {
  const resolved = useViewOptions(selectAllViewOptions);
  return <Workbench {...resolved} surface="settings" initialTab="settings" onBack={close} />;
}

/** settings.section.icon 槽位组件：复用侧栏图标，接收 owner props {size, active}。 */
export function AnicWikiSettingsIcon({
  size = 18,
  active = false,
}: AnicWikiSidebarIconProps): ReactElement {
  return <AnicWikiSidebarIcon size={size} active={active} />;
}

/** 左侧栏与“更多”菜单共享的面板图标；仅装饰性 SVG，交互由宿主行按钮负责。 */
export function AnicWikiSidebarIcon({
  size = 18,
  active = false,
}: AnicWikiSidebarIconProps): ReactElement {
  const px = Number.isFinite(size) ? Math.max(12, Math.min(32, Math.floor(size))) : 18;
  return (
    <svg
      width={px}
      height={px}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 1.9 : 1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-anic-wiki-icon={active ? "active" : "idle"}
    >
      <path d="M4 5.5c2.7-.8 5.3-.6 8 .9 2.7-1.5 5.3-1.7 8-.9V19c-2.7-.8-5.3-.6-8 .9-2.7-1.5-5.3-1.7-8-.9V5.5Z" />
      <path d="M12 6.4V19.9" />
      <path d="M7 9.2c1.1-.1 2.1.1 3 .6M7 12.6c1.1-.1 2.1.1 3 .6M14 9.8c.9-.5 1.9-.7 3-.6M14 13.2c.9-.5 1.9-.7 3-.6" />
    </svg>
  );
}

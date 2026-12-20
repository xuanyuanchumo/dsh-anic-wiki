/**
 * 项目外部链接与仓库标识（L0 常量）：知识库页顶部卡片、设置页反馈入口共用唯一来源。
 * 边界：纯常量；不含版本号与构建信息；无 Node/DOM 依赖。
 * 质量属性：RD-04、MNT-01。
 */
export const PROJECT_NAME = "dsh-anic-wiki";
export const PROJECT_REPO_SLUG = "xuanyuanchumo/dsh-anic-wiki";

export const PROJECT_LINKS = Object.freeze({
  repository: `https://github.com/${PROJECT_REPO_SLUG}`,
  issues: `https://github.com/${PROJECT_REPO_SLUG}/issues`,
  releases: `https://github.com/${PROJECT_REPO_SLUG}/releases`,
  readme: `https://github.com/${PROJECT_REPO_SLUG}#readme`,
});

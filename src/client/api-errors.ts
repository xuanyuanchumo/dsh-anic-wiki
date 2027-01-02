/**
 * 客户端 HTTP 错误归一：把服务端稳定 error code 映射为用户可读的 {code,text,fix}（不含堆栈/路径/provider 细节）。
 * 边界：纯函数；不访问 DOM/网络；非 http(s) 链接不会被渲染。
 * 质量属性：SEC-06、RD-04、FR-28、FR-41。
 */
export class UiApiError extends Error {
  readonly code: string;
  readonly fix: string;
  constructor(code: string, text: string, fix: string) {
    super(text);
    this.name = "UiApiError";
    this.code = code;
    this.fix = fix;
  }
}

export function mapHttpError(status: number, serverError: unknown): UiApiError {
  const detail = typeof serverError === "string" ? serverError : "";
  if (status === 400) {
    if (detail === "unknown_kb")
      return new UiApiError("AW_UNKNOWN_KB", "未知的知识库", "从知识库列表中选择已注册的知识库");
    if (detail === "invalid_page_id")
      return new UiApiError("AW_BAD_REQUEST", "页面 ID 无效", "从页面清单重新选择页面");
    if (detail === "invalid_doc_id")
      return new UiApiError("AW_BAD_REQUEST", "文档 ID 无效", "从文档清单重新选择文档");
    if (detail === "invalid_source_type")
      return new UiApiError("AW_BAD_REQUEST", "来源类型无效", "从来源类型筛选项中重新选择");
    if (detail === "invalid_filter")
      return new UiApiError(
        "AW_BAD_REQUEST",
        "检索筛选条件无效",
        "检查语言/版本/环境（≤32 字符）、版本号（如 17 或 21.0）与时点格式（ISO 日期/时间）后重试",
      );
    if (detail === "kb_in_use")
      return new UiApiError(
        "AW_KB_IN_USE",
        "知识库仍被默认写入或召回范围引用",
        "同时调整默认写入与召回范围后再保存",
      );
    if (detail === "invalid_patch" || detail === "empty_patch")
      return new UiApiError(
        "AW_INVALID_PATCH",
        "配置内容未通过校验",
        "检查数值范围与知识库 ID 后重试",
      );
    if (detail === "settings_rejected")
      return new UiApiError(
        "AW_SETTINGS_REJECTED",
        "宿主拒绝了该配置修改",
        "刷新设置并检查字段取值范围",
      );
    if (detail === "invalid_proposal_id")
      return new UiApiError("AW_BAD_REQUEST", "提案 ID 无效", "从提案列表重新选择条目");
    if (detail === "proposal_corrupt")
      return new UiApiError(
        "AW_STORE_CORRUPT",
        "提案记录损坏，无法展示",
        "删除损坏提案文件或重新生成提案",
      );
    if (detail === "pack_disabled")
      return new UiApiError("AW_BAD_REQUEST", "知识包当前已停用", "先启用知识包再重新导入");
    if (detail === "invalid_pack_action" || detail === "invalid_body")
      return new UiApiError("AW_BAD_REQUEST", "请求参数未通过校验", "检查输入内容与字段长度后重试");
    if (detail === "invalid_maintenance_action")
      return new UiApiError(
        "AW_BAD_REQUEST",
        "维护操作参数无效",
        "从存储维护操作台选择重建、提交、同步或备份",
      );
    if (detail === "model_unknown")
      return new UiApiError(
        "AW_MODEL_UNKNOWN",
        "所选模型不在宿主当前目录中",
        "刷新模型目录后重新选择",
      );
    if (
      detail === "invalid_model" ||
      detail === "invalid_model_provider" ||
      detail === "invalid_model_id" ||
      detail === "invalid_reasoning_effort" ||
      detail === "invalid_model_mode"
    )
      return new UiApiError(
        "AW_BAD_REQUEST",
        "本项目模型参数无效",
        "从模型目录中选择可用模型与推理强度后重试",
      );
    return new UiApiError(
      "AW_BAD_REQUEST",
      `请求参数无效（${detail || "bad_request"}）`,
      "检查输入内容与范围后重试",
    );
  }
  if (status === 403) {
    if (detail === "forbidden_write")
      return new UiApiError(
        "AW_FORBIDDEN_WRITE",
        "写请求缺少同源校验头",
        "从宿主工作台页面发起设置操作",
      );
    if (detail === "settings_readonly")
      return new UiApiError(
        "AW_SETTINGS_READONLY",
        "当前宿主配置为只读",
        "通过宿主配置文件或插件设置修改",
      );
    return new UiApiError("AW_FORBIDDEN", "请求被跨站保护拒绝", "从宿主同源页面打开工作台");
  }
  if (status === 404) {
    if (detail === "page_not_found")
      return new UiApiError(
        "AW_NOT_FOUND",
        "页面不存在或不属于当前知识库",
        "刷新页面清单后重新选择",
      );
    if (detail === "proposal_not_found")
      return new UiApiError("AW_NOT_FOUND", "提案不存在或已过期清理", "刷新提案列表后重试");
    if (detail === "pack_not_found")
      return new UiApiError("AW_NOT_FOUND", "知识包不存在或已从配置移除", "刷新知识包列表后重试");
    if (detail === "document_not_found")
      return new UiApiError(
        "AW_NOT_FOUND",
        "文档不存在或不属于当前知识库",
        "刷新文档清单后重新选择",
      );
    return new UiApiError(
      "AW_NOT_FOUND",
      "接口不存在",
      "确认插件 Host 侧已启用 UI 路由（awiki_status.ui）",
    );
  }
  if (status === 405)
    return new UiApiError(
      "AW_BAD_REQUEST",
      "该接口不支持当前请求方法",
      "使用接口约定的读取或写入方法",
    );
  if (status === 409)
    return new UiApiError("AW_SETTINGS_CONFLICT", "配置已被其他窗口修改", "刷新设置后重新提交");
  if (status === 413)
    return new UiApiError(
      "AW_PAYLOAD_TOO_LARGE",
      "提交内容超过大小上限",
      "缩短说明或减少一次修改的字段",
    );
  if (status === 415)
    return new UiApiError(
      "AW_UNSUPPORTED_MEDIA_TYPE",
      "请求类型不受支持",
      "从工作台页面提交 JSON 请求",
    );
  if (status === 502)
    return new UiApiError(
      "AW_LLM_FAILED",
      "模型调用失败",
      "检查本项目模型（或宿主默认模型）与模型服务后重试",
    );
  if (status === 504)
    return new UiApiError("AW_LLM_TIMEOUT", "宿主模型响应超时", "缩短问题或稍后重试");
  if (status === 503) {
    if (detail === "llm_unavailable")
      return new UiApiError(
        "AW_LLM_UNAVAILABLE",
        "宿主模型服务不可用",
        "在 Anic Wiki 设置中选择本项目模型（或确认宿主默认模型可用）后重试",
      );
    if (detail === "settings_unavailable")
      return new UiApiError(
        "AW_STORE_UNAVAILABLE",
        "宿主设置服务暂不可用",
        "确认 DSH 设置服务已加载后重试",
      );
    if (detail === "health_unavailable")
      return new UiApiError(
        "AW_STORE_UNAVAILABLE",
        "健康巡检服务暂不可用",
        "确认 Host 已加载知识库巡检服务后重试",
      );
    if (detail === "model_switch_unavailable" || detail === "model_unavailable")
      return new UiApiError(
        "AW_STORE_UNAVAILABLE",
        "本项目模型配置暂不可用",
        "确认 DSH 模型目录与 Anic Wiki 插件配置命名空间可写",
      );
    if (detail === "packs_unavailable")
      return new UiApiError(
        "AW_STORE_UNAVAILABLE",
        "知识包管理服务暂不可用",
        "确认 Host 已加载存储与知识包服务后重试",
      );
    if (detail === "maintenance_unavailable")
      return new UiApiError(
        "AW_STORE_UNAVAILABLE",
        "存储维护服务暂不可用",
        "确认 Host 已加载存储运行期服务后重试",
      );
    if (detail === "compile_unavailable" || detail === "ops_unavailable")
      return new UiApiError(
        "AW_STORE_UNAVAILABLE",
        "编译/运维服务暂不可用",
        "确认 Host 已加载编译引擎与知识库服务后重试",
      );
    return new UiApiError(
      "AW_STORE_UNAVAILABLE",
      "知识库服务暂时不可用",
      "查看 awiki_status 的 degraded 与宿主日志",
    );
  }
  return new UiApiError("AW_INTERNAL", `请求失败（HTTP ${status}）`, "查看宿主日志或重试");
}

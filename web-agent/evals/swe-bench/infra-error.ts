/**
 * SWE-bench 在线评测的基础设施/上游传输层错误判定。
 *
 * 口径纪律（Wave 6.7）：
 * 本判定**只识别连接层/网关鉴权与配额/传输断连**信号（如 undici `fetch failed`、ECONNRESET、UND_ERR_* 等），
 * 绝不把模型逻辑失败、断言失败、普通工具超时或空补丁收工归为 infra_blocked。
 * 修改本正则属于统计口径调整，报告与日志必须同时披露「修正前口径」与「修正后口径」，不得用口径修正冒充能力提升。
 */
const SWE_INFRA_ERROR_PATTERN =
  /401|403|429|authentication_error|invalid_grant|LLM 请求失败|ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|UND_ERR_(SOCKET|HEADERS_TIMEOUT|CONNECT_TIMEOUT|BODY_TIMEOUT)|socket hang up|other side closed/i;

export function isSweInfraError(message: string): boolean {
  return SWE_INFRA_ERROR_PATTERN.test(message);
}

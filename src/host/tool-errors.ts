/** 构造带错误码的工具错误；宿主会把 message 展示给模型，code 留给诊断。 */
export function fail(message: string, code = 'SESSION_TOOL_ERROR'): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

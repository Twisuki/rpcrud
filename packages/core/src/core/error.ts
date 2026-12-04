/** 错误码 */
export const ErrorCode = {
  parseError: "PARSE_ERROR",
  invalidInput: "UNPROCESSABLE_CONTENT",
  invalidOutput: "INVALID_OUTPUT",
  invalidEndpoint: "INVALID_ENDPOINT",
  invalidAction: "INVALID_ACTION",
  invalidName: "INVALID_NAME",
  duplicateName: "DUPLICATE_NAME",
  notFound: "NOT_FOUND",
  protectedField: "PROTECTED_FIELD",
  conflict: "CONFLICT",
  unknownAction: "UNKNOWN_ACTION",
  noDatabase: "NO_DATABASE",
  noTransport: "NO_TRANSPORT",
  internal: "INTERNAL_SERVER_ERROR",
} as const

/** 错误码字面量 */
export type ErrorCodeName = (typeof ErrorCode)[keyof typeof ErrorCode]

/** 端点错误: 携带协议码与状态码 */
export class EndpointError extends Error {
  constructor(
    message: string,
    /** 协议码 */
    readonly code: string,
    /** 状态码 */
    readonly status: number,
    /** 校验细节 */
    readonly issues?: unknown[],
  ) {
    super(message)
    this.name = "EndpointError"
  }
}

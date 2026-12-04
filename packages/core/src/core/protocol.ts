import { EndpointError, ErrorCode } from "@/core/error"

/** JSON-RPC 2.0 数字码 */
export const RpcCode = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  internalError: -32603,
} as const

/** 成功信封 */
export interface SuccessEnvelope {
  result: { data: unknown }
}

/** 错误信封 */
export interface ErrorEnvelope {
  error: {
    message: string
    code: number
    data: {
      code: string
      httpStatus: number
      path?: string
      issues?: unknown[]
    }
  }
}

/** 协议信封 */
export type Envelope = SuccessEnvelope | ErrorEnvelope

/** 状态码到数字码 */
export function numericCode(status: number): number {
  if (status === 404)
    return RpcCode.methodNotFound
  if (status >= 500)
    return RpcCode.internalError
  return RpcCode.invalidRequest
}

/** 异常到状态码, 未知异常一律 500 */
export function statusOf(error: unknown): number {
  return error instanceof EndpointError
    ? error.status
    : 500
}

/** 成功信封 */
export function success(data: unknown): SuccessEnvelope {
  return {
    result: { data },
  }
}

/** 错误信封, 未知异常不泄露细节 */
export function failure(error: unknown, path?: string): ErrorEnvelope {
  if (error instanceof EndpointError) {
    return {
      error: {
        message: error.message,
        code: numericCode(error.status),
        data: {
          code: error.code,
          httpStatus: error.status,
          path,
          issues: error.issues,
        },
      },
    }
  }
  return {
    error: {
      message: "internal server error",
      code: RpcCode.internalError,
      data: { code: ErrorCode.internal, httpStatus: 500, path },
    },
  }
}

/** 解析失败信封 */
export function parseFailure(path?: string): ErrorEnvelope {
  return {
    error: {
      message: "malformed request body",
      code: RpcCode.parseError,
      data: { code: ErrorCode.parseError, httpStatus: 400, path },
    },
  }
}

/** 由信封还原结果或抛出 EndpointError */
export function unwrap(body: unknown): unknown {
  const envelope = body as Envelope
  if ("error" in envelope) {
    const { message, data } = envelope.error
    throw new EndpointError(message, data.code, data.httpStatus, data.issues)
  }
  return envelope.result.data
}

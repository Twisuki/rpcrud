/** 示例日志: 只用到 info */
export const log = {
  info: (...args: unknown[]): void => {
    // eslint-disable-next-line no-console
    console.log(...args)
  },
}

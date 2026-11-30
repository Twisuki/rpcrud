import { fileURLToPath } from "node:url"
import { defineConfig } from "tsdown"
import config from "../../tsdown.base.ts"

export default defineConfig({
  ...config,
  alias: {
    "@": fileURLToPath(new URL("src", import.meta.url)),
  },
  tsconfig: "tsconfig.build.json",
  entry: {
    index: "src/index.ts",
  },
})

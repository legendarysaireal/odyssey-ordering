import { defineConfig } from "orval";

export default defineConfig({
  odyssey: {
    input: "../../contracts/openapi.json",
    output: {
      target: "src/api/generated/client.ts",
      client: "fetch",
      clean: true,
      headers: true,
      override: {
        fetch: { includeHttpResponseReturnType: false },
        mutator: { path: "src/api/http.ts", name: "request" },
      },
    },
  },
});

import { writeFileSync } from "node:fs";
import { createApp, openApiInfo } from "../src/http/app.ts";

const app = createApp(() => {
  throw new Error("no requests are served while exporting the contract");
});
const document = app.getOpenAPI31Document(openApiInfo);
writeFileSync(new URL("../../../contracts/openapi.json", import.meta.url), `${JSON.stringify(document, null, 2)}\n`);
console.log("Wrote contracts/openapi.json");

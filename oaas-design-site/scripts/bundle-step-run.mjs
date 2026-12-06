// Copies content/step-run.md into a module the server bundle can import.
import { readFileSync, writeFileSync } from "node:fs";

const source = new URL("../content/step-run.md", import.meta.url);
const target = new URL("../content/step-run.bundled.js", import.meta.url);
const markdown = readFileSync(source, "utf8");
const module = `// Generated from content/step-run.md by scripts/bundle-step-run.mjs.\nexport const STEP_RUN_MARKDOWN = ${JSON.stringify(markdown)};\n`;
writeFileSync(target, module);

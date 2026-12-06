// Copies content/journey.md into a module the server bundle can import.
import { readFileSync, writeFileSync } from "node:fs";

const source = new URL("../content/journey.md", import.meta.url);
const target = new URL("../content/journey.bundled.js", import.meta.url);
const markdown = readFileSync(source, "utf8");
const module = `// Generated from content/journey.md by scripts/bundle-journey.mjs.\nexport const JOURNEY_MARKDOWN = ${JSON.stringify(markdown)};\n`;
writeFileSync(target, module);

// Runs the real classifier over sample messages, to calibrate purposes and minConfidence before
// turning moderation on. Uses CLASSIFIER_* from .env and costs one API call per sample.
//
//   bun run classifier:try [file]     (default: test/fixtures/moderation/samples.json)
//
// File format: { purpose, context: [{author, content}], samples: [{expected: "on"|"off", author, content}] }

import { loadEnv, moderationEnabled } from "../src/env.ts";
import { createOpenAIClassifier, describe, type ChatLine } from "../src/moderation/classifier.ts";
import { formatConfidence } from "../src/moderation/service.ts";

interface Sample extends ChatLine {
  expected?: "on" | "off";
}

const file = process.argv[2] ?? "test/fixtures/moderation/samples.json";
const { purpose, context, samples } = (await Bun.file(file).json()) as { purpose: string; context: ChatLine[]; samples: Sample[] };

const env = loadEnv({ DISCORD_TOKEN: "-", DISCORD_CLIENT_ID: "000000000000000000", DISCORD_CLIENT_SECRET: "-", PUBLIC_BASE_URL: "http://x", GITHUB_WEBHOOK_SECRET: "-", ...process.env });
if (!moderationEnabled(env)) {
  console.error("Define CLASSIFIER_BASE_URL, CLASSIFIER_API_KEY e CLASSIFIER_MODEL no .env.");
  process.exit(1);
}
const classifier = createOpenAIClassifier({ baseURL: env.classifierBaseUrl!, apiKey: env.classifierApiKey!, models: env.classifierModels });

console.log(`Modelos: ${env.classifierModels.join(", ")}\nFinalidade: ${purpose}\n`);
let right = 0;
let wrong = 0;
for (const sample of samples) {
  const started = performance.now();
  try {
    const r = await classifier.classify({ purpose, context, message: sample });
    const ms = Math.round(performance.now() - started);
    const verdict = r.offTopic ? "FORA" : "no tema";
    const check = sample.expected === undefined ? "" : (sample.expected === "off") === r.offTopic ? "✓" : "✗";
    if (check === "✓") right++;
    if (check === "✗") wrong++;
    console.log(`${check} ${verdict.padEnd(7)} ${formatConfidence(r.confidence)}  ${r.category.padEnd(18)} ${ms} ms\n    «${sample.content}»\n    ${r.reason}\n`);
  } catch (error) {
    wrong++;
    console.log(`! ERRO (falha aberta: no tema)  ${describe(error)}\n    «${sample.content}»\n`);
  }
}
console.log(`${right} certos, ${wrong} errados ou com erro, de ${samples.length}.`);

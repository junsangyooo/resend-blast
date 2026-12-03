#!/usr/bin/env node
// scripts/ai-smoke.mjs — one real AI Studio call from the command line (server-side check).
//
//   npm run ai:smoke                 # model from src/brand.config.ts (ai.model)
//   npm run ai:smoke -- claude-...   # or an explicit model id
//
// Uses the same credential order as the app (src/lib/ai/auth.ts):
//   1. key registered in Settings → AI (data/ai-settings.json)
//   2. ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN (.env.local or the shell)
//   3. the server's Claude CLI login (~/.claude)
// The in-app equivalent is Settings → AI → "연결 확인". This makes one tiny paid call.
import { query } from "@anthropic-ai/claude-agent-sdk";
import fs from "fs";
import os from "os";
import path from "path";

const root = process.cwd();

function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

function modelFromBrand() {
  const file = path.join(root, "src", "brand.config.ts");
  if (!fs.existsSync(file)) return null;
  const m = fs.readFileSync(file, "utf8").match(/\bai\s*:\s*\{[^}]*?\bmodel\s*:\s*["']([^"']+)["']/s);
  return m ? m[1] : null;
}

const fileEnv = readEnvFile(path.join(root, ".env.local"));
const env = { ...fileEnv, ...process.env };

let source;
let stored = {};
try {
  stored = JSON.parse(fs.readFileSync(path.join(root, "data", "ai-settings.json"), "utf8"));
} catch {
  /* no registered key */
}
if (stored.apiKey) {
  const oauth = /^sk-ant-oat/.test(stored.apiKey.trim());
  env.ANTHROPIC_API_KEY = oauth ? undefined : stored.apiKey;
  env.CLAUDE_CODE_OAUTH_TOKEN = oauth ? stored.apiKey : undefined;
  source = `Settings → AI key (…${stored.apiKey.slice(-4)})`;
} else if (env.ANTHROPIC_API_KEY?.trim() || env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) {
  source = env.CLAUDE_CODE_OAUTH_TOKEN?.trim() ? "CLAUDE_CODE_OAUTH_TOKEN (env)" : "ANTHROPIC_API_KEY (env)";
} else {
  env.ANTHROPIC_API_KEY = undefined;
  env.CLAUDE_CODE_OAUTH_TOKEN = undefined;
  source = "server Claude CLI login (~/.claude)";
}

const model = process.argv[2] || modelFromBrand() || "claude-haiku-4-5";
console.log("auth via:", source);
console.log("model:   ", model);

let text = "";
let errCode;
const started = Date.now();
for await (const m of query({
  prompt: "Reply with exactly: pong",
  options: {
    model,
    systemPrompt: "You reply with exactly one word.",
    disallowedTools: ["*"],
    maxTurns: 1,
    cwd: os.tmpdir(),
    settingSources: [],
    env,
  },
})) {
  if (m.type === "assistant" && m.error) errCode = m.error;
  if (m.type === "result") {
    if (m.subtype !== "success" || m.is_error || errCode) {
      console.error("FAIL:", errCode ?? m.subtype, m.subtype === "success" ? m.result : "");
      process.exit(1);
    }
    text = m.result;
  }
}
console.log("reply:   ", text.trim(), `(${Date.now() - started} ms)`);
if (!text.toLowerCase().includes("pong")) {
  console.log("SMOKE WARN: unexpected reply");
  process.exit(2);
}
console.log("SMOKE OK");

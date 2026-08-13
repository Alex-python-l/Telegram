import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function readEnv(path, optional = false) {
  try {
    const result = {};
    for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = rawLine.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!match) continue;
      let value = match[2].trim();
      if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'")))
      ) {
        value = value.slice(1, -1);
      }
      result[match[1]] = value;
    }
    return result;
  } catch (error) {
    if (optional && error?.code === "ENOENT") return {};
    throw error;
  }
}

const project = readEnv(resolve(".env"));
const deepSeekSecrets = readEnv(
  project.DEEPSEEK_ENV_PATH || "C:\\Users\\L\\Desktop\\Confidential.env",
  true,
);

const requests = [
  {
    name: "OpenAI",
    url: "https://api.openai.com/v1/models",
    key: project.OPENAI_API_KEY || project.KuLa_OpenAI_key,
    headers(key) {
      return { Authorization: `Bearer ${key}` };
    },
    filter: (id) => id.startsWith("gpt-"),
  },
  {
    name: "Claude",
    url: "https://api.anthropic.com/v1/models?limit=100",
    key: project.ANTHROPIC_API_KEY || project.KuLa_Claude_key,
    headers(key) {
      return { "x-api-key": key, "anthropic-version": "2023-06-01" };
    },
    filter: (id) => id.startsWith("claude-"),
  },
  {
    name: "DeepSeek",
    url: "https://api.deepseek.com/models",
    key:
      project.DEEPSEEK_API_KEY ||
      project.DeepSeek_API_KEY ||
      deepSeekSecrets.DEEPSEEK_API_KEY ||
      deepSeekSecrets.DeepSeek_API_KEY,
    headers(key) {
      return { Authorization: `Bearer ${key}` };
    },
    filter: (id) => id.startsWith("deepseek"),
  },
];

await Promise.all(
  requests.map(async (request) => {
    if (!request.key) {
      console.log(`${request.name}: key missing`);
      return;
    }
    try {
      const response = await fetch(request.url, {
        headers: request.headers(request.key),
        signal: AbortSignal.timeout(30_000),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        console.log(`${request.name}: HTTP ${response.status} ${data?.error?.type || "error"}`);
        return;
      }
      const ids = (data?.data || [])
        .map((model) => model?.id)
        .filter((id) => typeof id === "string" && request.filter(id))
        .sort();
      console.log(`${request.name}: ${ids.length} model(s)`);
      console.log(ids.join("\n"));
    } catch (error) {
      console.log(`${request.name}: network error (${error?.message || "unknown"})`);
    }
  }),
);

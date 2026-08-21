import { resolve } from "node:path";
import { createPlatformServer } from "../server.mjs";
import { loadConfig } from "../src/config.mjs";

const port = Number.parseInt(process.env.PREVIEW_PORT || "4199", 10);
const config = loadConfig({
  projectEnvPath: resolve("test", "missing-preview.env"),
  deepSeekEnvPath: resolve("test", "missing-preview-secrets.env"),
  telegramToken: "123456:preview_only_token",
  ownerTelegramId: "42",
  dataPath: resolve("data", "preview-store.json"),
  databaseUrl: "",
  host: "127.0.0.1",
  port,
  publicBaseUrl: `http://127.0.0.1:${port}`,
  mockProviders: true,
});

for (const provider of Object.values(config.providers)) provider.apiKey = "";

const app = await createPlatformServer({ config, ofoxClient: null });
await app.start({ startBot: false });
console.log(`[preview] Mini App ready at http://127.0.0.1:${port}`);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await app.stop();
    process.exit(0);
  });
}

import { createHmac, timingSafeEqual } from "node:crypto";

function hmac(key, value) {
  return createHmac("sha256", key).update(value).digest();
}

export function verifyTelegramInitData(
  initData,
  botToken,
  { maxAgeSeconds = 86_400, nowSeconds = Math.floor(Date.now() / 1000) } = {},
) {
  if (!initData || !botToken) throw new Error("Telegram authentication data is missing");
  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash") || "";
  params.delete("hash");
  if (!/^[a-f0-9]{64}$/i.test(receivedHash)) throw new Error("Invalid Telegram signature format");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secretKey = hmac("WebAppData", botToken);
  const expected = createHmac("sha256", secretKey).update(dataCheckString).digest();
  const received = Buffer.from(receivedHash, "hex");
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    throw new Error("Invalid Telegram authentication signature");
  }

  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || authDate <= 0) throw new Error("Invalid Telegram authentication timestamp");
  if (maxAgeSeconds > 0 && Math.abs(nowSeconds - authDate) > maxAgeSeconds) {
    throw new Error("Telegram authentication has expired. Please reopen the Mini App");
  }

  let user;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    throw new Error("Invalid Telegram user data");
  }
  if (!user?.id) throw new Error("Telegram user data is missing an ID");
  return { user, authDate, queryId: params.get("query_id") || "" };
}

export function signTelegramInitData(user, botToken, authDate = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: "TEST_QUERY_ID",
    user: JSON.stringify(user),
  });
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secretKey = hmac("WebAppData", botToken);
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  params.set("hash", hash);
  return params.toString();
}

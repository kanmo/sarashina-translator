const endpoint = "https://api.sarashina.ai/v1/translate";
const requestCharLimit = 1000;
const timeoutMs = 25000;
const requestsPerMinute = 30;
const windowSeconds = 60;
// Recheck storage before Chrome's worker idle timeout during long waits.
const quotaCheckMs = 20000;
const rateLimitStatus = 429;
const msPerSecond = 1000;
let requestQueue = Promise.resolve();

export class RateLimitError extends Error {
  constructor(readonly retryAt: number) {
    super("Sarashina API エラー (HTTP " + rateLimitStatus + ")");
  }
}

function* chunks(text: string) {
  const buffer: string[] = [];
  let boundary = 0;

  // Prefer a word boundary when a sentence exceeds the request budget.
  for (const point of text) {
    if (buffer.length === requestCharLimit) {
      yield buffer.splice(0, boundary || requestCharLimit).join("");
      boundary = 0;
    }

    buffer.push(point);
    if (/\s/.test(point)) {
      boundary = buffer.length;
    }
  }

  if (buffer.length) {
    yield buffer.join("");
  }
}

// All tabs and chunks share the worker queue. A failed request releases its turn.
function request(text: string, key: string) {
  const result = requestQueue.then(() => send(text, key));
  requestQueue = result.then(() => {}, () => {});
  return result;
}

async function reserveRequest() {
  const windowMs = windowSeconds * msPerSecond;
  // The server window boundary is unknown. Count the preceding minute across tabs.
  while (true) {
    const { requestStarts = [], retryAt = 0 } = await chrome.storage.session.get(["requestStarts", "retryAt"]);
    const now = Date.now();
    if (now < retryAt) {
      throw new RateLimitError(retryAt);
    }

    const recent = requestStarts.filter(start => start > now - windowMs);
    if (recent.length < requestsPerMinute) {
      await chrome.storage.session.set({ requestStarts: [...recent, now] });
      return;
    }

    const waitMs = Math.min(recent[0] + windowMs - now, quotaCheckMs);
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }
}

async function send(text: string, key: string) {
  await reserveRequest();
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      "sarashina-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({ text, source_lang: "en", target_lang: "ja" }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (response.status === rateLimitStatus) {
    const header = response.headers.get("Retry-After");
    const seconds = header && /^\d+$/.test(header) ? Number(header) : windowSeconds;
    const retryAt = Date.now() + seconds * msPerSecond;
    await chrome.storage.session.set({ retryAt, requestStarts: [] });
    throw new RateLimitError(retryAt);
  }

  if (!response.ok) {
    throw new Error("Sarashina API エラー (HTTP " + response.status + ")");
  }

  const { translated_text: result }: { translated_text?: unknown } = await response.json();
  if (typeof result !== "string" || !result.trim()) {
    throw new Error("訳文を取得できませんでした");
  }
  return result.trim();
}

export async function translate(text: string, key: string) {
  const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
  const results = [];
  let batch = "";
  let size = 0;

  // Group whole sentences within the request budget in Unicode code points.
  for (const { segment } of sentences.segment(text)) {
    for (const part of chunks(segment)) {
      const length = Array.from(part).length;
      if (size + length > requestCharLimit) {
        if (batch.trim()) {
          results.push(await request(batch, key));
        }
        batch = "";
        size = 0;
      }

      batch += part;
      size += length;
    }
  }

  if (batch.trim()) {
    results.push(await request(batch, key));
  }
  return results.join("");
}

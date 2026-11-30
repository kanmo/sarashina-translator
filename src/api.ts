const endpoint = "https://api.sarashina.ai/v1/translate";
const requestCharLimit = 2000;
const timeoutMs = 25000;
const requestsPerMinute = 30;
const windowSeconds = 60;
// Recheck storage before Chrome's worker idle timeout during long waits.
const quotaCheckMs = 20000;
const rateLimitStatus = 429;
const msPerSecond = 1000;
const maxConcurrent = 4;
type Job = {
  run(): Promise<void>;
  reject(error: unknown): void;
};
const waiting: Job[] = [];
let active = 0;
let pumping = false;
let wake: ReturnType<typeof setTimeout> | undefined;
let cooldown = 0;
let quotaUntil = 0;
let persistCooldown = Promise.resolve();

export function requestStats(): RequestStats {
  return { active, queued: waiting.length, quotaUntil };
}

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

function request(text: string, key: string, source: SourceLanguage) {
  return new Promise<string>((resolve, reject) => {
    waiting.push({ reject, async run() { resolve(await send(text, key, source)); } });
    void pump();
  });
}

// Only admission touches the rolling counter. HTTP responses complete independently.
async function pump() {
  if (pumping) {
    return;
  }
  pumping = true;
  clearTimeout(wake);
  quotaUntil = 0;
  try {
    while (waiting.length && active < maxConcurrent) {
      const { requestStarts = [], retryAt = 0 } = await chrome.storage.session.get(["requestStarts", "retryAt"]);
      const now = Date.now();
      const resumeAt = Math.max(retryAt, cooldown);
      if (now < resumeAt) {
        throw new RateLimitError(resumeAt);
      }

      const minute = windowSeconds * msPerSecond;
      const recent = requestStarts.filter(start => start > now - minute);
      if (recent.length >= requestsPerMinute) {
        const availableAt = recent[recent.length - requestsPerMinute] + minute;
        quotaUntil = availableAt;
        wake = setTimeout(() => void pump(), Math.min(availableAt - now, quotaCheckMs));
        break;
      }

      await chrome.storage.session.set({ requestStarts: [...recent, now] });
      if (Date.now() < cooldown) {
        throw new RateLimitError(cooldown);
      }
      const job = waiting.shift()!;
      active++;
      void job.run().catch(job.reject).finally(() => {
        active--;
        void pump();
      });
    }
  } catch (error) {
    for (const job of waiting.splice(0)) {
      job.reject(error);
    }
  } finally {
    pumping = false;
  }
}

async function send(text: string, key: string, source: SourceLanguage) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      "sarashina-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({ text, source_lang: source, target_lang: source === "en" ? "ja" : "en" }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (response.status === rateLimitStatus) {
    const header = response.headers.get("Retry-After");
    const seconds = header && /^\d+$/.test(header) ? Number(header) : windowSeconds;
    const retryAt = Date.now() + seconds * msPerSecond;
    cooldown = Math.max(cooldown, retryAt);
    persistCooldown = persistCooldown.catch(() => {}).then(() => chrome.storage.session.set({ retryAt: cooldown }));
    await persistCooldown;
    throw new RateLimitError(cooldown);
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

export async function translate(text: string, key: string, source: SourceLanguage = "en") {
  const sentences = new Intl.Segmenter(source, { granularity: "sentence" });
  const results: string[] = [];
  const group: Promise<string>[] = [];
  let batch = "";
  let size = 0;

  // Group whole sentences within the request budget in Unicode code points.
  for (const { segment } of sentences.segment(text)) {
    for (const part of chunks(segment)) {
      const length = Array.from(part).length;
      if (size + length > requestCharLimit) {
        if (batch.trim()) {
          group.push(request(batch, key, source));
        }
        if (group.length === maxConcurrent) {
          results.push(...await Promise.all(group.splice(0)));
        }
        batch = "";
        size = 0;
      }

      batch += part;
      size += length;
    }
  }

  if (batch.trim()) {
    group.push(request(batch, key, source));
  }
  results.push(...await Promise.all(group));
  return results.join("");
}

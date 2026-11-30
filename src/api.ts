const endpoint = "https://api.sarashina.ai/v1/translate";
const requestCharLimit = 1000;
const timeoutMs = 25000;
const requestsPerMinute = 30;
const windowSeconds = 60;
// Recheck storage before Chrome's worker idle timeout during long waits.
const quotaCheckMs = 20000;
const rateLimitStatus = 429;
const msPerSecond = 1000;
const maxConcurrent = 4;
const visibleReserve = 2;
type Job = {
  completedChunks: number;
  priority: TranslationPriority;
  run(): Promise<void>;
  reject(error: unknown): void;
};
const waiting: Job[] = [];
let active = 0;
let prefetchActive = false;
let pumping = false;
let wake: ReturnType<typeof setTimeout> | undefined;
let cooldown = 0;
let quotaUntil = 0;
let persistCooldown = Promise.resolve();

export function requestStats(): RequestStats {
  return { active, queued: waiting.length, quotaUntil };
}

export class PrefetchDelay extends Error {
  constructor(readonly prefetchAfter: number) { super("Prefetch deferred"); }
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

function request(text: string, key: string, source: SourceLanguage, priority: TranslationPriority, completedChunks: number) {
  return new Promise<string>((resolve, reject) => {
    waiting.push({ completedChunks, priority, reject, async run() { resolve(await send(text, key, source)); } });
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

      const visible = waiting.findIndex(job => job.priority === "visible");
      if (visible < 0 && prefetchActive) {
        break;
      }
      const minute = windowSeconds * msPerSecond;
      const recent = requestStarts.filter(start => start > now - minute);
      const limit = visible < 0 ? requestsPerMinute - visibleReserve : requestsPerMinute;
      if (recent.length >= limit) {
        const availableAt = recent[recent.length - limit] + minute;
        // Release unstarted text so scrolling can claim it with visible quota.
        if (visible < 0 && waiting[0].completedChunks === 0) {
          waiting.shift()!.reject(new PrefetchDelay(availableAt));
          continue;
        }
        quotaUntil = availableAt;
        wake = setTimeout(() => void pump(), Math.min(availableAt - now, quotaCheckMs));
        break;
      }

      await chrome.storage.session.set({ requestStarts: [...recent, now] });
      if (Date.now() < cooldown) {
        throw new RateLimitError(cooldown);
      }
      const [job] = waiting.splice(Math.max(0, visible), 1);
      active++;
      if (job.priority === "prefetch") {
        prefetchActive = true;
      }
      void job.run().catch(job.reject).finally(() => {
        active--;
        if (job.priority === "prefetch") {
          prefetchActive = false;
        }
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

export async function translate(text: string, key: string, source: SourceLanguage = "en", priority: TranslationPriority = "visible") {
  const sentences = new Intl.Segmenter(source, { granularity: "sentence" });
  const results = [];
  let batch = "";
  let size = 0;

  // Group whole sentences within the request budget in Unicode code points.
  for (const { segment } of sentences.segment(text)) {
    for (const part of chunks(segment)) {
      const length = Array.from(part).length;
      if (size + length > requestCharLimit) {
        if (batch.trim()) {
          results.push(await request(batch, key, source, priority, results.length));
        }
        batch = "";
        size = 0;
      }

      batch += part;
      size += length;
    }
  }

  if (batch.trim()) {
    results.push(await request(batch, key, source, priority, results.length));
  }
  return results.join("");
}

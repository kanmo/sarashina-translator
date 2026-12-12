// Only the Chrome APIs used by this extension.
type SourceLanguage = "en" | "ja";

type RequestStats = { active: number; queued: number; quotaUntil: number };

type PageRequest =
  | { type: "requestStats" }
  | { type: "status"; badge: string; title: string }
  | { type: "translate"; text: string; source: SourceLanguage };

type TranslationReply =
  | { text: string; error?: never }
  | { error: string; retryAt?: number; text?: never };

interface Window {
  __sarashinaStart?: (source: SourceLanguage) => void;
  __sarashinaPageTranslation?: { source: SourceLanguage; retry(): void; restore(): void };
}

declare namespace chrome {
  interface Tab {
    id?: number;
  }

  namespace storage.local {
    function setAccessLevel(options: { accessLevel: "TRUSTED_CONTEXTS" }): Promise<void>;
    type Keys = { apiKey?: string; rememberedKey?: string };
    function get(key: keyof Keys): Promise<Keys>;
    function set(values: Keys): Promise<void>;
    function remove(key: keyof Keys): Promise<void>;
  }

  namespace storage.session {
    function get(key: "apiKey"): Promise<{ apiKey?: string }>;
    function set(values: { apiKey: string }): Promise<void>;
    function remove(key: "apiKey"): Promise<void>;
    type RequestTiming = { requestStarts?: number[]; retryAt?: number };
    function get(keys: (keyof RequestTiming)[]): Promise<RequestTiming>;
    function set(values: RequestTiming): Promise<void>;
  }

  namespace action {
    function setIcon(options: { tabId: number; path: string | Record<number, string> }): Promise<void>;
    function setBadgeText(options: { tabId: number; text: string }): Promise<void>;
    function setTitle(options: { tabId: number; title: string }): Promise<void>;

    namespace onClicked {
      function addListener(listener: (tab: Tab) => void): void;
    }
  }

  namespace tabs {
    function query(options: { active: true; currentWindow: true }): Promise<Tab[]>;
  }

  namespace scripting {
    function executeScript<T extends unknown[], R>(options: {
      target: { tabId: number }; func: (...args: T) => R; args?: T
    }): Promise<{ result: R }[]>;
    function executeScript(options: { target: { tabId: number }; files: string[] }): Promise<unknown>;
  }

  namespace permissions {
    function request(permissions: { origins: string[] }): Promise<boolean>;
  }

  namespace runtime {
    namespace onInstalled {
      function addListener(listener: () => void): void;
    }
    const id: string | undefined;
    function openOptionsPage(): Promise<void>;
    function sendMessage(message: Extract<PageRequest, { type: "requestStats" }>): Promise<RequestStats>;
    function sendMessage(message: Extract<PageRequest, { type: "status" }>): Promise<unknown>;
    function sendMessage(message: Extract<PageRequest, { type: "translate" }>): Promise<TranslationReply>;

    namespace onMessage {
      function addListener(listener: (
        message: PageRequest,
        sender: { tab?: Tab; frameId?: number },
        reply: (response?: TranslationReply | RequestStats) => void
      ) => true | void): void;
    }
  }
}

// Only the Chrome APIs used by this extension.
type PageRequest =
  | { type: "status"; badge: string; title: string }
  | { type: "translate"; text: string };

type TranslationReply =
  | { text: string; error?: never }
  | { error: string; retryAt?: number; text?: never };

interface Window {
  __sarashinaPageTranslation?: () => void;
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
    function setBadgeText(options: { tabId: number; text: string }): Promise<void>;
    function setTitle(options: { tabId: number; title: string }): Promise<void>;

    namespace onClicked {
      function addListener(listener: (tab: Tab) => void): void;
    }
  }

  namespace scripting {
    function executeScript(options: { target: { tabId: number }; files: string[] }): Promise<unknown>;
  }

  namespace runtime {
    namespace onInstalled {
      function addListener(listener: () => void): void;
    }
    const id: string | undefined;
    function openOptionsPage(): Promise<void>;
    function sendMessage(message: Extract<PageRequest, { type: "status" }>): Promise<unknown>;
    function sendMessage(message: Extract<PageRequest, { type: "translate" }>): Promise<TranslationReply>;

    namespace onMessage {
      function addListener(listener: (
        message: PageRequest,
        sender: { tab?: Tab; frameId?: number },
        reply: (response?: TranslationReply) => void
      ) => true | void): void;
    }
  }
}

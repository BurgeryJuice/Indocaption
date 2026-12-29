(() => {
  const extApi = globalThis.browser || globalThis.chrome;
  const usesPromises = Boolean(globalThis.browser?.runtime?.sendMessage);

  async function handleLocalTranslate(payload) {
    const baseUrl = String(payload.baseUrl || "http://127.0.0.1:8000").replace(/\/+$/, "");
    const targetUrl = `${baseUrl}/translate_batch`;
    // Restrict proxy strictly to loopback addresses.
    const parsed = new URL(targetUrl);
    if (
      parsed.hostname !== "127.0.0.1" &&
      parsed.hostname !== "localhost" &&
      parsed.hostname !== "[::1]"
    ) {
      return { ok: false, status: 403, error: "LOCAL_ONLY_ENDPOINT" };
    }

    try {
      const res = await fetch(targetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload.body || {})
      });
      const text = await res.text();
      if (!res.ok) {
        return { ok: false, status: res.status, error: text || `HTTP_${res.status}` };
      }
      return { ok: true, status: res.status, data: JSON.parse(text) };
    } catch (err) {
      return { ok: false, status: 0, error: err?.message || "NETWORK_ERROR" };
    }
  }

  extApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== "INDOCAPTION_LOCAL_TRANSLATE") return undefined;

    if (usesPromises) {
      return handleLocalTranslate(message);
    }

    handleLocalTranslate(message).then(sendResponse);
    return true;
  });
})();


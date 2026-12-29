document.addEventListener("DOMContentLoaded", () => {
  const langSelect = document.getElementById("lang");
  const useLocalNlp = document.getElementById("useLocalNlp");
  const nlpEndpoint = document.getElementById("nlpEndpoint");
  const captionColorInput = document.getElementById("captionColor");
  const apiKeyInput = document.getElementById("apiKey");
  const preserveStem = document.getElementById("preserveStem");
  const enabled = document.getElementById("enabled");
  const status = document.getElementById("status");

  chrome.storage.local.get(
    {
      targetLang: "kn",
      useLocalNlp: true,
      nlpEndpoint: "http://127.0.0.1:8000",
      captionColor: "#ffffff",
      apiKey: "",
      preserveStem: true,
      enabled: true
    },
    (prefs) => {
      langSelect.value = prefs.targetLang;
      useLocalNlp.checked = prefs.useLocalNlp;
      nlpEndpoint.value = prefs.nlpEndpoint || "http://127.0.0.1:8000";
      captionColorInput.value = prefs.captionColor || "#ffffff";
      apiKeyInput.value = prefs.apiKey;
      preserveStem.checked = prefs.preserveStem;
      enabled.checked = prefs.enabled;
    }
  );

  document.querySelectorAll(".swatch-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      captionColorInput.value = btn.dataset.color;
    });
  });

  document.getElementById("saveBtn").addEventListener("click", () => {
    chrome.storage.local.set(
      {
        targetLang: langSelect.value,
        useLocalNlp: useLocalNlp.checked,
        nlpEndpoint: nlpEndpoint.value.trim() || "http://127.0.0.1:8000",
        captionColor: captionColorInput.value,
        apiKey: apiKeyInput.value.trim(),
        preserveStem: preserveStem.checked,
        enabled: enabled.checked
      },
      () => {
        status.style.color = "#4ade80";
        status.textContent = "Saved! Updating active tab...";
        setTimeout(() => (status.textContent = ""), 2500);
      }
    );
  });

  document.getElementById("offlineBtn").addEventListener("click", async () => {
    const lang = langSelect.value;
    if (!("Translator" in self)) {
      status.style.color = "#f87171";
      status.textContent = "Offline AI not supported in this browser.";
      return;
    }
    try {
      const avail = await self.Translator.availability({
        sourceLanguage: "en",
        targetLanguage: lang
      });
      if (avail === "unavailable") {
        status.style.color = "#f87171";
        status.textContent = "Offline pack unavailable for this language.";
        return;
      }
      status.style.color = "#38bdf8";
      status.textContent = "Starting offline pack download...";
      await self.Translator.create({
        sourceLanguage: "en",
        targetLanguage: lang,
        monitor(m) {
          m.addEventListener("downloadprogress", (e) => {
            status.textContent = `Downloading pack: ${Math.round(e.loaded * 100)}%`;
          });
        }
      });
      status.style.color = "#4ade80";
      status.textContent = "Offline AI pack ready (24/7 unlimited)!";
    } catch (err) {
      status.style.color = "#f87171";
      status.textContent = "Download failed. Check Chrome version.";
    }
  });
});
(() => {
  let lastVideoId = "";
  let capturedTrackUrl = "";

  function getVideoId() {
    const url = new URL(window.location.href);
    return url.searchParams.get("v") || window.location.pathname;
  }

  // Parse YouTube json3 timedtext payload into clean timestamped cues
  function parseJson3(data) {
    if (!data || !Array.isArray(data.events)) return [];
    const rawCues = [];

    for (const ev of data.events) {
      if (!ev.segs || typeof ev.tStartMs !== "number") continue;
      const text = ev.segs
        .map((s) => s.utf8 || "")
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      if (!text) continue;

      const start = ev.tStartMs / 1000;
      const duration = (ev.dDurationMs || 2500) / 1000;
      rawCues.push({ start, end: start + duration, text });
    }

    // Merge short word-level fragments into full sentences for accurate translation
    const merged = [];
    let buffer = null;

    for (const cue of rawCues) {
      if (!buffer) {
        buffer = { ...cue };
        continue;
      }
      const gap = cue.start - buffer.end;
      const endsSentence = /[.?!]$/.test(buffer.text);
      const tooLong = buffer.text.length + cue.text.length > 110;

      if (!endsSentence && gap < 1.2 && !tooLong) {
        buffer.text = `${buffer.text} ${cue.text}`;
        buffer.end = Math.max(buffer.end, cue.end);
      } else {
        buffer.end = Math.min(buffer.end, cue.start);
        merged.push(buffer);
        buffer = { ...cue };
      }
    }
    if (buffer) merged.push(buffer);
    return merged;
  }

  async function fetchAndBroadcastTrack(baseUrl, videoId) {
    try {
      const u = new URL(baseUrl, window.location.origin);
      u.searchParams.set("fmt", "json3");
      const res = await originalFetch(u.toString());
      if (!res.ok) return;
      const json = await res.json();
      const cues = parseJson3(json);
      if (cues.length > 0) {
        window.postMessage(
          { source: "INDOCAPTION_HOOK", type: "TRANSCRIPT_READY", videoId, cues },
          window.location.origin
        );
      }
    } catch (_) {}
  }

  // 1. Read-only Fetch & XHR observer to grab YouTube's signed timedtext URL automatically
  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await originalFetch.apply(this, args);
    try {
      const reqUrl = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      if (reqUrl.includes("/api/timedtext")) {
        const vid = getVideoId();
        if (reqUrl !== capturedTrackUrl) {
          capturedTrackUrl = reqUrl;
          fetchAndBroadcastTrack(reqUrl, vid);
        }
      }
    } catch (_) {}
    return response;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (typeof url === "string" && url.includes("/api/timedtext")) {
        const vid = getVideoId();
        if (url !== capturedTrackUrl) {
          capturedTrackUrl = url;
          fetchAndBroadcastTrack(url, vid);
        }
      }
    } catch (_) {}
    return origOpen.apply(this, arguments);
  };

  // 2. Fallback: Read ytInitialPlayerResponse or HTML5 video textTracks automatically
  function scanPagePlayer() {
    const vid = getVideoId();
    if (vid && vid !== lastVideoId) {
      lastVideoId = vid;
      capturedTrackUrl = "";
      window.postMessage(
        { source: "INDOCAPTION_HOOK", type: "VIDEO_CHANGED", videoId: vid },
        window.location.origin
      );
    }

    // Check YouTube's embedded player response object
    const playerResp =
      document.querySelector("#movie_player")?.getPlayerResponse?.() ||
      window.ytInitialPlayerResponse;

    const tracks =
      playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

    if (Array.isArray(tracks) && tracks.length > 0 && !capturedTrackUrl) {
      const chosen =
        tracks.find((t) => t.languageCode === "en" && t.kind !== "asr") ||
        tracks.find((t) => t.languageCode === "en") ||
        tracks[0];
      if (chosen?.baseUrl) {
        capturedTrackUrl = chosen.baseUrl;
        fetchAndBroadcastTrack(chosen.baseUrl, vid);
        return;
      }
    }

    // Check standard HTML5 <video> tracks (NPTEL, Coursera, Udemy)
    const video = document.querySelector("video");
    if (video && video.textTracks && video.textTracks.length > 0 && !capturedTrackUrl) {
      for (const track of video.textTracks) {
        if (track.mode === "disabled") track.mode = "hidden";
        if (track.cues && track.cues.length > 0) {
          capturedTrackUrl = "html5-track";
          const cues = Array.from(track.cues).map((c) => ({
            start: c.startTime,
            end: c.endTime,
            text: c.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
          }));
          window.postMessage(
            { source: "INDOCAPTION_HOOK", type: "TRANSCRIPT_READY", videoId: vid, cues },
            window.location.origin
          );
          break;
        }
      }
    }
  }

  window.addEventListener("yt-navigate-finish", () => setTimeout(scanPagePlayer, 600));
  setInterval(scanPagePlayer, 1500);
})();
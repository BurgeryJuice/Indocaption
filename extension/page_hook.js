(() => {
  let lastVideoId = "";
  let deliveredVideoId = "";
  let playerTriggerAttemptedFor = "";
  let innertubeAttemptedFor = "";
  let videoStartTimeMs = 0;
  const inFlightUrls = new Set();

  function getVideoId() {
    try {
      const url = new URL(window.location.href);
      const vParam = url.searchParams.get("v");
      if (vParam) return vParam;

      const ytPathMatch = url.pathname.match(/^\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{11})/);
      if (ytPathMatch) return ytPathMatch[1];

      return window.location.pathname;
    } catch (_) {
      return window.location.pathname;
    }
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

  // Parse YouTube's get_transcript panel JSON if opened
  function parseTranscriptPanelJson(data) {
    const cues = [];
    function walk(node) {
      if (!node || typeof node !== "object") return;
      if (node.transcriptSegmentRenderer) {
        const seg = node.transcriptSegmentRenderer;
        const startMs = Number(seg.startMs || 0);
        const endMs = Number(seg.endMs || startMs + 2500);
        const runs = seg.snippet?.runs || [];
        const text = runs.map((r) => r.text || "").join("").replace(/\s+/g, " ").trim();
        if (text) {
          cues.push({ start: startMs / 1000, end: endMs / 1000, text });
        }
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
      } else {
        for (const val of Object.values(node)) walk(val);
      }
    }
    walk(data);
    return cues;
  }

  function broadcastCues(videoId, cues) {
    if (!videoId || !Array.isArray(cues) || cues.length === 0) return false;
    if (deliveredVideoId === videoId) return true;
    deliveredVideoId = videoId;
    window.postMessage(
      { source: "INDOCAPTION_HOOK", type: "TRANSCRIPT_READY", videoId, cues },
      window.location.origin
    );
    return true;
  }

  async function fetchAndBroadcastTrack(baseUrl, videoId) {
    if (!baseUrl || !videoId || deliveredVideoId === videoId) return false;
    if (inFlightUrls.has(baseUrl)) return false;
    inFlightUrls.add(baseUrl);

    try {
      const u = new URL(baseUrl, window.location.origin);
      u.searchParams.set("fmt", "json3");
      const res = await originalFetch(u.toString());
      if (!res.ok) return false;

      // YouTube returns an empty 200 body when &pot= token is required but missing
      const rawText = await res.text();
      if (!rawText || !rawText.trim()) return false;

      const json = JSON.parse(rawText);
      const cues = parseJson3(json);
      return broadcastCues(videoId, cues);
    } catch (_) {
      return false;
    } finally {
      inFlightUrls.delete(baseUrl);
    }
  }

  // Ask YouTube's own player to load captions once so its JS attaches the &pot= token
  function triggerYouTubePlayerCaptions(player, chosenTrack) {
    const vid = getVideoId();
    if (!vid || deliveredVideoId === vid || playerTriggerAttemptedFor === vid) return;
    playerTriggerAttemptedFor = vid;

    try {
      if (typeof player?.loadModule === "function") {
        player.loadModule("captions");
      }
      if (typeof player?.setOption === "function" && chosenTrack) {
        player.setOption("captions", "track", {
          languageCode: chosenTrack.languageCode,
          vssId: chosenTrack.vssId
        });
      }

      // If CC button is currently off, toggle it on briefly so YouTube fetches /api/timedtext?pot=...
      const ccBtn = document.querySelector(".ytp-subtitles-button");
      if (ccBtn && ccBtn.getAttribute("aria-pressed") === "false") {
        ccBtn.click();
        setTimeout(() => {
          if (ccBtn.getAttribute("aria-pressed") === "true") {
            ccBtn.click();
          }
        }, 900);
      }
    } catch (_) {}
  }

  // Fallback: Query InnerTube ANDROID client in MAIN world (returns non-POT caption URLs)
  async function fetchViaAndroidInnerTube(videoId) {
    if (!videoId || deliveredVideoId === videoId || innertubeAttemptedFor === videoId) return;
    innertubeAttemptedFor = videoId;

    try {
      const res = await originalFetch("/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          context: {
            client: {
              clientName: "ANDROID",
              clientVersion: "20.10.38",
              hl: "en",
              gl: "IN"
            }
          },
          videoId
        })
      });
      if (!res.ok) return;

      const data = await res.json();
      const tracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      if (!Array.isArray(tracks) || tracks.length === 0) return;

      const chosen =
        tracks.find((t) => t.languageCode === "en" && t.kind !== "asr") ||
        tracks.find((t) => t.languageCode === "en") ||
        tracks[0];

      if (chosen?.baseUrl) {
        await fetchAndBroadcastTrack(chosen.baseUrl, videoId);
      }
    } catch (_) {}
  }

  // 1. Read-only Fetch & XHR observer to grab YouTube's signed timedtext / transcript responses
  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await originalFetch.apply(this, args);
    try {
      const reqUrl = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      const vid = getVideoId();

      if (reqUrl.includes("/api/timedtext") && deliveredVideoId !== vid) {
        fetchAndBroadcastTrack(reqUrl, vid);
      } else if (reqUrl.includes("/youtubei/v1/get_transcript") && deliveredVideoId !== vid) {
        response
          .clone()
          .json()
          .then((json) => {
            const cues = parseTranscriptPanelJson(json);
            broadcastCues(vid, cues);
          })
          .catch(() => {});
      }
    } catch (_) {}
    return response;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (typeof url === "string" && url.includes("/api/timedtext")) {
        const vid = getVideoId();
        if (deliveredVideoId !== vid) {
          fetchAndBroadcastTrack(url, vid);
        }
      }
    } catch (_) {}
    return origOpen.apply(this, arguments);
  };

  // 2. Active Player Scanner & Multi-Stage Fallback
  async function scanPagePlayer() {
    const vid = getVideoId();
    if (vid && vid !== lastVideoId) {
      lastVideoId = vid;
      deliveredVideoId = "";
      playerTriggerAttemptedFor = "";
      innertubeAttemptedFor = "";
      inFlightUrls.clear();
      videoStartTimeMs = Date.now();
      window.postMessage(
        { source: "INDOCAPTION_HOOK", type: "VIDEO_CHANGED", videoId: vid },
        window.location.origin
      );
    }

    if (!vid || deliveredVideoId === vid) return;

    const player = document.querySelector("#movie_player");
    const playerResp = player?.getPlayerResponse?.() || window.ytInitialPlayerResponse;
    const tracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

    if (Array.isArray(tracks) && tracks.length > 0) {
      const chosen =
        tracks.find((t) => t.languageCode === "en" && t.kind !== "asr") ||
        tracks.find((t) => t.languageCode === "en") ||
        tracks[0];

      if (chosen?.baseUrl) {
        const ok = await fetchAndBroadcastTrack(chosen.baseUrl, vid);
        if (ok) return;
      }

      // Stage 2: Trigger YouTube's player JS to generate the &pot= token
      triggerYouTubePlayerCaptions(player, chosen);

      // Stage 3: After 2.5s, fall back to ANDROID InnerTube client
      if (Date.now() - videoStartTimeMs > 2500) {
        await fetchViaAndroidInnerTube(vid);
      }
    } else if (Date.now() - videoStartTimeMs > 2500 && vid.length === 11) {
      // Even if playerResp hasn't hydrated yet, try InnerTube directly
      await fetchViaAndroidInnerTube(vid);
    }

    // Check standard HTML5 <video> tracks (NPTEL, Coursera, Udemy)
    const video = document.querySelector("video");
    if (video && video.textTracks && video.textTracks.length > 0 && deliveredVideoId !== vid) {
      for (const track of video.textTracks) {
        if (track.mode === "disabled") track.mode = "hidden";
        if (track.cues && track.cues.length > 0) {
          const cues = Array.from(track.cues).map((c) => ({
            start: c.startTime,
            end: c.endTime,
            text: c.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
          }));
          if (broadcastCues(vid, cues)) break;
        }
      }
    }
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    if (event.data?.source === "INDOCAPTION_CONTENT" && event.data?.type === "RETRY_FETCH") {
      deliveredVideoId = "";
      playerTriggerAttemptedFor = "";
      innertubeAttemptedFor = "";
      inFlightUrls.clear();
      videoStartTimeMs = Date.now();
      scanPagePlayer();
    }
  });

  window.addEventListener("yt-navigate-finish", () => setTimeout(scanPagePlayer, 600));
  setInterval(scanPagePlayer, 1500);
})();
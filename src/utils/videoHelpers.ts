/**
 * ClimbUP - Universal Secure Video Helper
 * Intelligently handles YouTube embeds, protected Google Drive streaming, and native HTML5 video uploads.
 */
import Hls from "hls.js";

export type VideoType = "youtube" | "drive" | "direct";

export interface VideoInfo {
  type: VideoType;
  embedUrl: string;
  fallbackUrl?: string;
  isDirectVideo: boolean;
  hlsUrl?: string;
  isHls?: boolean;
  driveId?: string;
}

export function getBackendBaseUrl(): string {
  // In browser, prefer relative URL ("") so Next.js internal proxy handles all requests without CORS
  if (typeof window !== "undefined") {
    const envUrl = process.env.NEXT_PUBLIC_RAG_SERVER_URL || process.env.NEXT_PUBLIC_PYTHON_BACKEND_URL || "";
    if (envUrl && envUrl.startsWith("http")) {
      return envUrl.replace(/\/+$/, "");
    }
    const hostname = window.location.hostname;
    if (hostname === "localhost" || hostname === "127.0.0.1") {
      return "http://127.0.0.1:8000";
    }
    return "";
  }
  return (
    process.env.RAG_SERVER_INTERNAL_URL ||
    process.env.NEXT_PUBLIC_RAG_SERVER_URL ||
    process.env.NEXT_PUBLIC_PYTHON_BACKEND_URL ||
    "http://127.0.0.1:8000"
  ).replace(/\/+$/, "");
}

export function extractGoogleDriveId(urlOrId: string): string {
  if (!urlOrId) return "";
  const clean = urlOrId.trim();
  const match = clean.match(/(?:file\/d\/|id=)([a-zA-Z0-9_-]{20,})/);
  if (match) return match[1];
  if (clean.length >= 20 && !clean.includes("/") && !clean.includes("?")) {
    return clean;
  }
  return "";
}

export function getVideoTypeAndEmbedUrl(
  url: string,
  startSeconds?: number,
  lessonId?: string,
  authToken?: string
): VideoInfo {
  if (!url) {
    return { type: "direct", embedUrl: "", isDirectVideo: true };
  }

  const trimmed = url.trim();
  const tokenQuery = authToken ? `?token=${encodeURIComponent(authToken)}` : "";

  // 1. YouTube Links (watch, youtu.be, embed, shorts)
  if (trimmed.includes("youtube.com") || trimmed.includes("youtu.be")) {
    let videoId = "";
    let extractedStart = startSeconds;

    try {
      if (trimmed.includes("embed/")) {
        videoId = trimmed.split("embed/")[1]?.split("?")[0]?.split("/")[0] || "";
      } else if (trimmed.includes("watch?v=") || trimmed.includes("watch/?v=")) {
        const urlObj = new URL(trimmed);
        videoId = urlObj.searchParams.get("v") || "";
        if (!extractedStart && urlObj.searchParams.has("t")) {
          const tRaw = urlObj.searchParams.get("t") || "";
          extractedStart = parseInt(tRaw.replace("s", ""), 10) || undefined;
        }
      } else if (trimmed.includes("youtu.be/")) {
        videoId = trimmed.split("youtu.be/")[1]?.split("?")[0]?.split("/")[0] || "";
        if (!extractedStart && trimmed.includes("t=")) {
          const tMatch = trimmed.match(/[?&]t=([0-9]+)/);
          if (tMatch) extractedStart = parseInt(tMatch[1], 10) || undefined;
        }
      } else if (trimmed.includes("/shorts/")) {
        videoId = trimmed.split("/shorts/")[1]?.split("?")[0]?.split("/")[0] || "";
      }
    } catch {
      videoId = "";
    }

    if (videoId) {
      const startParam = extractedStart ? `&start=${Math.floor(extractedStart)}` : "";
      return {
        type: "youtube",
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=0&enablejsapi=1&playsinline=1&rel=0&modestbranding=1${startParam}`,
        isDirectVideo: false,
      };
    }
  }

  // 2. Google Drive Links & Private Drive Storage (Streamed securely via backend byte-range proxy & HLS)
  if (
    trimmed.includes("drive.google.com") ||
    trimmed.startsWith("gdrive:") ||
    trimmed.startsWith("drive://")
  ) {
    const driveId = extractGoogleDriveId(trimmed);
    if (driveId) {
      const driveStreamFallback = `/api/stream/drive/${driveId}${tokenQuery}`;
      // Masked first-party streaming endpoint (Next.js server-side proxies to Cloud Run; hides backend URL from browser Network tab)
      if (lessonId) {
        return {
          type: "direct",
          embedUrl: `/api/lessons/${lessonId}/hls/master.m3u8${tokenQuery}`,
          hlsUrl: `/api/lessons/${lessonId}/hls/master.m3u8${tokenQuery}`,
          fallbackUrl: driveStreamFallback,
          driveId: driveId,
          isDirectVideo: true,
          isHls: true,
        };
      }
      return {
        type: "direct",
        embedUrl: driveStreamFallback,
        fallbackUrl: driveStreamFallback,
        driveId: driveId,
        isDirectVideo: true,
      };
    }
  }

  // 3. Native Direct Video / Uploads
  if (trimmed.startsWith("/uploads/") || trimmed.startsWith("uploads/")) {
    if (lessonId) {
      return {
        type: "direct",
        embedUrl: `/api/lessons/${lessonId}/hls/master.m3u8${tokenQuery}`,
        hlsUrl: `/api/lessons/${lessonId}/hls/master.m3u8${tokenQuery}`,
        isDirectVideo: true,
        isHls: true,
      };
    }
    const cleanPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    return {
      type: "direct",
      embedUrl: cleanPath,
      isDirectVideo: true,
    };
  }

  // 4. Fallback: If lessonId is available and URL is not a direct MP4, route to secure stream
  if (lessonId && !trimmed.endsWith(".mp4") && !trimmed.endsWith(".webm")) {
    return {
      type: "direct",
      embedUrl: `/api/lessons/${lessonId}/hls/master.m3u8${tokenQuery}`,
      hlsUrl: `/api/lessons/${lessonId}/hls/master.m3u8${tokenQuery}`,
      isDirectVideo: true,
      isHls: true,
    };
  }

  return {
    type: "direct",
    embedUrl: trimmed,
    isDirectVideo: true,
  };
}

// ============================================================================
// Video Startup Optimization Helpers (Pre-Auth, Preconnect, ABR, Timings)
// ============================================================================

interface CachedStreamSession {
  signedToken: string;
  expiresAt: number;
  authFingerprint: string;
}

export interface LessonStreamSessionResult {
  signedToken: string | null;
  preauthorized: boolean;
  status: number;
  error?: string;
}

const LESSON_SESSION_CACHE = new Map<string, CachedStreamSession>();
const INFLIGHT_SESSION_REQUESTS = new Map<string, Promise<LessonStreamSessionResult>>();
const WARMED_ORIGINS = new Set<string>();

function getAuthFingerprint(authToken?: string): string {
  if (!authToken) return "anon";
  return `${authToken.length}:${authToken.slice(-8)}`;
}

/**
 * Warm DNS + TLS connection to an external media/backend origin before Play.
 * Skips relative URLs and local dev hosts.
 */
export function warmMediaConnection(backendBase?: string): void {
  if (typeof document === "undefined" || !backendBase || !backendBase.startsWith("http")) {
    return;
  }
  try {
    const origin = new URL(backendBase).origin;
    if (
      WARMED_ORIGINS.has(origin) ||
      origin.includes("localhost") ||
      origin.includes("127.0.0.1")
    ) {
      return;
    }
    WARMED_ORIGINS.add(origin);

    for (const rel of ["dns-prefetch", "preconnect"] as const) {
      const link = document.createElement("link");
      link.rel = rel;
      link.href = origin;
      if (rel === "preconnect") link.crossOrigin = "anonymous";
      document.head.appendChild(link);
    }
  } catch {
    // Ignore invalid URLs
  }
}

export function invalidateLessonStreamSession(lessonId: string): void {
  LESSON_SESSION_CACHE.delete(lessonId);
}

/**
 * Prepare and cache a short-lived, lesson-specific playback session while the lesson page is open.
 * Reuses a cached session only while valid and bound to the same auth fingerprint.
 */
export async function prepareLessonStreamSession(params: {
  lessonId: string;
  authToken?: string;
  isAuthorized: boolean;
  backendBase?: string;
  forceRefresh?: boolean;
}): Promise<LessonStreamSessionResult> {
  const { lessonId, authToken, isAuthorized, backendBase, forceRefresh = false } = params;

  if (!lessonId || !isAuthorized) {
    return {
      signedToken: null,
      preauthorized: false,
      status: 403,
      error: "Enrollment or active login required to play this lesson.",
    };
  }

  const fingerprint = getAuthFingerprint(authToken);
  const now = Date.now();

  if (!forceRefresh) {
    const cached = LESSON_SESSION_CACHE.get(lessonId);
    // Keep 30s safety margin before expiry
    if (cached && cached.authFingerprint === fingerprint && cached.expiresAt > now + 30_000) {
      return { signedToken: cached.signedToken, preauthorized: true, status: 200 };
    }
  } else {
    LESSON_SESSION_CACHE.delete(lessonId);
  }

  const inflightKey = `${lessonId}:${fingerprint}`;
  const existing = INFLIGHT_SESSION_REQUESTS.get(inflightKey);
  if (existing && !forceRefresh) {
    return existing;
  }

  const requestPromise = (async (): Promise<LessonStreamSessionResult> => {
    const headers: Record<string, string> = authToken
      ? { Authorization: `Bearer ${authToken}` }
      : {};

    const parseTokenResponse = async (res: Response): Promise<LessonStreamSessionResult> => {
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (typeof data?.signed_token === "string" && data.signed_token.length > 0) {
          const serverTtlSec = Number(data.expires_in_seconds) || 300;
          // Reuse only as a short-lived lesson session (cap client cache to <= 15 minutes)
          const safeClientTtlMs = Math.min(Math.max(serverTtlSec - 60, 60), 15 * 60) * 1000;
          LESSON_SESSION_CACHE.set(lessonId, {
            signedToken: data.signed_token,
            expiresAt: Date.now() + safeClientTtlMs,
            authFingerprint: fingerprint,
          });
          return { signedToken: data.signed_token, preauthorized: false, status: res.status };
        }
      }

      const detail =
        res.status === 401
          ? "Please sign in again to authorize video playback."
          : res.status === 403
          ? "Access denied. Please verify your enrollment for this course."
          : "Unable to authorize video playback right now.";

      return { signedToken: null, preauthorized: false, status: res.status, error: detail };
    };

    if (backendBase && backendBase.startsWith("http")) {
      try {
        const directRes = await fetch(`${backendBase}/api/lessons/${lessonId}/stream-token`, {
          method: "POST",
          headers,
          cache: "no-store",
        });
        if (directRes.ok || (directRes.status >= 400 && directRes.status < 500)) {
          return await parseTokenResponse(directRes);
        }
      } catch {
        // Direct backend unreachable or CORS restricted; fall back to Next.js proxy below
      }
    }

    try {
      const proxyRes = await fetch(`/api/lessons/${lessonId}/stream-token`, {
        method: "POST",
        headers,
        cache: "no-store",
      });
      return await parseTokenResponse(proxyRes);
    } catch {
      // Proxy unreachable too
    }

    return {
      signedToken: null,
      preauthorized: false,
      status: 503,
      error: "Video authorization server is temporarily unreachable. Please retry.",
    };
  })();

  INFLIGHT_SESSION_REQUESTS.set(inflightKey, requestPromise);
  try {
    return await requestPromise;
  } finally {
    INFLIGHT_SESSION_REQUESTS.delete(inflightKey);
  }
}

/**
 * Pick lowest reasonable HLS rendition (~360p) when multiple renditions exist.
 * Returns -1 when there is only 0 or 1 rendition (no adaptive switching possible).
 */
export function selectLowestReasonableHlsLevel(
  levels: Array<{ height?: number; bitrate?: number }>
): number {
  if (!levels || levels.length <= 1) return -1;

  const indexed = levels.map((lvl, idx) => ({
    idx,
    height: Number(lvl.height) || 0,
    bitrate: Number(lvl.bitrate) || 0,
  }));

  // Prefer the lowest rendition at or near 360p (>= 360p)
  const atLeast360 = indexed
    .filter((l) => l.height >= 360)
    .sort((a, b) => a.height - b.height || a.bitrate - b.bitrate);

  if (atLeast360.length > 0) {
    return atLeast360[0].idx;
  }

  // Otherwise pick the lowest bitrate rendition available
  indexed.sort((a, b) => a.bitrate - b.bitrate);
  return indexed[0].idx;
}

/**
 * Start HLS at the lowest reasonable level (~360p), then release nextAutoLevel = -1
 * once initial playback buffer stabilizes so ABR can ramp up automatically.
 */
export function attachHlsAbrRampUp(
  hls: Hls,
  video: HTMLVideoElement,
  startupLevel: number
): () => void {
  if (startupLevel < 0) return () => {};

  hls.startLevel = startupLevel;
  hls.nextAutoLevel = startupLevel;

  let bufferedSegments = 0;
  let released = false;

  const onFragBuffered = () => {
    if (released) return;
    bufferedSegments += 1;
    let bufferedAhead = 0;
    try {
      if (video.buffered.length > 0) {
        const current = video.currentTime || 0;
        bufferedAhead = Math.max(0, video.buffered.end(video.buffered.length - 1) - current);
      }
    } catch {
      bufferedAhead = 0;
    }

    if (bufferedSegments >= 2 || bufferedAhead >= 4) {
      released = true;
      hls.nextAutoLevel = -1; // Hand control back to ABR so quality scales up
      hls.off(Hls.Events.FRAG_BUFFERED, onFragBuffered);
    }
  };

  hls.on(Hls.Events.FRAG_BUFFERED, onFragBuffered);
  return () => {
    hls.off(Hls.Events.FRAG_BUFFERED, onFragBuffered);
  };
}

export interface VideoStartupTimer {
  markPlayTap: () => void;
  markAuthReady: (preauthorized: boolean) => void;
  markFirstMediaRequest: (stage: string) => void;
  markFirstFrame: (video: HTMLVideoElement | null, meta?: { startupQualityMode?: string; startupLevelIndex?: number }) => void;
  isActive: () => boolean;
}

/**
 * Measures Play tap -> auth ready -> first media request -> first decoded frame / playing.
 * Logs strictly non-sensitive timing metrics (never bearer tokens, DRM tokens, or private URLs).
 */
export function createStartupTimer(lessonId: string): VideoStartupTimer {
  let playTapAt: number | null = null;
  let authReadyMs: number | null = null;
  let preauthorizedFlag = false;
  let firstMediaRequestMs: number | null = null;
  let firstMediaStage: string | null = null;
  let logged = false;

  const emit = (firstFrameMs: number, meta?: { startupQualityMode?: string; startupLevelIndex?: number }) => {
    if (logged) return;
    logged = true;
    console.info("[VideoStartup]", {
      lessonId,
      preauthorized: preauthorizedFlag,
      authReadyMs: authReadyMs ?? 0,
      firstMediaRequestMs: firstMediaRequestMs ?? firstFrameMs,
      firstMediaStage: firstMediaStage ?? "unknown",
      firstFrameMs,
      startupQualityMode: meta?.startupQualityMode ?? "unknown",
      startupLevelIndex: meta?.startupLevelIndex ?? -1,
    });
  };

  return {
    markPlayTap() {
      playTapAt = performance.now();
      authReadyMs = null;
      preauthorizedFlag = false;
      firstMediaRequestMs = null;
      firstMediaStage = null;
      logged = false;
    },
    markAuthReady(preauthorized: boolean) {
      if (playTapAt === null || authReadyMs !== null) return;
      preauthorizedFlag = preauthorized;
      authReadyMs = Math.round(performance.now() - playTapAt);
    },
    markFirstMediaRequest(stage: string) {
      if (playTapAt === null || firstMediaRequestMs !== null) return;
      firstMediaStage = stage;
      firstMediaRequestMs = Math.round(performance.now() - playTapAt);
    },
    markFirstFrame(video: HTMLVideoElement | null, meta?: { startupQualityMode?: string; startupLevelIndex?: number }) {
      if (playTapAt === null || logged) return;
      const elapsedOnPlaying = Math.round(performance.now() - playTapAt);

      const rvfc = (video as (HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }) | null)
        ?.requestVideoFrameCallback;
      if (typeof rvfc === "function" && video) {
        let settled = false;
        const safety = setTimeout(() => {
          if (!settled) {
            settled = true;
            emit(elapsedOnPlaying, meta);
          }
        }, 120);
        try {
          rvfc.call(video, () => {
            if (!settled && playTapAt !== null) {
              settled = true;
              clearTimeout(safety);
              emit(Math.round(performance.now() - playTapAt), meta);
            }
          });
          return;
        } catch {
          clearTimeout(safety);
        }
      }
      emit(elapsedOnPlaying, meta);
    },
    isActive() {
      return playTapAt !== null && !logged;
    },
  };
}

/**
 * Resolve direct backend HLS playlist URL so video segments bypass Next.js/Vercel proxy
 * bandwidth while keeping proxy path available as fallback.
 */
export function resolveLessonHlsUrl(
  lessonId: string,
  signedToken: string,
  backendBase?: string
): { directUrl: string; proxyUrl: string; usesDirectBackend: boolean } {
  const tokenParam = `?st=${encodeURIComponent(signedToken)}`;
  const proxyUrl = `/api/lessons/${lessonId}/hls/master.m3u8${tokenParam}`;
  const cleanBase = (backendBase || "").trim().replace(/\/+$/, "");
  if (cleanBase && cleanBase.startsWith("http")) {
    return {
      directUrl: `${cleanBase}/api/lessons/${lessonId}/hls/master.m3u8${tokenParam}`,
      proxyUrl,
      usesDirectBackend: true,
    };
  }
  return {
    directUrl: proxyUrl,
    proxyUrl,
    usesDirectBackend: false,
  };
}

/**
 * Shared mobile- & low-network-tuned Hls.js config.
 * Only attaches X-Climbup-Player and Authorization headers on /api/lessons/ endpoints
 * so external Cloudflare R2 / CDN segments never receive bearer tokens or trigger CORS failures.
 */
export function createAdaptiveHlsConfig(authToken?: string): Record<string, any> {
  const navConn =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & {
          connection?: { effectiveType?: string; saveData?: boolean };
        }).connection
      : undefined;
  const effectiveType = navConn?.effectiveType || "";
  const isSlowNetwork =
    Boolean(navConn?.saveData) ||
    effectiveType === "slow-2g" ||
    effectiveType === "2g" ||
    effectiveType === "3g";
  const isCompactViewport =
    typeof window !== "undefined" && window.innerWidth <= 900;
  const useMobileLowBandwidthProfile = isSlowNetwork || isCompactViewport;

  return {
    enableWorker: true,
    autoStartLoad: false,
    lowLatencyMode: false,
    startFragPrefetch: true,
    backBufferLength: useMobileLowBandwidthProfile ? 12 : 24,
    maxBufferLength: useMobileLowBandwidthProfile ? 24 : 30,
    maxMaxBufferLength: useMobileLowBandwidthProfile ? 48 : 60,
    maxBufferSize: (useMobileLowBandwidthProfile ? 28 : 45) * 1024 * 1024,
    maxBufferHole: 0.6,
    maxStarvationDelay: 4,
    maxLoadingDelay: 4,
    nudgeOffset: 0.15,
    nudgeMaxRetry: 6,
    abrEwmaDefaultEstimate: isSlowNetwork ? 250_000 : 350_000,
    abrBandWidthFactor: 0.8,
    abrBandWidthUpFactor: 0.5,
    capLevelToPlayerSize: true,
    progressive: false,
    highBufferWatchdogPeriod: 2,
    manifestLoadingTimeOut: 25000,
    manifestLoadingMaxRetry: 6,
    manifestLoadingRetryDelay: 1000,
    manifestLoadingMaxRetryTimeout: 32000,
    levelLoadingTimeOut: 25000,
    levelLoadingMaxRetry: 6,
    levelLoadingRetryDelay: 1000,
    levelLoadingMaxRetryTimeout: 32000,
    fragLoadingMaxRetry: 8,
    fragLoadingTimeOut: 45000,
    fragLoadingRetryDelay: 1000,
    fragLoadingMaxRetryTimeout: 64000,
    xhrSetup: (xhr: XMLHttpRequest, url: string) => {
      try {
        if (!xhr.readyState) {
          xhr.open("GET", url, true);
        }
        if (url.includes("/api/lessons/")) {
          xhr.setRequestHeader("X-Climbup-Player", "amirshaikh320340");
          if (authToken) {
            xhr.setRequestHeader("Authorization", `Bearer ${authToken}`);
          }
        }
      } catch {
        // Ignore header setup notice without logging tokens
      }
    },
  };
}

/**
 * Nudge past genuine buffered PTS gaps on BUFFER_STALLED_ERROR without forcing
 * decoder-flushing re-seeks during slow-network segment downloads.
 */
export function nudgeBufferedGapOnly(video: HTMLVideoElement | null): void {
  if (!video || video.paused || video.readyState < 2 || video.buffered.length === 0) {
    return;
  }
  const ct = video.currentTime;
  for (let i = 0; i < video.buffered.length; i++) {
    const rangeStart = video.buffered.start(i);
    if (rangeStart > ct + 0.05 && rangeStart <= ct + 1.5) {
      video.currentTime = Math.min(video.duration || rangeStart, rangeStart + 0.02);
      break;
    }
  }
}

'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import Hls from 'hls.js';
import {
  getBackendBaseUrl,
  extractGoogleDriveId,
  warmMediaConnection,
  prepareLessonStreamSession,
  invalidateLessonStreamSession,
  selectLowestReasonableHlsLevel,
  attachHlsAbrRampUp,
  createStartupTimer,
  type VideoStartupTimer,
} from '@/utils/videoHelpers';

interface SecurePlayerProps {
  lessonId: string;
  videoUrl?: string;
  userEmail?: string;
  authToken?: string;
  isAuthorized?: boolean;
  onTimeUpdate?: (currentSeconds: number) => void;
  videoRef?: React.RefObject<HTMLVideoElement>;
}

export function SecureHLSVideoPlayer({
  lessonId,
  videoUrl,
  userEmail = 'Student',
  authToken,
  isAuthorized = true,
  onTimeUpdate,
  videoRef
}: SecurePlayerProps) {
  const localRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeVideo = videoRef || localRef;
  const hlsInstanceRef = useRef<Hls | null>(null);
  const mediaRecoveryCountRef = useRef<number>(0);
  const startupTimerRef = useRef<VideoStartupTimer | null>(null);
  const hlsLoadStartedRef = useRef<boolean>(false);
  const startupLevelRef = useRef<number>(-1);
  const startupQualityModeRef = useRef<string>('unknown');
  const sessionReadyRef = useRef<{ signedToken: string | null; preauthorized: boolean } | null>(null);
  const pendingPlayRef = useRef<boolean>(false);

  const [playbackError, setPlaybackError] = useState(false);
  const [errorMessage, setErrorMessage] = useState('Video playback temporarily unavailable.');
  const [isLoading, setIsLoading] = useState(true);
  const [retryNonce, setRetryNonce] = useState(0);

  // Playback retry handler: clears stale session token and re-initializes player cleanly
  const retryPlayback = useCallback(() => {
    setPlaybackError(false);
    setErrorMessage('Video playback temporarily unavailable.');
    setIsLoading(true);
    pendingPlayRef.current = true;
    startupTimerRef.current?.markPlayTap();
    invalidateLessonStreamSession(lessonId);
    setRetryNonce((n) => n + 1);
  }, [lessonId]);

  useEffect(() => {
    setIsLoading(pendingPlayRef.current);
    setPlaybackError(false);
    let isDisposed = false;
    let cleanupAbrRamp: (() => void) | null = null;
    let timer: NodeJS.Timeout | null = null;
    mediaRecoveryCountRef.current = 0;
    hlsLoadStartedRef.current = false;
    startupLevelRef.current = -1;
    startupQualityModeRef.current = 'unknown';
    sessionReadyRef.current = null;
    const backendBase = getBackendBaseUrl();

    // 1. Cleanly tear down existing HLS session to eliminate memory leaks
    if (hlsInstanceRef.current) {
      try {
        hlsInstanceRef.current.stopLoad();
        hlsInstanceRef.current.detachMedia();
        hlsInstanceRef.current.destroy();
      } catch {}
      hlsInstanceRef.current = null;
    }

    async function initSecureStream() {
      if (!isAuthorized) {
        setIsLoading(false);
        setErrorMessage('Enrollment or login required to watch this lesson.');
        setPlaybackError(true);
        return;
      }

      warmMediaConnection(backendBase);
      startupTimerRef.current = createStartupTimer(lessonId);

      // 2. Prepare or reuse cached short-lived signed stream token while lesson page is open
      const sessionRes = await prepareLessonStreamSession({
        lessonId,
        authToken,
        isAuthorized,
        backendBase,
        forceRefresh: retryNonce > 0,
      });

      if (isDisposed || !activeVideo.current) return;

      sessionReadyRef.current = {
        signedToken: sessionRes.signedToken,
        preauthorized: sessionRes.preauthorized,
      };
      if (pendingPlayRef.current) {
        startupTimerRef.current?.markAuthReady(sessionRes.preauthorized);
      }

      if (!sessionRes.signedToken) {
        if (sessionRes.status === 401 || sessionRes.status === 403) {
          setIsLoading(false);
          setErrorMessage(sessionRes.error || 'Authorization required to play this video.');
          setPlaybackError(true);
          return;
        }
        const driveId = videoUrl ? extractGoogleDriveId(videoUrl) : '';
        if (driveId && authToken && activeVideo.current) {
          startupQualityModeRef.current = 'single_mp4_range';
          activeVideo.current.preload = 'metadata';
          activeVideo.current.src = `/api/stream/drive/${driveId}`;
          setPlaybackError(false);
          setIsLoading(false);
          if (pendingPlayRef.current) {
            pendingPlayRef.current = false;
            startupTimerRef.current?.markFirstMediaRequest('byte_range');
            activeVideo.current.play().catch(() => setIsLoading(false));
          }
          return;
        }
        setIsLoading(false);
        setErrorMessage(sessionRes.error || 'Unable to authorize video playback.');
        setPlaybackError(true);
        return;
      }

      const tokenParam = `?st=${encodeURIComponent(sessionRes.signedToken)}`;
      const hlsUrl = `/api/lessons/${lessonId}/hls/master.m3u8${tokenParam}`;

      const fallbackToByteRange = () => {
        if (isDisposed || !activeVideo.current) return;
        if (hlsInstanceRef.current) {
          try {
            hlsInstanceRef.current.stopLoad();
            hlsInstanceRef.current.detachMedia();
            hlsInstanceRef.current.destroy();
          } catch {}
          hlsInstanceRef.current = null;
        }
        const driveId = videoUrl ? extractGoogleDriveId(videoUrl) : '';
        if (driveId) {
          startupQualityModeRef.current = 'single_mp4_range';
          activeVideo.current.preload = 'metadata';
          activeVideo.current.src = `/api/stream/drive/${driveId}${tokenParam}`;
          setPlaybackError(false);
          setIsLoading(false);
          if (pendingPlayRef.current || hlsLoadStartedRef.current) {
            pendingPlayRef.current = false;
            startupTimerRef.current?.markFirstMediaRequest('byte_range');
            activeVideo.current.play().catch(() => setIsLoading(false));
          }
          return;
        }
        setIsLoading(false);
        setErrorMessage('Video playback temporarily unavailable. Please retry.');
        setPlaybackError(true);
      };

      if (Hls.isSupported()) {
        let networkRetries = 0;
        const hls = new Hls({
          enableWorker: true,
          autoStartLoad: false,                  // Metadata/playlist only before Play tap
          lowLatencyMode: false,
          startFragPrefetch: true,
          backBufferLength: 45,
          maxBufferLength: 15,
          maxMaxBufferLength: 45,
          maxBufferSize: 30 * 1024 * 1024,
          abrEwmaDefaultEstimate: 500_000,
          capLevelToPlayerSize: true,
          progressive: false,
          highBufferWatchdogPeriod: 2,
          manifestLoadingTimeOut: 15000,
          manifestLoadingMaxRetry: 3,
          manifestLoadingRetryDelay: 800,
          levelLoadingMaxRetry: 3,
          fragLoadingMaxRetry: 4,
          fragLoadingTimeOut: 20000,
          fragLoadingRetryDelay: 800,
          xhrSetup: (xhr: XMLHttpRequest, url: string) => {
            try {
              if (!xhr.readyState) {
                xhr.open('GET', url, true);
              }
              xhr.setRequestHeader('X-Climbup-Player', 'amirshaikh320340');
              if (authToken) {
                xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
              }
            } catch {
              // Ignore header setup notice without logging tokens
            }
          }
        });

        hlsInstanceRef.current = hls;
        hls.loadSource(hlsUrl);
        hls.attachMedia(activeVideo.current);

        hls.on(Hls.Events.FRAG_LOADING, () => {
          if (hlsLoadStartedRef.current) {
            startupTimerRef.current?.markFirstMediaRequest('hls_fragment');
          }
        });

        hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
          if (isDisposed || !activeVideo.current) return;
          const levels = data?.levels || [];
          const lowLevel = selectLowestReasonableHlsLevel(levels);
          startupLevelRef.current = lowLevel;

          if (levels.length > 1 && lowLevel >= 0) {
            startupQualityModeRef.current = 'abr_start_low';
            cleanupAbrRamp = attachHlsAbrRampUp(hls, activeVideo.current, lowLevel);
          } else {
            startupQualityModeRef.current = 'single_rendition';
          }

          setPlaybackError(false);
          if (pendingPlayRef.current) {
            pendingPlayRef.current = false;
            hlsLoadStartedRef.current = true;
            hls.startLoad(0);
            activeVideo.current.play().catch(() => setIsLoading(false));
          } else {
            setIsLoading(false);
          }
        });

        hls.on(Hls.Events.ERROR, (_evt, data) => {
          const statusCode = data?.response?.code;
          if (statusCode === 401 || statusCode === 403) {
            invalidateLessonStreamSession(lessonId);
          }

          if (data.fatal) {
            if (statusCode === 401 || statusCode === 403) {
              setIsLoading(false);
              setErrorMessage('Playback authorization expired or denied. Please retry.');
              setPlaybackError(true);
              return;
            }
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              if (mediaRecoveryCountRef.current === 0) {
                mediaRecoveryCountRef.current++;
                hls.recoverMediaError();
              } else if (mediaRecoveryCountRef.current === 1) {
                mediaRecoveryCountRef.current++;
                hls.swapAudioCodec();
                hls.recoverMediaError();
              } else {
                fallbackToByteRange();
              }
            } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              networkRetries++;
              if (networkRetries <= 2) {
                setTimeout(() => {
                  if (!isDisposed && hlsLoadStartedRef.current) hls.startLoad();
                }, 800);
              } else {
                fallbackToByteRange();
              }
            } else {
              fallbackToByteRange();
            }
          } else if (data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR) {
            const v = activeVideo.current;
            if (v && !v.paused && v.readyState >= 2) {
              v.currentTime = Math.min(v.duration || 0, v.currentTime + 0.1);
            }
          }
        });
      } else if (activeVideo.current.canPlayType('application/vnd.apple.mpegurl')) {
        startupQualityModeRef.current = 'native_hls';
        activeVideo.current.preload = 'metadata';
        activeVideo.current.src = hlsUrl;
        activeVideo.current.onerror = () => fallbackToByteRange();
        setIsLoading(false);
        if (pendingPlayRef.current) {
          pendingPlayRef.current = false;
          startupTimerRef.current?.markFirstMediaRequest('native_hls');
          activeVideo.current.play().catch(() => setIsLoading(false));
        }
      } else {
        fallbackToByteRange();
      }

      // 3. Dynamic Forensic Canvas Watermark (Crisp, High-DPI scaled, Low CPU)
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        const draw = () => {
          if (!ctx || !canvas) return;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.font = "500 12px 'Inter', sans-serif";
          ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
          ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
          ctx.shadowBlur = 4;
          const text = `${userEmail} • ${new Date().toLocaleTimeString()}`;
          const x = 30 + Math.random() * Math.max(10, canvas.width - 240);
          const y = 30 + Math.random() * Math.max(10, canvas.height - 40);
          ctx.fillText(text, x, y);
        };
        draw();
        timer = setInterval(draw, 7000);
      }
    }

    initSecureStream();

    return () => {
      isDisposed = true;
      cleanupAbrRamp?.();
      if (hlsInstanceRef.current) {
        try {
          hlsInstanceRef.current.stopLoad();
          hlsInstanceRef.current.detachMedia();
          hlsInstanceRef.current.destroy();
        } catch {}
        hlsInstanceRef.current = null;
      }
      const v = activeVideo.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch {}
      }
      if (timer) clearInterval(timer);
    };
  }, [lessonId, videoUrl, userEmail, authToken, isAuthorized, retryNonce]);

  return (
    <div className="relative w-full aspect-video bg-black rounded-xl overflow-hidden shadow-2xl">
      <video
        ref={activeVideo}
        playsInline
        controls
        preload="metadata"
        controlsList="nodownload noplaybackrate"
        disablePictureInPicture
        disableRemotePlayback
        onContextMenu={(e) => e.preventDefault()}
        onDragStart={(e) => e.preventDefault()}
        className="w-full h-full object-contain"
        onPlay={() => {
          setIsLoading(true);
          if (!startupTimerRef.current?.isActive()) {
            startupTimerRef.current?.markPlayTap();
            if (sessionReadyRef.current?.signedToken) {
              startupTimerRef.current?.markAuthReady(sessionReadyRef.current.preauthorized);
            }
          }
          if (hlsInstanceRef.current && !hlsLoadStartedRef.current) {
            hlsLoadStartedRef.current = true;
            hlsInstanceRef.current.startLoad(-1);
          } else if (!hlsInstanceRef.current && activeVideo.current?.src) {
            startupTimerRef.current?.markFirstMediaRequest('byte_range');
          }
        }}
        onWaiting={() => {
          if (hlsLoadStartedRef.current) {
            setIsLoading(true);
          }
        }}
        onSeeking={() => {
          if (hlsLoadStartedRef.current) {
            setIsLoading(true);
          }
        }}
        onSeeked={() => {
          if (activeVideo.current && activeVideo.current.readyState >= 3) {
            setIsLoading(false);
          }
        }}
        onPlaying={() => {
          setIsLoading(false);
          startupTimerRef.current?.markFirstFrame(activeVideo.current, {
            startupQualityMode: startupQualityModeRef.current,
            startupLevelIndex: startupLevelRef.current,
          });
        }}
        onTimeUpdate={() => onTimeUpdate?.(activeVideo.current?.currentTime || 0)}
        onCanPlay={() => {
          setPlaybackError(false);
          setIsLoading(false);
        }}
        onLoadedData={() => {
          setPlaybackError(false);
          setIsLoading(false);
        }}
        onError={() => {
          setIsLoading(false);
          setErrorMessage('Video playback interrupted. Please retry.');
          setPlaybackError(true);
        }}
      />
      {/* Video Loading & Buffering Spinner */}
      {isLoading && !playbackError && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none z-20"
          style={{
            background: 'radial-gradient(circle at center, rgba(10, 15, 30, 0.5) 0%, rgba(2, 6, 23, 0.8) 100%)',
            backdropFilter: 'blur(3px)',
            WebkitBackdropFilter: 'blur(3px)',
          }}
          aria-label="Loading video"
        >
          <div
            style={{
              width: '48px',
              height: '48px',
              borderRadius: '50%',
              border: '3.5px solid rgba(255, 255, 255, 0.15)',
              borderTopColor: '#3b82f6',
              borderRightColor: '#60a5fa',
              boxShadow: '0 0 20px rgba(59, 130, 246, 0.45)',
              animation: 'spin 0.85s linear infinite',
            }}
          />
          <span
            style={{
              marginTop: '12px',
              fontSize: '12.5px',
              fontWeight: 600,
              color: '#e2e8f0',
              letterSpacing: '0.4px',
              textShadow: '0 2px 4px rgba(0, 0, 0, 0.7)',
            }}
          >
            Loading video...
          </span>
        </div>
      )}
      {/* Floating forensic anti-piracy canvas watermark */}
      <canvas
        ref={canvasRef}
        width={800}
        height={450}
        className="absolute inset-0 w-full h-full pointer-events-none z-10"
      />
      {playbackError && (
        <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm flex flex-col items-center justify-center p-4 text-center z-20">
          <p className="text-white text-sm font-semibold mb-3">{errorMessage}</p>
          <button
            onClick={retryPlayback}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg transition-colors shadow-lg shadow-indigo-600/30"
          >
            Retry Playback
          </button>
        </div>
      )}
    </div>
  );
}

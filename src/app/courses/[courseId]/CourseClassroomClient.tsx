"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { 
  Play, 
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  RotateCcw,
  CheckCircle2, 
  Circle, 
  Clock, 
  FileCheck2, 
  BrainCircuit, 
  Award, 
  FolderDown, 
  MessageSquare, 
  Sparkles, 
  Send, 
  ArrowLeft, 
  ExternalLink, 
  Code2, 
  Timer,
  Lock,
  GraduationCap,
  RefreshCw,
  Check,
  Copy,
  ChevronRight,
  ChevronLeft,
  AlertTriangle,
  ShieldCheck,
  Zap,
  ListVideo
} from "lucide-react";

import { QRCodeSVG } from "qrcode.react";
import Navbar from "@/components/Navbar";
import MobileNavTabs from "@/components/MobileNavTabs";
import AuthModal from "@/components/AuthModal";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/useToast";
import { createClient } from "@/lib/supabase/client";
import { 
  fetchCourseById,
  getUserEnrolledCourseIdsAsync, 
  enrollInCourse,
  fetchCoursePaymentInfo,
  fetchMyPaymentStatus,
  submitPaymentUtr,
  type CoursePaymentInfo,
  type UserPaymentStatusResult,
  getCompletedLessonIdsAsync, 
  toggleLessonCompletion,
} from "@/lib/courses/coursesService";
import { Course, CourseLesson } from "@/types/courses";
import {
  getVideoTypeAndEmbedUrl,
  getBackendBaseUrl,
  extractGoogleDriveId,
  warmMediaConnection,
  prepareLessonStreamSession,
  invalidateLessonStreamSession,
  selectLowestReasonableHlsLevel,
  attachHlsAbrRampUp,
  createStartupTimer,
  resolveLessonHlsUrl,
  createAdaptiveHlsConfig,
  nudgeBufferedGapOnly,
  type VideoStartupTimer,
} from "@/utils/videoHelpers";
import Hls from "hls.js";
import "@/styles/ClassroomTabs.css";

type TabType = "overview" | "resources" | "syllabus" | "discussions" | "certificate";

function parseTimestampToSeconds(ts: string): number {
  const parts = String(ts || "").replace(/[\[\]]/g, "").trim().split(":").map(Number);
  if (parts.length === 3) return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
  if (parts.length === 2) return (parts[0] || 0) * 60 + (parts[1] || 0);
  return Number(parts[0]) || 0;
}

export default function CourseClassroomClient({ courseId }: { courseId: string }) {
  const router = useRouter();
  const { currentUser, loading } = useAuth();
  const { showToast } = useToast();

  // Google Meet Live Class Session State
  const [liveSession, setLiveSession] = useState<{
    id: string;
    title: string;
    description?: string;
    scheduled_at: string;
    status: "scheduled" | "live" | "completed" | "cancelled";
    host_name?: string;
    has_meet_url?: boolean;
  } | null>(null);
  const [isJoiningLiveMeet, setIsJoiningLiveMeet] = useState(false);

  useEffect(() => {
    if (!courseId) return;
    const fetchCurrentLiveSession = async () => {
      try {
        const baseUrl = getBackendBaseUrl();
        // Check for 'live' first
        const resLive = await fetch(`${baseUrl}/api/live/sessions?course_id=${encodeURIComponent(courseId)}&status=live`);
        if (resLive.ok) {
          const dataLive = await resLive.json();
          if (dataLive.sessions && dataLive.sessions.length > 0) {
            setLiveSession(dataLive.sessions[0]);
            return;
          }
        }
        // Fallback check for upcoming 'scheduled' session
        const resSched = await fetch(`${baseUrl}/api/live/sessions?course_id=${encodeURIComponent(courseId)}&status=scheduled`);
        if (resSched.ok) {
          const dataSched = await resSched.json();
          if (dataSched.sessions && dataSched.sessions.length > 0) {
            setLiveSession(dataSched.sessions[0]);
            return;
          }
        }
        setLiveSession(null);
      } catch (err) {
        // Silent background check
      }
    };

    fetchCurrentLiveSession();
    const livePoll = setInterval(fetchCurrentLiveSession, 20000);
    return () => clearInterval(livePoll);
  }, [courseId]);

  const handleJoinGoogleMeet = async (sessionId: string) => {
    if (!currentUser?.email) {
      showToast("Please log in with your registered account to join.", "error");
      setAuthMode("login");
      setAuthOpen(true);
      return;
    }
    if (!isEnrolled) {
      showToast("Access Denied: Only enrolled students can join this live session.", "error");
      handleEnroll();
      return;
    }
    setIsJoiningLiveMeet(true);
    try {
      const supabase = createClient();
      const { data: sessData } = await supabase.auth.getSession();
      const accessToken = sessData?.session?.access_token || authToken;
      if (!accessToken) {
        showToast("Please sign in again to verify your Google Meet access.", "error");
        setAuthMode("login");
        setAuthOpen(true);
        return;
      }

      const baseUrl = getBackendBaseUrl();
      const res = await fetch(`${baseUrl}/api/live/join-meet`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          session_id: sessionId,
          token: accessToken
        })
      });
      const data = await res.json();
      if (res.ok && (data.authorized || data.status === "authorized") && data.meet_url) {
        window.open(data.meet_url, "_blank", "noopener,noreferrer");
        showToast(`Verified! Opening Google Meet as ${data.student_email || currentUser.email}`, "success");
      } else {
        if (res.status === 401) {
          setAuthMode("login");
          setAuthOpen(true);
        }
        showToast(data.detail || "Access Denied: Only enrolled students can join this live session.", "error");
      }
    } catch (e: any) {
      showToast("Verification failed: " + (e?.message || "Network error"), "error");
    } finally {
      setIsJoiningLiveMeet(false);
    }
  };

  const [course, setCourse] = useState<Course | null>(null);
  const [courseLoading, setCourseLoading] = useState(true);
  const [activeLesson, setActiveLesson] = useState<CourseLesson | null>(null);
  const [activeTab, setActiveTab] = useState<TabType>("overview");

  // On mobile/tablet (<= 1024px), right sidebar is hidden so default to syllabus tab under video
  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth <= 1024) {
      setActiveTab("syllabus");
    }
  }, []);
  const videoRef = useRef<HTMLVideoElement>(null);
  const videoContainerRef = useRef<HTMLDivElement>(null);
  const [videoPlaybackError, setVideoPlaybackError] = useState(false);
  const [videoErrorMessage, setVideoErrorMessage] = useState("Video playback interrupted or format unsupported.");
  const [isVideoLoading, setIsVideoLoading] = useState(true);
  const [playbackRetryNonce, setPlaybackRetryNonce] = useState(0);

  // Startup latency measurement & pre-auth coordination refs
  const startupTimerRef = useRef<VideoStartupTimer | null>(null);
  const hlsLoadStartedRef = useRef<boolean>(false);
  const startupLevelRef = useRef<number>(-1);
  const startupQualityModeRef = useRef<string>("unknown");
  const sessionReadyRef = useRef<{ signedToken: string | null; preauthorized: boolean } | null>(null);
  const pendingPlayRef = useRef<boolean>(false);

  const waitingSpinnerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTimeUiSyncRef = useRef<number>(0);

  const clearWaitingSpinnerTimer = () => {
    if (waitingSpinnerTimerRef.current) {
      clearTimeout(waitingSpinnerTimerRef.current);
      waitingSpinnerTimerRef.current = null;
    }
  };

  // Reset video loading state whenever lesson changes
  useEffect(() => {
    clearWaitingSpinnerTimer();
    lastTimeUiSyncRef.current = 0;
    setIsVideoLoading(true);
    setVideoPlaybackError(false);
    setVideoErrorMessage("Video playback interrupted or format unsupported.");
    setIsPlaying(false);
    pendingPlayRef.current = false;
    hlsLoadStartedRef.current = false;
    startupLevelRef.current = -1;
    startupQualityModeRef.current = "unknown";
    sessionReadyRef.current = null;
  }, [activeLesson?.id, activeLesson?.videoUrl]);

  // Custom Video Player Controls State & Effective Playback Speed (1x, 1.5x, 2x, etc.)
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedTime, setBufferedTime] = useState(0);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [isSpeedMenuOpen, setIsSpeedMenuOpen] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const controlsTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const speedMenuRef = useRef<HTMLDivElement | null>(null);

  const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2];

  const handleSpeedChange = (speed: number) => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
    setPlaybackSpeed(speed);
    setIsSpeedMenuOpen(false);
  };

  const startPlaybackFromUserTap = (startSeconds?: number) => {
    const video = videoRef.current;
    if (!video) return;

    setVideoPlaybackError(false);
    setIsVideoLoading(true);

    const timer = startupTimerRef.current;
    timer?.markPlayTap();
    if (sessionReadyRef.current?.signedToken) {
      timer?.markAuthReady(sessionReadyRef.current.preauthorized);
    }

    if (hlsInstanceRef.current) {
      if (!hlsLoadStartedRef.current) {
        hlsLoadStartedRef.current = true;
        hlsInstanceRef.current.startLoad(typeof startSeconds === "number" ? startSeconds : -1);
      }
      video.play().catch(() => {
        setIsVideoLoading(false);
      });
    } else if (video.src) {
      // Protected Drive byte-range stream already attached via metadata preload
      timer?.markFirstMediaRequest("byte_range");
      video.play().catch(() => {
        setIsVideoLoading(false);
      });
    } else {
      // Session/manifest still initializing; auto-start as soon as MANIFEST_PARSED fires
      pendingPlayRef.current = true;
    }
  };

  const togglePlay = () => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      startPlaybackFromUserTap();
    } else {
      pendingPlayRef.current = false;
      videoRef.current.pause();
    }
  };

  const toggleMute = () => {
    if (!videoRef.current) return;
    const nextMuted = !isMuted;
    videoRef.current.muted = nextMuted;
    setIsMuted(nextMuted);
  };

  const handleVolumeChange = (newVol: number) => {
    if (!videoRef.current) return;
    videoRef.current.volume = newVol;
    setVolume(newVol);
    if (newVol === 0) {
      videoRef.current.muted = true;
      setIsMuted(true);
    } else if (isMuted) {
      videoRef.current.muted = false;
      setIsMuted(false);
    }
  };

  const skipTime = (seconds: number) => {
    if (!videoRef.current) return;
    const target = Math.max(0, Math.min(duration || 0, videoRef.current.currentTime + seconds));
    videoRef.current.currentTime = target;
    setCurrentTime(target);
  };

  const toggleFullscreen = () => {
    const container = videoContainerRef.current;
    if (!container) return;
    if (!document.fullscreenElement) {
      container.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (speedMenuRef.current && !speedMenuRef.current.contains(e.target as Node)) {
        setIsSpeedMenuOpen(false);
      }
    };
    if (isSpeedMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isSpeedMenuOpen]);

  const resetControlsTimeout = () => {
    setShowControls(true);
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current);
    }
    if (isPlaying && !isSpeedMenuOpen) {
      controlsTimeoutRef.current = setTimeout(() => {
        setShowControls(false);
      }, 2500);
    }
  };

  const formatVideoTime = (secs: number) => {
    if (isNaN(secs) || secs < 0) return "0:00";
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  };
  // Subtle, Non-Distracting Anti-Piracy Watermark (Drifts gently every 14s)
  const [watermarkPos, setWatermarkPos] = useState({ top: "6%", left: "5%" });
  useEffect(() => {
    const positions = [
      { top: "6%", left: "5%" },
      { top: "6%", left: "70%" },
      { top: "86%", left: "70%" },
      { top: "86%", left: "5%" },
      { top: "50%", left: "78%" },
    ];
    let idx = 0;
    const interval = setInterval(() => {
      idx = (idx + 1) % positions.length;
      setWatermarkPos(positions[idx]);
    }, 14000);
    return () => clearInterval(interval);
  }, []);

  // Anti-DevTools & Anti-Save Shortcut Blocker
  useEffect(() => {
    const handleKeyBlock = (e: KeyboardEvent) => {
      if (
        e.key === "F12" ||
        (e.ctrlKey && e.shiftKey && ["I", "i", "J", "j", "C", "c"].includes(e.key)) ||
        (e.ctrlKey && ["u", "U", "s", "S"].includes(e.key))
      ) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }
    };
    window.addEventListener("keydown", handleKeyBlock);
    return () => window.removeEventListener("keydown", handleKeyBlock);
  }, []);

  const [useDrivePlayer, setUseDrivePlayer] = useState(false);

  // Supabase session access token for authorized video byte streaming
  const [authToken, setAuthToken] = useState<string>("");

  useEffect(() => {
    const supabase = createClient();
    supabase.auth.getSession().then((res: any) => {
      const session = res?.data?.session;
      if (session?.access_token) {
        setAuthToken(session.access_token);
        setVideoPlaybackError(false);
      }
    });

    const { data } = supabase.auth.onAuthStateChange((_event: any, session: any) => {
      setAuthToken(session?.access_token || "");
    });

    return () => {
      data?.subscription?.unsubscribe();
    };
  }, []);

  // Cross-browser universal video resolution (YouTube embed, protected Google Drive stream, and MP4/WebM uploads)
  const resolvedVideo = useMemo(() => {
    return getVideoTypeAndEmbedUrl(
      activeLesson?.videoUrl || "",
      undefined,
      activeLesson?.id,
      authToken
    );
  }, [activeLesson?.videoUrl, activeLesson?.id, authToken]);

// Student Video Hotkeys (Space/K: Play/Pause, Left/Right: Rewind/Seek 5s, Up/Down: Vol +/- 10%, M: Mute, F: Fullscreen)
  useEffect(() => {
    const handleVideoHotkeys = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable ||
          target.closest(".monaco-editor") ||
          target.closest("form"))
      ) {
        return;
      }

      if (!videoRef.current || resolvedVideo.type === "youtube") return;

      if (e.code === "Space" || e.key === " " || e.key === "k" || e.key === "K") {
        e.preventDefault();
        togglePlay();
        resetControlsTimeout();
      } else if (e.key === "ArrowLeft" || e.key === "j" || e.key === "J") {
        e.preventDefault();
        skipTime(-5);
        resetControlsTimeout();
      } else if (e.key === "ArrowRight" || e.key === "l" || e.key === "L") {
        e.preventDefault();
        skipTime(5);
        resetControlsTimeout();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        handleVolumeChange(Math.min(1, volume + 0.1));
        resetControlsTimeout();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        handleVolumeChange(Math.max(0, volume - 0.1));
        resetControlsTimeout();
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        toggleMute();
        resetControlsTimeout();
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        toggleFullscreen();
      }
    };

    window.addEventListener("keydown", handleVideoHotkeys);
    return () => window.removeEventListener("keydown", handleVideoHotkeys);
  }, [isPlaying, volume, isMuted, duration, resolvedVideo.type]);



  // Enrollment & Progress (declared before HLS initialization so enrollment changes trigger pre-auth cleanly)
  const [isEnrolled, setIsEnrolled] = useState(false);
  const [completedLessonIds, setCompletedLessonIds] = useState<string[]>([]);

  // Enterprise Anti-Piracy HLS Streaming Engine (Hls.js with AES-128 crypto decoding)
  const hlsInstanceRef = useRef<Hls | null>(null);
  const mediaRecoveryCountRef = useRef<number>(0);

  useEffect(() => {
    if (!resolvedVideo.isDirectVideo || useDrivePlayer) return;
    const video = videoRef.current;
    if (!video) return;

    const rawLessonId = activeLesson?.id;
    if (!rawLessonId) return;
    const lessonId: string = rawLessonId;

    let isDisposed = false;
    let cleanupAbrRamp: (() => void) | null = null;
    mediaRecoveryCountRef.current = 0;
    hlsLoadStartedRef.current = false;

    // Clean teardown of existing instance to eliminate memory leaks and decoder stalls
    if (hlsInstanceRef.current) {
      try {
        hlsInstanceRef.current.stopLoad();
        hlsInstanceRef.current.detachMedia();
        hlsInstanceRef.current.destroy();
      } catch {}
      hlsInstanceRef.current = null;
    }

    async function initEncryptedHLS() {
      const courseIsPaid = Number(course?.price || 0) > 0;
      const isAuthorized = isEnrolled || (!courseIsPaid && !!activeLesson?.is_free_preview);
      if (!isAuthorized) {
        setIsVideoLoading(false);
        return;
      }

      const backendBase = getBackendBaseUrl();
      warmMediaConnection(backendBase);

      if (!startupTimerRef.current) {
        startupTimerRef.current = createStartupTimer(lessonId);
      }

      // Only show loading spinner before Play if user already tapped Play/Retry
      setIsVideoLoading(pendingPlayRef.current);

      // 1. Prepare short-lived, lesson-specific session while lesson page is open
      const sessionRes = await prepareLessonStreamSession({
        lessonId,
        authToken,
        isAuthorized,
        backendBase,
        forceRefresh: playbackRetryNonce > 0,
      });

      if (isDisposed || !videoRef.current) return;

      sessionReadyRef.current = {
        signedToken: sessionRes.signedToken,
        preauthorized: sessionRes.preauthorized,
      };
      if (pendingPlayRef.current) {
        startupTimerRef.current?.markAuthReady(sessionRes.preauthorized);
      }

      if (!sessionRes.signedToken) {
        // Preserve login/enrollment checks: never weaken auth or bypass to unprotected stream
        if (sessionRes.status === 401 || sessionRes.status === 403) {
          setIsVideoLoading(false);
          setVideoErrorMessage(sessionRes.error || "Authorization required to play this lesson.");
          setVideoPlaybackError(true);
          return;
        }
        const driveId = activeLesson?.videoUrl ? extractGoogleDriveId(activeLesson.videoUrl) : "";
        if (driveId && authToken && videoRef.current) {
          startupQualityModeRef.current = "single_mp4_range";
          videoRef.current.src = `/api/stream/drive/${driveId}`;
          videoRef.current.preload = "metadata";
          setVideoPlaybackError(false);
          setIsVideoLoading(false);
          if (pendingPlayRef.current) {
            pendingPlayRef.current = false;
            startupTimerRef.current?.markFirstMediaRequest("byte_range");
            videoRef.current.play().catch(() => setIsVideoLoading(false));
          }
          return;
        }
        setIsVideoLoading(false);
        setVideoErrorMessage(sessionRes.error || "Unable to authorize video playback. Please retry.");
        setVideoPlaybackError(true);
        return;
      }

      const tokenParam = `?st=${encodeURIComponent(sessionRes.signedToken)}`;
      const { directUrl: hlsUrl, proxyUrl: hlsProxyUrl, usesDirectBackend } = resolveLessonHlsUrl(
        lessonId,
        sessionRes.signedToken,
        backendBase
      );
      let triedProxyFallback = !usesDirectBackend;

      const fallbackToProtectedDriveStream = () => {
        if (isDisposed || !videoRef.current) return;
        if (hlsInstanceRef.current) {
          try {
            hlsInstanceRef.current.stopLoad();
            hlsInstanceRef.current.detachMedia();
            hlsInstanceRef.current.destroy();
            hlsInstanceRef.current = null;
          } catch {}
        }
        const driveId = activeLesson?.videoUrl ? extractGoogleDriveId(activeLesson.videoUrl) : "";
        if (driveId && videoRef.current) {
          startupQualityModeRef.current = "single_mp4_range";
          videoRef.current.src = `/api/stream/drive/${driveId}${tokenParam}`;
          videoRef.current.preload = "metadata";
          setVideoPlaybackError(false);
          setIsVideoLoading(false);
          if (pendingPlayRef.current || hlsLoadStartedRef.current) {
            pendingPlayRef.current = false;
            startupTimerRef.current?.markFirstMediaRequest("byte_range");
            videoRef.current.play().catch(() => setIsVideoLoading(false));
          }
          return;
        }
        setIsVideoLoading(false);
        setVideoErrorMessage("Video stream could not be started. Please check your connection and retry.");
        setVideoPlaybackError(true);
      };

      if (Hls.isSupported()) {
        let networkRetries = 0;
        let sustainedBufferedCount = 0;

        const hls = new Hls(createAdaptiveHlsConfig(authToken));

        hlsInstanceRef.current = hls;
        hls.loadSource(hlsUrl);
        hls.attachMedia(videoRef.current);

        hls.on(Hls.Events.FRAG_LOADING, () => {
          if (hlsLoadStartedRef.current) {
            startupTimerRef.current?.markFirstMediaRequest("hls_fragment");
          }
        });

        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          networkRetries = 0;
          sustainedBufferedCount += 1;
          if (sustainedBufferedCount >= 3) {
            mediaRecoveryCountRef.current = 0;
          }
        });

        hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
          if (isDisposed || !videoRef.current) return;
          const levels = data?.levels || [];
          const lowLevel = selectLowestReasonableHlsLevel(levels);
          startupLevelRef.current = lowLevel;

          if (levels.length > 1 && lowLevel >= 0) {
            startupQualityModeRef.current = "abr_start_low";
            cleanupAbrRamp = attachHlsAbrRampUp(hls, videoRef.current, lowLevel);
          } else {
            startupQualityModeRef.current = "single_rendition";
          }

          setVideoPlaybackError(false);

          if (pendingPlayRef.current) {
            pendingPlayRef.current = false;
            hlsLoadStartedRef.current = true;
            hls.startLoad(0);
            videoRef.current.play().catch(() => {
              setIsVideoLoading(false);
            });
          } else {
            // Ready for instant Play tap without downloading segments ahead of Play
            setIsVideoLoading(false);
          }
        });

        hls.on(Hls.Events.ERROR, (_evt, data) => {
          const statusCode = data?.response?.code;
          if (statusCode === 401 || statusCode === 403) {
            invalidateLessonStreamSession(lessonId);
          }

          if (data.fatal) {
            if (statusCode === 401 || statusCode === 403) {
              setIsVideoLoading(false);
              setVideoErrorMessage("Playback authorization expired or denied. Please retry.");
              setVideoPlaybackError(true);
              return;
            }
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              sustainedBufferedCount = 0;
              if (mediaRecoveryCountRef.current === 0) {
                mediaRecoveryCountRef.current++;
                hls.recoverMediaError();
              } else if (mediaRecoveryCountRef.current === 1) {
                mediaRecoveryCountRef.current++;
                hls.swapAudioCodec();
                hls.recoverMediaError();
              } else {
                fallbackToProtectedDriveStream();
              }
            } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              sustainedBufferedCount = 0;
              if (!triedProxyFallback && data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR) {
                triedProxyFallback = true;
                hls.loadSource(hlsProxyUrl);
                if (hlsLoadStartedRef.current) hls.startLoad();
                return;
              }
              networkRetries++;
              if (networkRetries <= 6) {
                const retryDelayMs = Math.min(6000, 1000 * Math.pow(2, networkRetries - 1));
                setTimeout(() => {
                  if (!isDisposed && hlsLoadStartedRef.current) hls.startLoad();
                }, retryDelayMs);
              } else {
                fallbackToProtectedDriveStream();
              }
            } else {
              fallbackToProtectedDriveStream();
            }
          } else if (data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR) {
            nudgeBufferedGapOnly(videoRef.current);
          }
        });
      } else if (videoRef.current.canPlayType("application/vnd.apple.mpegurl")) {
        // Native Safari HLS: metadata-only preload until Play tap
        startupQualityModeRef.current = "native_hls";
        videoRef.current.preload = "metadata";
        videoRef.current.src = hlsUrl;
        videoRef.current.onerror = () => fallbackToProtectedDriveStream();
        setIsVideoLoading(false);
        if (pendingPlayRef.current) {
          pendingPlayRef.current = false;
          startupTimerRef.current?.markFirstMediaRequest("native_hls");
          videoRef.current.play().catch(() => setIsVideoLoading(false));
        }
      } else {
        fallbackToProtectedDriveStream();
      }
    }

    initEncryptedHLS();

    return () => {
      isDisposed = true;
      clearWaitingSpinnerTimer();
      cleanupAbrRamp?.();
      if (hlsInstanceRef.current) {
        try {
          hlsInstanceRef.current.stopLoad();
          hlsInstanceRef.current.detachMedia();
          hlsInstanceRef.current.destroy();
        } catch {}
        hlsInstanceRef.current = null;
      }
      const v = videoRef.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute("src");
          v.load();
        } catch {}
      }
    };
  }, [
    activeLesson?.id,
    activeLesson?.is_free_preview,
    course?.price,
    resolvedVideo.isDirectVideo,
    useDrivePlayer,
    authToken,
    isEnrolled,
    playbackRetryNonce,
  ]);
  
  const [activeTimestampBanner, setActiveTimestampBanner] = useState<string | null>(null);

  // Auth modal
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");

  // Load course data from Supabase
  useEffect(() => {
    let isMounted = true;
    setCourseLoading(true);
    setCourse(null);
    setActiveLesson(null);
    async function loadLiveCourse() {
      try {
        const loaded = await fetchCourseById(courseId);
        if (isMounted) {
          setCourse(loaded);
          const firstLesson = loaded?.modules?.find((m) => m.lessons && m.lessons.length > 0)?.lessons?.[0] || null;
          setActiveLesson(firstLesson);
          setUseDrivePlayer(false);
        }
      } catch (err) {
        console.error("Error loading course from Supabase:", err);
      } finally {
        if (isMounted) {
          setCourseLoading(false);
        }
      }
    }
    loadLiveCourse();
    return () => { isMounted = false; };
  }, [courseId]);

  const [upiModalOpen, setUpiModalOpen] = useState(false);
  const [paymentInfo, setPaymentInfo] = useState<CoursePaymentInfo | null>(null);
  const [paymentStatusData, setPaymentStatusData] = useState<UserPaymentStatusResult | null>(null);
  const [utrInput, setUtrInput] = useState("");
  const [submittingUtr, setSubmittingUtr] = useState(false);
  const [checkingPaymentStatus, setCheckingPaymentStatus] = useState(false);

  // Load enrollment, payment verification status, and completions from Supabase/backend
  useEffect(() => {
    let isMounted = true;
    if (course) {
      getUserEnrolledCourseIdsAsync(currentUser?.id).then((enrolled) => {
        if (isMounted) setIsEnrolled(enrolled.includes(course.id));
      });
      getCompletedLessonIdsAsync(course.id, currentUser?.id).then((completed) => {
        if (isMounted) setCompletedLessonIds(completed);
      });
      if (currentUser && authToken && Number(course.price || 0) > 0) {
        fetchMyPaymentStatus(course.id, authToken).then((statusRes) => {
          if (isMounted && statusRes) {
            setPaymentStatusData(statusRes);
            if (statusRes.is_enrolled) setIsEnrolled(true);
          }
        });
      }
    }
    return () => { isMounted = false; };
  }, [course, currentUser?.id, authToken]);

  // Automatically trigger AuthModal if visitor is not logged in
  useEffect(() => {
    if (!loading && !currentUser) {
      setAuthOpen(true);
    }
  }, [loading, currentUser]);

  // Anti-download security restrictions: prevent context menu, drag-to-save, and save shortcuts
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest(".classroomVideoContainer")) {
        e.preventDefault();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) {
        const activeEl = document.activeElement;
        if (activeEl && (activeEl.tagName === "VIDEO" || activeEl.closest(".classroomVideoContainer"))) {
          e.preventDefault();
        }
      }
    };

    document.addEventListener("contextmenu", handleContextMenu);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("contextmenu", handleContextMenu);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  if (loading) {
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "#f4f8fc",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#0f172a",
          padding: "24px"
        }}
      >
        <div
          style={{
            maxWidth: "440px",
            width: "100%",
            background: "#ffffff",
            border: "1px solid #bfdbfe",
            borderRadius: "20px",
            padding: "36px 28px",
            textAlign: "center",
            boxShadow: "0 20px 45px rgba(15, 23, 42, 0.08)"
          }}
        >
          <div
            style={{
              width: "46px",
              height: "46px",
              border: "3.5px solid rgba(37, 99, 235, 0.15)",
              borderTopColor: "#2563eb",
              borderRightColor: "#3b82f6",
              borderRadius: "50%",
              animation: "spin 0.85s linear infinite",
              margin: "0 auto 18px",
              willChange: "transform"
            }}
          />
          <h3 style={{ fontSize: "18px", fontWeight: 800, color: "#0f172a", marginBottom: "6px" }}>
            Verifying Student Session
          </h3>
          <p style={{ color: "#475569", fontSize: "13.5px", margin: 0, lineHeight: "1.5" }}>
            Authenticating credentials and enrolled course permissions...
          </p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <div style={{ minHeight: "100vh", background: "#f4f8fc", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: "#0f172a", padding: "24px", textAlign: "center" }}>
        <div style={{
          maxWidth: "480px",
          width: "100%",
          background: "#ffffff",
          border: "1px solid #bfdbfe",
          borderRadius: "20px",
          padding: "40px 32px",
          boxShadow: "0 20px 45px rgba(15, 23, 42, 0.08)",
        }}>
          <div style={{
            width: "60px",
            height: "60px",
            borderRadius: "50%",
            background: "rgba(37, 99, 235, 0.08)",
            border: "1px solid rgba(37, 99, 235, 0.2)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 20px"
          }}>
            <Lock size={28} color="#2563eb" />
          </div>
          <h2 style={{ fontSize: "24px", fontWeight: 800, marginBottom: "10px", color: "#0f172a" }}>
            Student Login Required
          </h2>
          <p style={{ color: "#475569", fontSize: "14.5px", lineHeight: "1.6", marginBottom: "26px" }}>
            Course lectures, assignments, and interactive AI mentoring are reserved for registered PractQ students. Please log in or sign up to continue.
          </p>
          <div style={{ display: "flex", gap: "12px", justifyContent: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => { setAuthMode("login"); setAuthOpen(true); }}
              style={{
                padding: "12px 24px",
                background: "linear-gradient(135deg, #3b82f6, #2563eb 50%, #1d4ed8)",
                color: "#ffffff",
                fontWeight: 700,
                fontSize: "14.5px",
                borderRadius: "10px",
                border: "none",
                cursor: "pointer",
                boxShadow: "0 4px 16px rgba(37, 99, 235, 0.28)",
                transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)"
              }}
            >
              Sign In to Classroom
            </button>
            <Link
              href="/"
              style={{
                padding: "12px 20px",
                background: "#ffffff",
                border: "1px solid #cbd5e1",
                color: "#0f172a",
                fontWeight: 600,
                fontSize: "14.5px",
                borderRadius: "10px",
                textDecoration: "none",
                display: "inline-flex",
                alignItems: "center",
                transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)"
              }}
            >
              Back to Home
            </Link>
          </div>
        </div>

        {authOpen && (
          <AuthModal
            key={authMode}
            open={authOpen}
            initialMode={authMode}
            onClose={() => setAuthOpen(false)}
          />
        )}
      </div>
    );
  }

  if (!course && !courseLoading) {
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "#f4f8fc",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#0f172a",
          padding: "24px",
        }}
      >
        <div
          style={{
            maxWidth: "480px",
            width: "100%",
            background: "#ffffff",
            border: "1px solid #bfdbfe",
            borderRadius: "20px",
            padding: "40px 32px",
            textAlign: "center",
            boxShadow: "0 20px 45px rgba(15, 23, 42, 0.08)",
          }}
        >
          <div
            style={{
              width: "60px",
              height: "60px",
              borderRadius: "50%",
              background: "rgba(37, 99, 235, 0.08)",
              border: "1px solid rgba(37, 99, 235, 0.2)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              margin: "0 auto 20px",
            }}
          >
            <ListVideo size={28} color="#2563eb" />
          </div>
          <h2 style={{ fontSize: "22px", fontWeight: 800, marginBottom: "10px", color: "#0f172a" }}>
            Course Not Found
          </h2>
          <p style={{ color: "#475569", fontSize: "14.5px", lineHeight: "1.6", marginBottom: "24px" }}>
            This course may have been removed or is not yet published in the catalog.
          </p>
          <div style={{ display: "flex", gap: "12px", justifyContent: "center", flexWrap: "wrap" }}>
            <Link
              href="/courses"
              style={{
                padding: "12px 22px",
                background: "linear-gradient(135deg, #3b82f6, #1d4ed8)",
                color: "#ffffff",
                fontWeight: 700,
                fontSize: "14px",
                borderRadius: "10px",
                textDecoration: "none",
                boxShadow: "0 4px 16px rgba(37, 99, 235, 0.28)",
              }}
            >
              Browse Courses
            </Link>
            <Link
              href="/"
              style={{
                padding: "12px 20px",
                background: "#ffffff",
                border: "1px solid #cbd5e1",
                color: "#0f172a",
                fontWeight: 600,
                fontSize: "14px",
                borderRadius: "10px",
                textDecoration: "none",
              }}
            >
              Back to Home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!course) {
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "#f4f8fc",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#0f172a",
          padding: "24px"
        }}
      >
        <div
          style={{
            maxWidth: "440px",
            width: "100%",
            background: "#ffffff",
            border: "1px solid #bfdbfe",
            borderRadius: "20px",
            padding: "36px 28px",
            textAlign: "center",
            boxShadow: "0 20px 45px rgba(15, 23, 42, 0.08)"
          }}
        >
          <div
            style={{
              width: "46px",
              height: "46px",
              border: "3.5px solid rgba(37, 99, 235, 0.15)",
              borderTopColor: "#2563eb",
              borderRightColor: "#3b82f6",
              borderRadius: "50%",
              animation: "spin 0.85s linear infinite",
              margin: "0 auto 18px",
              willChange: "transform"
            }}
          />
          <h3 style={{ fontSize: "18px", fontWeight: 800, color: "#0f172a", marginBottom: "6px" }}>
            Loading Classroom
          </h3>
          <p style={{ color: "#475569", fontSize: "13.5px", margin: 0, lineHeight: "1.5" }}>
            Fetching course curriculum and video lectures...
          </p>
        </div>
      </div>
    );
  }

  const allLessons = course.modules.flatMap((m) => m.lessons);
  const totalLessonsCount = allLessons.length;
  const progressPercent = totalLessonsCount > 0 
    ? Math.round((completedLessonIds.length / totalLessonsCount) * 100) 
    : 0;

  const coursePrice = Number(course.price || 0);
  const isPaidCourse = coursePrice > 0;
  const payStatus = paymentStatusData?.payment_status || "none";

  const openUpiCheckoutModal = async () => {
    if (!course) return;
    setUpiModalOpen(true);
    const info = await fetchCoursePaymentInfo(course.id);
    if (info) setPaymentInfo(info);
    if (authToken) {
      const st = await fetchMyPaymentStatus(course.id, authToken);
      if (st) {
        setPaymentStatusData(st);
        if (st.is_enrolled) {
          setIsEnrolled(true);
          setUpiModalOpen(false);
          showToast(`Payment approved! Welcome to ${course.title}!`, "success");
        }
      }
    }
  };

  const handleRefreshPaymentStatus = async () => {
    if (!course || !authToken) return;
    setCheckingPaymentStatus(true);
    try {
      const st = await fetchMyPaymentStatus(course.id, authToken);
      if (st) setPaymentStatusData(st);
      const enrolledIds = await getUserEnrolledCourseIdsAsync(currentUser?.id);
      if (st?.is_enrolled || enrolledIds.includes(course.id)) {
        setIsEnrolled(true);
        setUpiModalOpen(false);
        showToast(`Payment approved! Course ${course.title} unlocked.`, "success");
      } else if (st?.payment_status === "pending") {
        showToast("Payment verification is still pending admin approval.", "info");
      } else if (st?.payment_status === "rejected") {
        showToast(st.request?.rejection_reason || "Previous UTR was rejected. Please submit a valid UTR.", "error");
      }
    } finally {
      setCheckingPaymentStatus(false);
    }
  };

  const handleUtrSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!course || !authToken) return;
    const clean = utrInput.replace(/\s+/g, "").toUpperCase();
    if (!/^[A-Z0-9]{8,30}$/.test(clean)) {
      showToast("Please enter a valid 8-30 character UPI UTR / Ref number.", "error");
      return;
    }
    setSubmittingUtr(true);
    try {
      const res = await submitPaymentUtr(course.id, clean, authToken);
      if (!res.ok) {
        showToast(res.error || "Failed to submit UTR.", "error");
        return;
      }
      setUtrInput("");
      const st = await fetchMyPaymentStatus(course.id, authToken);
      if (st) setPaymentStatusData(st);
      showToast("Thanks for your payment! Your request is submitted and an admin will approve access shortly.", "success");
    } finally {
      setSubmittingUtr(false);
    }
  };

  const handleEnroll = async () => {
    if (!course) return;
    if (!currentUser) {
      setAuthMode("register");
      setAuthOpen(true);
      return;
    }
    if (isPaidCourse) {
      await openUpiCheckoutModal();
      return;
    }
    const result = await enrollInCourse(course.id, currentUser.id, authToken || undefined);
    if (result.requiresPayment) {
      await openUpiCheckoutModal();
      return;
    }
    if (!result.enrolled) {
      showToast(result.error || "Unable to complete enrollment.", "error");
      return;
    }
    setIsEnrolled(true);
    showToast(`You have successfully enrolled in ${course.title}!`, "success");
  };

  const handleToggleLesson = async (lessonId: string) => {
    if (!course) return;
    const updated = await toggleLessonCompletion(course.id, lessonId, currentUser?.id);
    setCompletedLessonIds(updated);
    if (!completedLessonIds.includes(lessonId)) {
      showToast("Lesson completed! Progress updated.", "success");
    }
  };

  const handleTimestampJump = (
    secondsOrTime: number | string,
    timeLabelOrSeconds?: string | number
  ) => {
    let seconds: number;
    let label: string;

    if (typeof secondsOrTime === "number") {
      seconds = secondsOrTime;
      label = typeof timeLabelOrSeconds === "string" 
        ? timeLabelOrSeconds 
        : `${Math.floor(seconds / 60)}:${(Math.floor(seconds % 60)).toString().padStart(2, "0")}`;
    } else {
      label = secondsOrTime;
      if (typeof timeLabelOrSeconds === "number") {
        seconds = timeLabelOrSeconds;
      } else {
        seconds = parseTimestampToSeconds(secondsOrTime);
      }
    }

    setActiveTimestampBanner(`Video jumped to [${label}]`);
    setTimeout(() => setActiveTimestampBanner(null), 4000);

    // 1. Direct HTML5 Video Player Instant Jump
    if (resolvedVideo.isDirectVideo && videoRef.current) {
      try {
        videoRef.current.currentTime = seconds;
        startPlaybackFromUserTap(seconds);
      } catch (err) {
        console.error("Error seeking HTML5 video:", err);
      }
      return;
    }

    // 2. YouTube & Iframe Player Instant Jump
    const iframe = document.getElementById("classroom-video-player") as HTMLIFrameElement | null;
    if (iframe && activeLesson?.videoUrl) {
      if (resolvedVideo.type === "youtube") {
        try {
          // Instant seek via YouTube iframe API without reloading
          iframe.contentWindow?.postMessage(
            JSON.stringify({
              event: "command",
              func: "seekTo",
              args: [seconds, true],
            }),
            "*"
          );
          iframe.contentWindow?.postMessage(
            JSON.stringify({
              event: "command",
              func: "playVideo",
              args: [],
            }),
            "*"
          );
        } catch {
          iframe.src = getVideoTypeAndEmbedUrl(activeLesson.videoUrl, seconds).embedUrl;
        }
      }
    }
  };

  const renderCurriculumList = () => {
    if (!course) return null;
    const hasAnyLessons = course.modules?.some((m) => m.lessons && m.lessons.length > 0);
    if (!course.modules || course.modules.length === 0 || !hasAnyLessons) {
      return (
        <div style={{ padding: "32px 20px", textAlign: "center", color: "#475569" }}>
          <div style={{
            width: "48px",
            height: "48px",
            borderRadius: "12px",
            background: "#eff6ff",
            border: "1px solid #bfdbfe",
            display: "grid",
            placeItems: "center",
            margin: "0 auto 14px",
            color: "#2563eb"
          }}>
            <ListVideo size={22} />
          </div>
          <h4 style={{ fontSize: "15px", fontWeight: 700, color: "#0f172a", margin: "0 0 6px" }}>
            No Lectures Published Yet
          </h4>
          <p style={{ fontSize: "13px", lineHeight: "1.55", color: "#64748b", margin: 0 }}>
            Your instructor is preparing video lectures for this course. Check back soon!
          </p>
        </div>
      );
    }
    return (
      <div style={{ overflowY: "auto", padding: "16px", flexGrow: 1 }}>
        {course.modules.map((mod) => (
          <div key={mod.id} style={{ marginBottom: "16px" }}>
            <div style={{
              fontSize: "13px",
              fontWeight: 700,
              color: "#1e3a8a",
              padding: "8px 10px",
              background: "#f1f5f9",
              border: "1px solid #e2e8f0",
              borderRadius: "8px",
              marginBottom: "6px",
            }}>
              {mod.title}
            </div>

            <div style={{ display: "grid", gap: "4px" }}>
              {mod.lessons.map((lesson) => {
                const isCurrent = activeLesson?.id === lesson.id;
                const isDone = completedLessonIds.includes(lesson.id);

                return (
                  <div
                    key={lesson.id}
                    onClick={() => {
                      setActiveLesson(lesson);
                      setVideoPlaybackError(false);
                      setUseDrivePlayer(false);
                      if (typeof window !== "undefined" && window.innerWidth <= 1024) {
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "10px 12px",
                      borderRadius: "8px",
                      background: isCurrent ? "#eff6ff" : "transparent",
                      border: `1px solid ${isCurrent ? "#bfdbfe" : "transparent"}`,
                      cursor: "pointer",
                      transition: "all 0.15s ease",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flex: 1, overflow: "hidden" }}>
                      <span
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!isEnrolled) {
                            handleEnroll();
                            return;
                          }
                          handleToggleLesson(lesson.id);
                        }}
                        title={!isEnrolled && (isPaidCourse || !lesson.is_free_preview) ? "Enroll to unlock" : isDone ? "Mark as incomplete" : "Mark as completed"}
                        style={{ cursor: "pointer", display: "grid", placeItems: "center", flexShrink: 0 }}
                      >
                        {!isEnrolled && (isPaidCourse || !lesson.is_free_preview) ? (
                          <Lock size={14} color="#94a3b8" />
                        ) : isDone ? (
                          <CheckCircle2 size={16} color="#2563eb" />
                        ) : (
                          <Circle size={16} color="#94a3b8" />
                        )}
                      </span>
                      <span style={{ fontSize: "13px", color: isCurrent ? "#1d4ed8" : "#334155", fontWeight: isCurrent ? 700 : 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {lesson.title}
                      </span>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
                      {!isPaidCourse && lesson.is_free_preview && (
                        <span style={{ fontSize: "10px", fontWeight: 700, color: "#059669", background: "rgba(16, 185, 129, 0.12)", border: "1px solid rgba(16, 185, 129, 0.3)", padding: "1px 5px", borderRadius: "4px" }}>
                          FREE
                        </span>
                      )}
                      <span style={{ fontSize: "11px", color: "#64748b", whiteSpace: "nowrap" }}>
                        {lesson.duration}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", background: "#f4f8fc", color: "#0f172a", fontFamily: "var(--font-sans, 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif)" }}>
      <Navbar onLogin={() => { setAuthMode("login"); setAuthOpen(true); }} onSignUp={() => { setAuthMode("register"); setAuthOpen(true); }} />
      <MobileNavTabs />

      {/* Top Classroom Bar */}
      <div className="classroomTopBar">
        <div className="classroomTopBarLeft">
          <Link href="/courses" className="allCoursesBackBtn">
            <ArrowLeft size={16} /> All Courses
          </Link>
          <h1 className="classroomCourseTitle">
            {course.title}
          </h1>
        </div>

        {/* Progress & Enrollment Action */}
        <div className="classroomProgressBadge">
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span style={{ fontSize: "12px", color: "#475569" }}>
              Progress: <strong style={{ color: "#2563eb" }}>{progressPercent}%</strong> ({completedLessonIds.length}/{totalLessonsCount} completed)
            </span>
            <div style={{ width: "90px", height: "8px", background: "#e2e8f0", borderRadius: "99px", overflow: "hidden" }}>
              <div style={{ width: `${progressPercent}%`, height: "100%", background: "linear-gradient(90deg, #3b82f6, #2563eb)", transition: "width 0.3s ease" }} />
            </div>
          </div>

          {!isEnrolled ? (
            <button
              type="button"
              onClick={handleEnroll}
              style={{
                background: payStatus === "pending"
                  ? "linear-gradient(135deg, #f59e0b, #d97706)"
                  : "linear-gradient(135deg, #38d399, #00c78c)",
                border: "none",
                borderRadius: "8px",
                color: "#021526",
                fontWeight: 800,
                fontSize: "13px",
                padding: "8px 18px",
                cursor: "pointer",
                boxShadow: "0 0 16px rgba(37, 99, 235, 0.4)",
              }}
            >
              {isPaidCourse
                ? payStatus === "pending"
                  ? "Pending Verification (Status)"
                  : `Enroll & Pay ₹${coursePrice}`
                : "Enroll Now (Free)"}
            </button>
          ) : (
            <span className="enrolledStatusBadge">
              <CheckCircle2 size={14} /> Enrolled Learner
            </span>
          )}
        </div>
      </div>

      {/* Main Classroom Workspace: Video & Activity Left, Curriculum/AI Right */}
      <div className="classroomWorkspace">
        {/* Left Column: Video Player + Tabs */}
        <div className="classroomMainColumn">

          {/* Live Session Alert Banner (Google Meet Invite-Only) */}
          {liveSession && (liveSession.status === "live" || liveSession.status === "scheduled") && (
            <div className={`liveClassroomBanner ${liveSession.status === "live" ? "bannerLiveActive" : "bannerLiveScheduled"}`}>
              <div className="liveBannerLeft">
                <div className="liveIndicatorBadge">
                  {liveSession.status === "live" ? (
                    <>
                      <span className="livePulseDot"></span>
                      <span className="liveBadgeText">LIVE NOW</span>
                    </>
                  ) : (
                    <>
                      <Clock size={14} />
                      <span className="liveBadgeText">UPCOMING CLASS</span>
                    </>
                  )}
                </div>
                <div className="liveBannerInfo">
                  <h4 className="liveBannerTitle">{liveSession.title}</h4>
                  <div className="liveBannerMeta">
                    <span>Faculty: <strong>{liveSession.host_name || "Faculty"}</strong></span>
                    <span>&bull;</span>
                    <span>
                      {new Date(liveSession.scheduled_at).toLocaleDateString([], { month: "short", day: "numeric" })} at {new Date(liveSession.scheduled_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                    <span className="liveSecurityBadge">
                      <ShieldCheck size={12} /> Invite-Only
                    </span>
                  </div>
                </div>
              </div>

              <div className="liveBannerRight">
                {liveSession.status === "live" ? (
                  !currentUser ? (
                    <button
                      onClick={() => { setAuthMode("login"); setAuthOpen(true); }}
                      className="btnJoinGoogleMeet"
                    >
                      <Lock size={15} />
                      Sign In to Join Live Class
                    </button>
                  ) : !isEnrolled ? (
                    <button
                      onClick={handleEnroll}
                      className="btnJoinGoogleMeet"
                    >
                      <Lock size={15} />
                      {isPaidCourse
                        ? payStatus === "pending"
                          ? "Payment Pending Approval"
                          : `Pay ₹${coursePrice} to Join Meet`
                        : "Enroll Free to Join Meet"}
                    </button>
                  ) : (
                    <button
                      onClick={() => handleJoinGoogleMeet(liveSession.id)}
                      disabled={isJoiningLiveMeet}
                      className="btnJoinGoogleMeet"
                    >
                      <ExternalLink size={16} />
                      {isJoiningLiveMeet ? "Verifying Account..." : "Join Live Class (Google Meet)"}
                    </button>
                  )
                ) : (
                  <div className="scheduledNoticeBadge">
                    <Clock size={14} /> Starts Soon
                  </div>
                )}
              </div>
            </div>
          )}
          
          {/* Video Player Container (Protected with custom sleek controls and DRM) */}
          <div
            ref={videoContainerRef}
            className="classroomVideoContainer"
            style={{ background: "#000" }}
            onContextMenu={(e) => e.preventDefault()}
            onDragStart={(e) => e.preventDefault()}
            onMouseMove={resetControlsTimeout}
            onMouseLeave={() => {
              if (isPlaying && !isSpeedMenuOpen) setShowControls(false);
            }}
            onClick={() => resetControlsTimeout()}
          >
            {totalLessonsCount === 0 ? (
              <div style={{
                width: "100%",
                height: "100%",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                padding: "28px 24px",
                textAlign: "center",
                background: "radial-gradient(circle at top, rgba(37, 99, 235, 0.16), rgba(2, 6, 23, 0.98))",
                color: "#e2e8f0"
              }}>
                <div style={{
                  width: "58px",
                  height: "58px",
                  borderRadius: "16px",
                  background: "rgba(37, 99, 235, 0.18)",
                  border: "1px solid rgba(96, 165, 250, 0.35)",
                  display: "grid",
                  placeItems: "center",
                  marginBottom: "16px",
                  color: "#60a5fa"
                }}>
                  <ListVideo size={28} />
                </div>
                <h3 style={{ fontSize: "20px", fontWeight: 800, color: "#ffffff", margin: "0 0 8px" }}>
                  Lectures Coming Soon
                </h3>
                <p style={{ fontSize: "14px", color: "#94a3b8", maxWidth: "430px", lineHeight: "1.6", margin: "0 0 18px" }}>
                  This course has been created by <strong>{course.instructor.name}</strong> and video lectures are currently being uploaded.
                </p>
                {!isEnrolled && (
                  <button
                    type="button"
                    onClick={handleEnroll}
                    style={{
                      padding: "10px 20px",
                      background: "linear-gradient(135deg, #3b82f6, #2563eb)",
                      border: "none",
                      borderRadius: "10px",
                      color: "#ffffff",
                      fontWeight: 700,
                      fontSize: "13.5px",
                      cursor: "pointer",
                      boxShadow: "0 4px 16px rgba(37, 99, 235, 0.35)"
                    }}
                  >
                    {isPaidCourse
                      ? payStatus === "pending"
                        ? "Payment Pending Approval"
                        : `Enroll & Pay ₹${coursePrice}`
                      : "Enroll Free to Get Started"}
                  </button>
                )}
              </div>
            ) : !isEnrolled && (isPaidCourse || !activeLesson?.is_free_preview) ? (
              <div className="classroomLockedOverlay">
                <div className="classroomLockedCard">
                  <div className="classroomLockedIconBadge">
                    <Lock size={30} color="#818cf8" />
                  </div>
                  <span className="classroomLockedPill">
                    {isPaidCourse ? `PAID COURSE · ₹${coursePrice}` : "PREMIUM ENROLLED ACCESS"}
                  </span>
                  <h3 className="classroomLockedTitle">
                    {payStatus === "pending" ? "Thanks for Your Payment!" : "Lesson Video is Locked"}
                  </h3>
                  <p className="classroomLockedSubtitle">
                    {payStatus === "pending" ? (
                      <>
                        We&apos;ve received your payment UTR (<strong>{paymentStatusData?.request?.utr_number}</strong>) for <strong>{course.title}</strong>. An admin will verify and approve your access shortly. Need help? Call / WhatsApp{" "}
                        <a href="tel:+919225170576" style={{ color: "#93c5fd", fontWeight: 700, textDecoration: "underline" }}>
                          9225170576
                        </a>
                        .
                      </>
                    ) : (
                      <>
                        Enroll in <strong>{course.title}</strong> to unlock full HD video streaming, AI mentor guidance, hands-on assignments, and chapter quizzes.
                      </>
                    )}
                  </p>
                  <button onClick={handleEnroll} className="classroomLockedEnrollBtn">
                    <GraduationCap size={18} />
                    {isPaidCourse
                      ? payStatus === "pending"
                        ? "View Pending Status & Refresh"
                        : `Pay ₹${coursePrice} via UPI to Unlock`
                      : "Enroll in Course to Watch"}
                  </button>
                  <div className="classroomLockedPerksGrid">
                    <div className="classroomLockedPerkItem">
                      <CheckCircle2 size={13} color="#34d399" />
                      Full Course Video Stream
                    </div>
                    <div className="classroomLockedPerkItem">
                      <CheckCircle2 size={13} color="#34d399" />
                      Live Google Meet Classes
                    </div>
                    <div className="classroomLockedPerkItem">
                      <CheckCircle2 size={13} color="#34d399" />
                      AI Coding Assignments
                    </div>
                    <div className="classroomLockedPerkItem">
                      <CheckCircle2 size={13} color="#34d399" />
                      Interactive Quiz Arena
                    </div>
                  </div>
                </div>
              </div>
            ) : activeLesson?.videoUrl ? (
              (resolvedVideo.isDirectVideo && !useDrivePlayer) ? (
                <>
                  
            {/* Subtle, Non-Distracting Anti-Piracy Watermark */}
            {currentUser && (
              <div
                style={{
                  position: "absolute",
                  top: watermarkPos.top,
                  left: watermarkPos.left,
                  pointerEvents: "none",
                  userSelect: "none",
                  zIndex: 25,
                  opacity: 0.18,
                  color: "#ffffff",
                  fontSize: "10px",
                  fontWeight: 500,
                  letterSpacing: "0.4px",
                  textShadow: "0 1px 2px rgba(0, 0, 0, 0.8)",
                  padding: "2px 6px",
                  borderRadius: "3px",
                  transition: "all 5s ease-in-out",
                }}
              >
                {currentUser.email ? (currentUser.email.length > 22 ? currentUser.email.slice(0, 20) + "..." : currentUser.email) : "Student"} • {currentUser.id ? currentUser.id.slice(0, 6) : ""}
              </div>
            )}
                  <video
                    key={activeLesson?.id || "classroom-video-player"}
                    ref={videoRef}
                    id="classroom-video-player-html5"
                    disablePictureInPicture
                    disableRemotePlayback
                    onContextMenu={(e) => e.preventDefault()}
                    onDragStart={(e) => e.preventDefault()}
                    playsInline
                    preload="metadata"
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePlay();
                      resetControlsTimeout();
                    }}
                    onPlay={() => {
                      setIsPlaying(true);
                      if (!startupTimerRef.current?.isActive()) {
                        startupTimerRef.current?.markPlayTap();
                        if (sessionReadyRef.current?.signedToken) {
                          startupTimerRef.current?.markAuthReady(sessionReadyRef.current.preauthorized);
                        }
                      }
                      if (hlsInstanceRef.current && !hlsLoadStartedRef.current) {
                        hlsLoadStartedRef.current = true;
                        hlsInstanceRef.current.startLoad(-1);
                      }
                    }}
                    onPlaying={() => {
                      clearWaitingSpinnerTimer();
                      setIsPlaying(true);
                      setIsVideoLoading(false);
                      startupTimerRef.current?.markFirstFrame(videoRef.current, {
                        startupQualityMode: startupQualityModeRef.current,
                        startupLevelIndex: startupLevelRef.current,
                      });
                    }}
                    onPause={() => {
                      clearWaitingSpinnerTimer();
                      setIsPlaying(false);
                      setIsVideoLoading(false);
                      if (videoRef.current) {
                        const ct = videoRef.current.currentTime;
                        lastTimeUiSyncRef.current = ct;
                        setCurrentTime(ct);
                      }
                    }}
                    onWaiting={() => {
                      if ((hlsLoadStartedRef.current || isPlaying) && !waitingSpinnerTimerRef.current) {
                        waitingSpinnerTimerRef.current = setTimeout(() => {
                          waitingSpinnerTimerRef.current = null;
                          const v = videoRef.current;
                          if (v && !v.paused && v.readyState < 3) {
                            setIsVideoLoading(true);
                          }
                        }, 280);
                      }
                    }}
                    onSeeking={() => {
                      if (hlsLoadStartedRef.current) {
                        setIsVideoLoading(true);
                      }
                    }}
                    onSeeked={() => {
                      clearWaitingSpinnerTimer();
                      if (videoRef.current) {
                        const ct = videoRef.current.currentTime;
                        lastTimeUiSyncRef.current = ct;
                        setCurrentTime(ct);
                        if (videoRef.current.readyState >= 3) {
                          setIsVideoLoading(false);
                        }
                      }
                    }}
                    onTimeUpdate={() => {
                      const v = videoRef.current;
                      if (!v) return;
                      const nowCt = v.currentTime;
                      if (Math.abs(nowCt - lastTimeUiSyncRef.current) >= 0.45) {
                        lastTimeUiSyncRef.current = nowCt;
                        setCurrentTime(nowCt);
                        if (v.buffered.length > 0) {
                          setBufferedTime(v.buffered.end(v.buffered.length - 1));
                        }
                      }
                    }}
                    onLoadedMetadata={() => {
                      if (videoRef.current) {
                        setDuration(videoRef.current.duration || 0);
                        videoRef.current.playbackRate = playbackSpeed;
                        videoRef.current.volume = volume;
                        videoRef.current.muted = isMuted;
                      }
                      setVideoPlaybackError(false);
                    }}
                    onCanPlay={() => {
                      clearWaitingSpinnerTimer();
                      if (videoRef.current) {
                        videoRef.current.playbackRate = playbackSpeed;
                      }
                      setVideoPlaybackError(false);
                      setIsVideoLoading(false);
                    }}
                    onLoadedData={() => {
                      clearWaitingSpinnerTimer();
                      setVideoPlaybackError(false);
                      setIsVideoLoading(false);
                    }}
                    onError={(e) => {
                      const err = e.currentTarget.error;
                      if (err) {
                        setVideoPlaybackError(true);
                        setIsVideoLoading(false);
                      }
                    }}
                    style={{ width: "100%", height: "100%", objectFit: "contain", display: "block", cursor: "pointer" }}
                  />

                  {/* Central Play Button Overlay when paused and ready */}
                  {!isPlaying && !videoPlaybackError && !isVideoLoading && (
                    <button
                      type="button"
                      className="customPlayerCenterPlay"
                      onClick={(e) => {
                        e.stopPropagation();
                        togglePlay();
                        resetControlsTimeout();
                      }}
                      aria-label="Play video"
                    >
                      <Play size={32} fill="#ffffff" color="#ffffff" style={{ marginLeft: "4px" }} />
                    </button>
                  )}

                  {/* Video Loading & Buffering Spinner Overlay */}
                  {isVideoLoading && !videoPlaybackError && (
                    <div className="classroomVideoLoadingOverlay" aria-label="Loading video stream">
                      <div className="classroomVideoSpinnerWrapper">
                        <div className="classroomVideoSpinner" />
                        <span className="classroomVideoLoadingText">Loading video...</span>
                      </div>
                    </div>
                  )}

                  {/* Custom Sleek Video Controls Bar */}
                  <div
                    className={`customPlayerOverlay ${showControls || !isPlaying || isSpeedMenuOpen ? "visible" : "hidden"}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* Scrubber / Progress Bar */}
                    <div
                      className="customPlayerProgressContainer"
                      onClick={(e) => {
                        if (!videoRef.current || !duration) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                        const targetTime = ratio * duration;
                        videoRef.current.currentTime = targetTime;
                        setCurrentTime(targetTime);
                      }}
                    >
                      <div className="customPlayerProgressTrack">
                        {/* Buffered Buffer Bar */}
                        <div
                          className="customPlayerProgressBuffered"
                          style={{ width: `${duration > 0 ? (bufferedTime / duration) * 100 : 0}%` }}
                        />
                        {/* Played Progress Bar */}
                        <div
                          className="customPlayerProgressPlayed"
                          style={{ width: `${duration > 0 ? (currentTime / duration) * 100 : 0}%` }}
                        />
                        {/* Scrubber Thumb */}
                        <div
                          className="customPlayerProgressThumb"
                          style={{ left: `${duration > 0 ? (currentTime / duration) * 100 : 0}%` }}
                        />
                      </div>
                    </div>

                    {/* Bottom Controls Bar Row */}
                    <div className="customPlayerControlsRow">
                      {/* Left: Play/Pause, 10s Rewind, Volume & Time */}
                      <div className="customPlayerControlsLeft">
                        <button
                          type="button"
                          className="customPlayerBtn"
                          onClick={togglePlay}
                          aria-label={isPlaying ? "Pause" : "Play"}
                          title={isPlaying ? "Pause" : "Play"}
                        >
                          {isPlaying ? <Pause size={20} /> : <Play size={20} fill="currentColor" />}
                        </button>

                        <button
                          type="button"
                          className="customPlayerBtn"
                          onClick={() => skipTime(-10)}
                          aria-label="Rewind 10 seconds"
                          title="Rewind 10s"
                        >
                          <RotateCcw size={18} />
                        </button>

                        <div className="customPlayerVolumeWrapper">
                          <button
                            type="button"
                            className="customPlayerBtn"
                            onClick={toggleMute}
                            aria-label={isMuted || volume === 0 ? "Unmute" : "Mute"}
                            title={isMuted || volume === 0 ? "Unmute" : "Mute"}
                          >
                            {isMuted || volume === 0 ? <VolumeX size={20} /> : <Volume2 size={20} />}
                          </button>
                          <input
                            type="range"
                            min="0"
                            max="1"
                            step="0.05"
                            value={isMuted ? 0 : volume}
                            onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
                            className="customPlayerVolumeSlider"
                            aria-label="Volume slider"
                          />
                        </div>

                        <span className="customPlayerTime">
                          {formatVideoTime(currentTime)} / {formatVideoTime(duration)}
                        </span>
                      </div>

                      {/* Right: Playback Speed (2x, 1.5x, etc.) & Fullscreen */}
                      <div className="customPlayerControlsRight">
                        {/* Speed Menu Popover */}
                        <div className="customPlayerSpeedWrapper" ref={speedMenuRef}>
                          <button
                            type="button"
                            className="customPlayerSpeedBtn"
                            onClick={() => setIsSpeedMenuOpen(!isSpeedMenuOpen)}
                            aria-label="Playback speed"
                            title="Playback Speed"
                          >
                            <span>{playbackSpeed === 1 ? "1x" : `${playbackSpeed}x`}</span>
                          </button>

                          {isSpeedMenuOpen && (
                            <div className="customPlayerSpeedDropdown">
                              <div className="customPlayerSpeedHeader">Speed</div>
                              {SPEED_OPTIONS.map((speed) => (
                                <button
                                  key={speed}
                                  type="button"
                                  className={`customPlayerSpeedOption ${playbackSpeed === speed ? "active" : ""}`}
                                  onClick={() => handleSpeedChange(speed)}
                                >
                                  <span>{speed === 1 ? "Normal (1x)" : `${speed}x`}</span>
                                  {playbackSpeed === speed && <Check size={14} />}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          className="customPlayerBtn"
                          onClick={toggleFullscreen}
                          aria-label={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                          title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                        >
                          {isFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
                        </button>
                      </div>
                    </div>
                  </div>
                  {videoPlaybackError && (
                    <div className="classroomVideoErrorOverlay">
                      <p style={{ margin: "0 0 10px", fontSize: "14px", fontWeight: 600 }}>{videoErrorMessage}</p>
                      <div style={{ display: "flex", gap: "10px", justifyContent: "center", flexWrap: "wrap" }}>
                        <button
                          type="button"
                          onClick={async () => {
                            setVideoPlaybackError(false);
                            setIsVideoLoading(true);
                            pendingPlayRef.current = true;
                            startupTimerRef.current?.markPlayTap();
                            if (activeLesson?.id) {
                              invalidateLessonStreamSession(activeLesson.id);
                            }
                            try {
                              const supabase = createClient();
                              const { data: { session } } = await supabase.auth.getSession();
                              if (session?.access_token) {
                                setAuthToken(session.access_token);
                              }
                            } catch {}
                            setPlaybackRetryNonce((n) => n + 1);
                          }}
                          className="retryVideoBtn"
                        >
                          <RefreshCw size={14} style={{ display: "inline-block", marginRight: "6px" }} />
                          Retry Playback
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  {isVideoLoading && !videoPlaybackError && (
                    <div className="classroomVideoLoadingOverlay" style={{ zIndex: 11 }} aria-label="Loading video stream">
                      <div className="classroomVideoSpinnerWrapper">
                        <div className="classroomVideoSpinner" />
                        <span className="classroomVideoLoadingText">Loading video...</span>
                      </div>
                    </div>
                  )}
                  <iframe
                    key={activeLesson.id || activeLesson.videoUrl}
                    id="classroom-video-player"
                    src={
                      (useDrivePlayer || resolvedVideo.type === "drive")
                        ? (activeLesson.videoUrl && (activeLesson.videoUrl.includes("drive.google.com") || activeLesson.videoUrl.includes("drive/"))
                            ? `https://drive.google.com/file/d/${extractGoogleDriveId(activeLesson.videoUrl)}/preview`
                            : (resolvedVideo.fallbackUrl || resolvedVideo.embedUrl))
                        : resolvedVideo.embedUrl
                    }
                    title={activeLesson.title}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    allowFullScreen
                    onLoad={() => setIsVideoLoading(false)}
                    style={{ width: "100%", height: "100%", border: "none" }}
                  />
                  {/* Google Drive Popout blocker: intercepts clicks to the external 'Open in new window' button to prevent downloads */}
                  {(resolvedVideo.type === "drive" || useDrivePlayer) && (
                    <div
                      className="classroomIframePopoutBlocker"
                      title="PractQ Protected Video"
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                      }}
                      onContextMenu={(e) => e.preventDefault()}
                    />
                  )}
                </>
              )
            ) : (
              <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", color: "#94a3b8" }}>
                <span>Select a lesson to begin</span>
              </div>
            )}

            {/* Timestamp Jump Toast Notification */}
            {activeTimestampBanner && (
              <div style={{
                position: "absolute",
                top: "16px",
                right: "16px",
                background: "rgba(2, 21, 38, 0.95)",
                border: "1px solid #38d399",
                borderRadius: "8px",
                padding: "8px 14px",
                color: "#2563eb",
                fontSize: "13px",
                fontWeight: 700,
                display: "flex",
                alignItems: "center",
                gap: "8px",
                boxShadow: "0 8px 24px rgba(0,0,0,0.5)",
                animation: "fadeIn 0.2s ease",
              }}>
                <Sparkles size={16} /> {activeTimestampBanner}
              </div>
            )}
          </div>

          {/* Lesson Header Row */}
          <div className="lessonHeaderRow">
            <div className="lessonHeaderInfo">
              <h2>
                {activeLesson?.title || course.title}
              </h2>
              <span className="lessonHeaderMeta">
                {activeLesson ? `Duration: ${activeLesson.duration}` : "0 Lectures Uploaded Yet"} • Instructor: {course.instructor.name}
              </span>
            </div>
          </div>

          {/* ── COURSE ACTIVITY TABS (Unified Mobile & Desktop Activity Tabs) ── */}
          <div className="classroomTabsWrapper">
            <div className="classroomTabsCapsule" role="tablist">
              {[
                { id: "syllabus", label: "Syllabus", icon: ListVideo, mobileOnly: true },
                { id: "overview", label: "Overview", icon: BrainCircuit },
                { id: "resources", label: "Resources", icon: FolderDown },
              ].map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setActiveTab(tab.id as TabType)}
                    className={`classroomTabBtn ${isActive ? "active" : ""} ${tab.mobileOnly ? "mobileOnlyTab" : ""}`}
                  >
                    <Icon size={16} /> {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tab Content Area */}
          <div style={{ flexGrow: 1 }}>
            {/* 1. Overview Tab */}
            {activeTab === "overview" && (
              <div className="tabContentFadeIn">
                <h3 style={{ fontSize: "19px", fontWeight: 800, color: "#0f172a", marginBottom: "12px" }}>
                  About this Course & Current Module
                </h3>
                <p style={{ color: "#334155", lineHeight: "1.65", fontSize: "15px", marginBottom: "20px" }}>
                  {course.description || `Learn ${course.title} with hands-on video lectures and practical exercises.`}
                </p>

                {course.skillsGained && course.skillsGained.length > 0 && (
                  <>
                    <h4 style={{ fontSize: "16px", fontWeight: 700, color: "#2563eb", marginBottom: "10px" }}>
                      What You Will Master:
                    </h4>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "10px", marginBottom: "24px" }}>
                      {course.skillsGained.map((skill) => (
                        <div key={skill} style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "14px", color: "#1e293b", fontWeight: 500 }}>
                          <CheckCircle2 size={16} color="#2563eb" /> {skill}
                        </div>
                      ))}
                    </div>
                  </>
                )}

                <div style={{
                  background: "#f8fafc",
                  border: "1px solid #e2e8f0",
                  borderRadius: "14px",
                  padding: "18px",
                  display: "flex",
                  gap: "16px",
                  alignItems: "center",
                  boxShadow: "0 2px 8px rgba(15, 23, 42, 0.04)"
                }}>
                  <div style={{ position: "relative", width: "52px", height: "52px", borderRadius: "50%", overflow: "hidden", flexShrink: 0, border: "2px solid #bfdbfe" }}>
                    <Image src={course.instructor.avatar} alt={course.instructor.name} fill style={{ objectFit: "cover" }} />
                  </div>
                  <div>
                    <h5 style={{ fontSize: "15px", fontWeight: 700, margin: "0 0 4px", color: "#0f172a" }}>
                      Taught by {course.instructor.name}
                    </h5>
                    <p style={{ fontSize: "13px", color: "#475569", margin: 0 }}>
                      {course.instructor.title} — {course.instructor.bio}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {activeTab === "resources" && (
              !isEnrolled ? (
                <div className="classroomToolLockedBanner">
                  <div className="classroomToolLockedIconWrapper" style={{ background: "rgba(16, 185, 129, 0.1)", border: "1px solid rgba(16, 185, 129, 0.2)" }}>
                    <FolderDown size={28} color="#059669" />
                  </div>
                  <h3 className="classroomToolLockedHeading">Course Resources & Downloads Locked</h3>
                  <p className="classroomToolLockedDesc">
                    Official slides, source code repositories, and supplementary assets are reserved for enrolled students in <strong>{course.title}</strong>.
                  </p>
                  <button onClick={handleEnroll} className="classroomToolLockedBtn" style={{ background: "linear-gradient(135deg, #059669, #047857)", boxShadow: "0 4px 14px rgba(5, 150, 105, 0.35)" }}>
                    <GraduationCap size={18} />
                    {isPaidCourse
                      ? payStatus === "pending"
                        ? "Payment Pending Approval"
                        : `Pay ₹${coursePrice} to Download Resources`
                      : "Enroll to Download Resources"}
                  </button>
                </div>
              ) : (
                <div className="tabContentFadeIn">
                  {!course.resources || course.resources.length === 0 ? (
                    <div style={{
                      background: "#ffffff",
                      border: "1px solid #e2e8f0",
                      borderRadius: "16px",
                      padding: "36px 24px",
                      textAlign: "center",
                      color: "#475569"
                    }}>
                      <FolderDown size={36} color="#60a5fa" style={{ margin: "0 auto 12px" }} />
                      <h4 style={{ fontSize: "16px", fontWeight: 700, color: "#0f172a", margin: "0 0 6px" }}>
                        No Resources Added Yet
                      </h4>
                      <p style={{ fontSize: "13.5px", color: "#64748b", margin: 0 }}>
                        Slides, source code, and downloadable notes will appear here once shared by your instructor.
                      </p>
                    </div>
                  ) : (
                  <div style={{ display: "grid", gap: "10px" }}>
                    {course.resources.map((res) => (
                      <div
                        key={res.id}
                        style={{
                          background: "#ffffff",
                          border: "1px solid #e2e8f0",
                          borderRadius: "14px",
                          padding: "16px 20px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          flexWrap: "wrap",
                          gap: "16px",
                          boxShadow: "0 2px 8px rgba(15, 23, 42, 0.04)",
                          transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
                          <div style={{
                            width: "42px",
                            height: "42px",
                            borderRadius: "10px",
                            background: "#eff6ff",
                            border: "1px solid #bfdbfe",
                            display: "grid",
                            placeItems: "center",
                            flexShrink: 0,
                          }}>
                            {res.fileType === "github" ? <Code2 size={20} color="#2563eb" /> : <FolderDown size={20} color="#2563eb" />}
                          </div>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: "14.5px", color: "#0f172a", marginBottom: "3px" }}>
                              {res.title}
                            </div>
                            <div style={{ fontSize: "12.5px", color: "#475569" }}>
                              {res.description} {res.fileSize && <span style={{ color: "#64748b" }}> • {res.fileSize}</span>}
                            </div>
                          </div>
                        </div>

                        <a
                          href={res.downloadUrl}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            background: "#eff6ff",
                            color: "#1d4ed8",
                            border: "1px solid #bfdbfe",
                            borderRadius: "8px",
                            padding: "8px 16px",
                            fontSize: "12.5px",
                            fontWeight: 700,
                            textDecoration: "none",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "6px",
                            whiteSpace: "nowrap",
                            flexShrink: 0,
                            transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
                          }}
                        >
                          Access Resource <ExternalLink size={13} />
                        </a>
                      </div>
                    ))}
                  </div>
                  )}
                </div>
              )
            )}

            {/* 5. Discussions Tab */}
            {activeTab === "discussions" && (
              <div>
                <h3 style={{ fontSize: "18px", fontWeight: 700, color: "#0f172a", marginBottom: "14px" }}>
                  Classroom Q&A Community
                </h3>
                <div style={{
                  background: "#f8fafc",
                  border: "1px solid #e2e8f0",
                  borderRadius: "14px",
                  padding: "16px",
                  marginBottom: "20px",
                }}>
                  <input
                    type="text"
                    placeholder="Ask a question about this lecture or assignment..."
                    style={{
                      width: "100%",
                      background: "rgba(2, 21, 38, 0.8)",
                      border: "1px solid rgba(37, 99, 235, 0.3)",
                      borderRadius: "8px",
                      padding: "10px 14px",
                      color: "#fff",
                      fontSize: "14px",
                      outline: "none",
                      marginBottom: "10px",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => showToast("Question posted to classroom thread!", "success")}
                    style={{
                      background: "linear-gradient(135deg, #38d399, #00c78c)",
                      border: "none",
                      borderRadius: "8px",
                      color: "#021526",
                      fontWeight: 700,
                      fontSize: "13px",
                      padding: "8px 16px",
                      cursor: "pointer",
                    }}
                  >
                    Post Question
                  </button>
                </div>

                <div style={{ display: "grid", gap: "12px" }}>
                  <div style={{ background: "rgba(255, 255, 255, 0.03)", border: "1px solid rgba(255, 255, 255, 0.08)", borderRadius: "10px", padding: "14px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                      <strong style={{ fontSize: "14px", color: "#2563eb" }}>Karthik S.</strong>
                      <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)" }}>2 hours ago</span>
                    </div>
                    <p style={{ margin: "0 0 6px", fontSize: "13px", color: "rgba(255,255,255,0.85)" }}>
                      How do I handle Supabase session refresh in Vercel Edge middleware without timeout?
                    </p>
                    <div style={{ fontSize: "12px", color: "#93c5fd" }}>
                      ★ Answered by Instructor Alex: <em>&quot;Use AbortSignal.timeout(3000) inside global fetch so it fails gracefully.&quot;</em>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 6. Certificate Tab */}
            {activeTab === "certificate" && (
              <div className="tabContentFadeIn" style={{
                background: "#ffffff",
                border: "1px solid #bfdbfe",
                borderRadius: "20px",
                padding: "40px 24px",
                textAlign: "center",
                boxShadow: "0 4px 20px rgba(15, 23, 42, 0.05)"
              }}>
                <Award size={56} color="#2563eb" style={{ margin: "0 auto 16px" }} />
                <h3 style={{ fontSize: "24px", fontWeight: 800, color: "#0f172a", marginBottom: "8px" }}>
                  Official Course Certificate of Completion
                </h3>
                <p style={{ color: "#475569", maxWidth: "520px", margin: "0 auto 24px", fontSize: "14.5px", lineHeight: "1.6" }}>
                  Complete 100% of the lessons and submit all course assignments to unlock your verifiable, shareable digital credential.
                </p>

                <div style={{
                  maxWidth: "400px",
                  margin: "0 auto 24px",
                  background: "#f8fafc",
                  borderRadius: "12px",
                  padding: "16px",
                  border: "1px solid #e2e8f0",
                }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13.5px", marginBottom: "8px", color: "#0f172a" }}>
                    <span>Curriculum Completion:</span>
                    <strong style={{ color: "#2563eb", fontWeight: 800 }}>{progressPercent}%</strong>
                  </div>
                  <div style={{ width: "100%", height: "8px", background: "#e2e8f0", borderRadius: "99px", overflow: "hidden" }}>
                    <div style={{ width: `${progressPercent}%`, height: "100%", background: "#2563eb" }} />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (progressPercent < 100) {
                      showToast(`You have completed ${progressPercent}%. Finish remaining modules to unlock certificate.`, "error");
                    } else {
                      showToast("Certificate downloaded successfully!", "success");
                    }
                  }}
                  style={{
                    background: progressPercent >= 100 ? "linear-gradient(135deg, #2563eb, #1d4ed8)" : "#f1f5f9",
                    color: progressPercent >= 100 ? "#ffffff" : "#64748b",
                    border: progressPercent >= 100 ? "none" : "1px solid #cbd5e1",
                    borderRadius: "10px",
                    fontWeight: 800,
                    fontSize: "14px",
                    padding: "12px 24px",
                    cursor: progressPercent >= 100 ? "pointer" : "not-allowed",
                    boxShadow: progressPercent >= 100 ? "0 4px 20px rgba(37, 99, 235, 0.35)" : "none",
                    transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)"
                  }}
                >
                  {progressPercent >= 100 ? "Download Verifiable PDF" : "Locked (Complete 100% to Unlock)"}
                </button>
              </div>
            )}

            {/* 7. Syllabus Tab (Website Theme-Matched Course Playlist) */}
            {activeTab === "syllabus" && (
              <div className="tabContentFadeIn" style={{
                background: "#ffffff",
                border: "1px solid #e2e8f0",
                borderRadius: "16px",
                overflow: "hidden",
                boxShadow: "0 4px 20px rgba(15, 23, 42, 0.04)",
              }}>
                {/* Header Bar: Only Completion Progress Bar */}
                <div style={{
                  padding: "12px 18px",
                  background: "#f8fafc",
                  borderBottom: "1px solid #e2e8f0",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "14px",
                }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", fontWeight: 700, color: "#334155" }}>
                    <span>Course Progress:</span>
                    <span style={{ color: "#2563eb", fontWeight: 800 }}>{progressPercent}%</span>
                    <span style={{ fontSize: "11.5px", color: "#64748b", fontWeight: 500 }}>
                      ({completedLessonIds.length}/{totalLessonsCount} completed)
                    </span>
                  </div>

                  <div style={{ flex: 1, maxWidth: "240px", height: "7px", background: "#e2e8f0", borderRadius: "999px", overflow: "hidden" }}>
                    <div style={{ width: `${progressPercent}%`, height: "100%", background: "#2563eb", borderRadius: "999px", transition: "width 0.3s ease" }} />
                  </div>
                </div>

                {/* Modules & Continuous Lesson Playlist */}
                <div>
                  {(!course.modules || course.modules.length === 0 || totalLessonsCount === 0) ? (
                    <div style={{ padding: "36px 20px", textAlign: "center", color: "#475569" }}>
                      <ListVideo size={32} color="#60a5fa" style={{ margin: "0 auto 10px" }} />
                      <h4 style={{ fontSize: "15px", fontWeight: 700, color: "#0f172a", margin: "0 0 6px" }}>
                        No Lectures Published Yet
                      </h4>
                      <p style={{ fontSize: "13px", color: "#64748b", margin: 0 }}>
                        The instructor is preparing video lectures for this course. Check back soon!
                      </p>
                    </div>
                  ) : course.modules.map((mod, modIdx) => {
                    const completedInMod = mod.lessons.filter((l) => completedLessonIds.includes(l.id)).length;

                    return (
                      <div key={mod.id}>
                        {/* Module Section Header */}
                        <div style={{
                          padding: "10px 16px",
                          background: "#f1f5f9",
                          borderBottom: "1px solid #e2e8f0",
                          borderTop: modIdx > 0 ? "1px solid #e2e8f0" : "none",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "8px",
                        }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flex: 1 }}>
                            <span style={{
                              fontSize: "11px",
                              fontWeight: 800,
                              textTransform: "uppercase",
                              letterSpacing: "0.06em",
                              background: "#2563eb",
                              color: "#ffffff",
                              padding: "2px 7px",
                              borderRadius: "4px",
                              flexShrink: 0,
                            }}>
                              Module {modIdx + 1}
                            </span>
                            <span style={{ fontSize: "13px", fontWeight: 700, color: "#0f172a", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {mod.title}
                            </span>
                          </div>
                          <span style={{ fontSize: "11.5px", color: "#64748b", fontWeight: 600, flexShrink: 0 }}>
                            {completedInMod}/{mod.lessons.length} done
                          </span>
                        </div>

                        {/* Continuous Lessons List */}
                        <div>
                          {mod.lessons.map((lesson) => {
                            const isCurrent = activeLesson?.id === lesson.id;
                            const isDone = completedLessonIds.includes(lesson.id);

                            return (
                              <div
                                key={lesson.id}
                                onClick={() => {
                                  setActiveLesson(lesson);
                                  setVideoPlaybackError(false);
                                  setUseDrivePlayer(false);
                                  if (typeof window !== "undefined" && window.innerWidth <= 1024) {
                                    window.scrollTo({ top: 0, behavior: "smooth" });
                                  }
                                }}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  padding: "0 14px",
                                  height: "48px",
                                  boxSizing: "border-box",
                                  background: isCurrent ? "#eff6ff" : "#ffffff",
                                  borderLeft: isCurrent ? "3.5px solid #2563eb" : "3.5px solid transparent",
                                  borderBottom: "1px solid #f1f5f9",
                                  cursor: "pointer",
                                  transition: "background 0.15s ease",
                                  gap: "10px",
                                }}
                                className="syllabusLessonItem"
                                title={lesson.title}
                              >
                                {/* Left icon / play indicator */}
                                <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flex: 1, overflow: "hidden" }}>
                                  <span
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!isEnrolled) {
                                        handleEnroll();
                                        return;
                                      }
                                      handleToggleLesson(lesson.id);
                                    }}
                                    title={!isEnrolled && (isPaidCourse || !lesson.is_free_preview) ? "Enroll to unlock" : isDone ? "Mark as incomplete" : "Mark as completed"}
                                    style={{
                                      cursor: "pointer",
                                      display: "grid",
                                      placeItems: "center",
                                      flexShrink: 0,
                                      width: "22px",
                                      height: "22px",
                                    }}
                                  >
                                    {!isEnrolled && (isPaidCourse || !lesson.is_free_preview) ? (
                                      <Lock size={15} color="#94a3b8" />
                                    ) : isDone ? (
                                      <CheckCircle2 size={18} color="#10b981" />
                                    ) : isCurrent ? (
                                      <div style={{
                                        width: "22px",
                                        height: "22px",
                                        borderRadius: "50%",
                                        background: "rgba(37, 99, 235, 0.15)",
                                        display: "grid",
                                        placeItems: "center",
                                      }}>
                                        <Play size={10} fill="#2563eb" color="#2563eb" />
                                      </div>
                                    ) : (
                                      <Circle size={16} color="#94a3b8" />
                                    )}
                                  </span>

                                  {/* Title (Single line with ellipsis) */}
                                  <span
                                    style={{
                                      fontSize: "13.5px",
                                      color: isCurrent ? "#1d4ed8" : "#1e293b",
                                      fontWeight: isCurrent ? 700 : 500,
                                      whiteSpace: "nowrap",
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      flex: 1,
                                      minWidth: 0,
                                    }}
                                  >
                                    {lesson.title}
                                  </span>
                                </div>

                                {/* Right: Duration Badge (Always visible on mobile) */}
                                <div style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: "6px",
                                  flexShrink: 0,
                                }}>
                                  {!isPaidCourse && lesson.is_free_preview && (
                                    <span style={{ fontSize: "10px", fontWeight: 700, color: "#059669", background: "rgba(16, 185, 129, 0.12)", border: "1px solid rgba(16, 185, 129, 0.3)", padding: "1px 5px", borderRadius: "4px" }}>
                                      FREE
                                    </span>
                                  )}
                                  <div style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "4px",
                                    background: isCurrent ? "rgba(37, 99, 235, 0.12)" : "#f1f5f9",
                                    padding: "3px 8px",
                                    borderRadius: "6px",
                                  }}>
                                    <Clock size={11} color={isCurrent ? "#2563eb" : "#64748b"} />
                                    <span style={{
                                      fontSize: "11.5px",
                                      color: isCurrent ? "#2563eb" : "#475569",
                                      fontWeight: isCurrent ? 700 : 600,
                                      whiteSpace: "nowrap",
                                    }}>
                                      {lesson.duration}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Desktop Sticky Sidebar (Dedicated Course Syllabus Playlist) */}
        <aside className="classroomSidebarColumn">
          <div className="sidebarSyllabusHeader">
            <div style={{ display: "flex", alignItems: "center", gap: "9px" }}>
              <div style={{
                width: "28px",
                height: "28px",
                borderRadius: "8px",
                background: "#eff6ff",
                display: "grid",
                placeItems: "center",
                color: "#2563eb",
                border: "1px solid #bfdbfe"
              }}>
                <FileCheck2 size={15} />
              </div>
              <div>
                <h3 style={{ fontSize: "14px", fontWeight: 800, color: "#0f172a", margin: 0, letterSpacing: "-0.01em" }}>
                  Course Syllabus
                </h3>
                <span style={{ fontSize: "11px", color: "#64748b" }}>
                  {course.modules?.length || 0} Modules • {completedLessonIds.length} Completed
                </span>
              </div>
            </div>
          </div>

          {/* Dedicated Course Curriculum Playlist */}
          {renderCurriculumList()}
        </aside>
      </div>

      {upiModalOpen && course && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9999,
            background: "rgba(15, 23, 42, 0.72)",
            backdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
          onClick={() => setUpiModalOpen(false)}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "440px",
              background: "#ffffff",
              borderRadius: "20px",
              border: "1px solid #cbd5e1",
              boxShadow: "0 24px 60px rgba(15, 23, 42, 0.25)",
              padding: "24px",
              color: "#0f172a",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", marginBottom: "14px" }}>
              <div>
                <span style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.05em", color: "#2563eb", textTransform: "uppercase" }}>
                  Secure Course Checkout
                </span>
                <h3 style={{ fontSize: "19px", fontWeight: 800, margin: "3px 0 0", color: "#0f172a" }}>
                  {course.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setUpiModalOpen(false)}
                style={{ background: "#f1f5f9", border: "none", borderRadius: "8px", width: "32px", height: "32px", cursor: "pointer", fontWeight: 700, color: "#475569" }}
              >
                ×
              </button>
            </div>

            {payStatus === "pending" && paymentStatusData?.request ? (
              <div
                style={{
                  background: "linear-gradient(180deg, #f0fdf4 0%, #eff6ff 100%)",
                  border: "1px solid #bbf7d0",
                  borderRadius: "16px",
                  padding: "22px 18px",
                  textAlign: "center",
                }}
              >
                <div
                  style={{
                    width: "48px",
                    height: "48px",
                    borderRadius: "50%",
                    background: "#dcfce7",
                    border: "1px solid #86efac",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    margin: "0 auto 12px",
                  }}
                >
                  <CheckCircle2 size={24} color="#16a34a" />
                </div>
                <div style={{ fontSize: "17px", fontWeight: 800, color: "#0f172a", marginBottom: "6px" }}>
                  Thanks for Your Payment!
                </div>
                <p style={{ fontSize: "13.5px", color: "#334155", margin: "0 0 12px", lineHeight: "1.55" }}>
                  We&apos;ve received your payment request and our team will verify and approve your course access shortly.
                </p>
                <div
                  style={{
                    display: "inline-block",
                    padding: "6px 12px",
                    borderRadius: "999px",
                    background: "#ffffff",
                    border: "1px solid #cbd5e1",
                    fontSize: "12px",
                    color: "#1e293b",
                    marginBottom: "16px",
                  }}
                >
                  UTR: <strong>{paymentStatusData.request.utr_number}</strong> &bull;{" "}
                  <strong>₹{Number(paymentStatusData.request.amount).toLocaleString("en-IN")}</strong>
                </div>
                <div>
                  <button
                    type="button"
                    onClick={handleRefreshPaymentStatus}
                    disabled={checkingPaymentStatus}
                    style={{
                      padding: "10px 20px",
                      borderRadius: "10px",
                      border: "none",
                      background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
                      color: "#ffffff",
                      fontWeight: 700,
                      fontSize: "13px",
                      cursor: "pointer",
                      boxShadow: "0 4px 12px rgba(37, 99, 235, 0.25)",
                    }}
                  >
                    {checkingPaymentStatus ? "Checking Status..." : "Refresh Approval Status"}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {payStatus === "rejected" && paymentStatusData?.request && (
                  <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "10px", padding: "10px 12px", marginBottom: "14px", fontSize: "12.5px", color: "#991b1b" }}>
                    <strong>Previous UTR Rejected:</strong> {paymentStatusData.request.rejection_reason || "Please verify your UTR and submit again."}
                  </div>
                )}

                <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: "14px", padding: "16px", textAlign: "center", marginBottom: "16px" }}>
                  <div style={{ fontSize: "13px", color: "#475569", marginBottom: "6px" }}>
                    Pay Exact Amount via Any UPI App
                  </div>
                  <div style={{ fontSize: "26px", fontWeight: 900, color: "#0f172a", marginBottom: "12px" }}>
                    ₹{(paymentInfo?.price ?? coursePrice).toLocaleString("en-IN")}
                  </div>

                  {paymentInfo?.upi_configured && paymentInfo.upi_id ? (
                    (() => {
                      const amt = paymentInfo.price ?? coursePrice;
                      const upiUri = `upi://pay?pa=${encodeURIComponent(paymentInfo.upi_id)}&pn=${encodeURIComponent(paymentInfo.upi_name || "PractQ Education")}&am=${encodeURIComponent(String(amt))}&cu=INR&tn=${encodeURIComponent(`Course ${course.id.slice(-6)}`)}`;
                      return (
                        <>
                          <div style={{ display: "inline-block", padding: "10px", background: "#ffffff", borderRadius: "12px", border: "1px solid #e2e8f0", marginBottom: "10px" }}>
                            <QRCodeSVG value={upiUri} size={164} />
                          </div>
                          <div style={{ fontSize: "12.5px", color: "#334155", marginBottom: "10px", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", flexWrap: "wrap" }}>
                            <span>UPI ID: <strong>{paymentInfo.upi_id}</strong></span>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(paymentInfo.upi_id);
                                showToast("UPI ID copied!", "success");
                              }}
                              style={{ padding: "3px 8px", borderRadius: "6px", border: "1px solid #cbd5e1", background: "#ffffff", fontSize: "11px", fontWeight: 700, cursor: "pointer" }}
                            >
                              Copy
                            </button>
                          </div>
                          <a
                            href={upiUri}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "6px",
                              padding: "8px 16px",
                              borderRadius: "8px",
                              background: "#eff6ff",
                              border: "1px solid #bfdbfe",
                              color: "#1d4ed8",
                              fontSize: "12.5px",
                              fontWeight: 700,
                              textDecoration: "none",
                            }}
                          >
                            Open GPay / PhonePe / Paytm
                          </a>
                        </>
                      );
                    })()
                  ) : (
                    <div style={{ padding: "14px", fontSize: "13px", color: "#b45309", background: "#fffbeb", borderRadius: "10px" }}>
                      Payment UPI ID is being finalized by the instructor. Please check back shortly.
                    </div>
                  )}
                </div>

                {paymentInfo?.upi_configured && (
                  <form onSubmit={handleUtrSubmit}>
                    <label style={{ display: "block", fontSize: "12.5px", fontWeight: 700, color: "#334155", marginBottom: "6px" }}>
                      Enter 12-Digit UPI UTR / Reference Number *
                    </label>
                    <input
                      type="text"
                      value={utrInput}
                      onChange={(e) => setUtrInput(e.target.value)}
                      placeholder="e.g. 431298451209"
                      required
                      style={{
                        width: "100%",
                        padding: "11px 12px",
                        borderRadius: "10px",
                        border: "1px solid #cbd5e1",
                        fontSize: "14px",
                        marginBottom: "12px",
                        boxSizing: "border-box",
                      }}
                    />
                    <button
                      type="submit"
                      disabled={submittingUtr}
                      style={{
                        width: "100%",
                        padding: "12px",
                        borderRadius: "10px",
                        border: "none",
                        background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
                        color: "#ffffff",
                        fontWeight: 700,
                        fontSize: "14px",
                        cursor: "pointer",
                      }}
                    >
                      {submittingUtr ? "Submitting UTR..." : "Submit UTR for Verification"}
                    </button>
                  </form>
                )}
              </>
            )}

            {/* Support Contact Footer (Call / WhatsApp) */}
            <div
              style={{
                marginTop: "16px",
                paddingTop: "14px",
                borderTop: "1px solid #e2e8f0",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "8px",
                textAlign: "center",
              }}
            >
              <span style={{ fontSize: "12px", color: "#475569", fontWeight: 500 }}>
                Facing any issue? Call or WhatsApp us for quick help:
              </span>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center" }}>
                <a
                  href={`https://wa.me/919225170576?text=${encodeURIComponent(
                    `Hi, I need help with payment/enrollment for "${course.title}"${paymentStatusData?.request?.utr_number ? ` (UTR: ${paymentStatusData.request.utr_number})` : ""}.`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "6px 12px",
                    borderRadius: "8px",
                    background: "#ecfdf5",
                    border: "1px solid #a7f3d0",
                    color: "#047857",
                    fontSize: "12px",
                    fontWeight: 700,
                    textDecoration: "none",
                  }}
                >
                  WhatsApp: +91 9225170576
                </a>
                <a
                  href="tel:+919225170576"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "6px 12px",
                    borderRadius: "8px",
                    background: "#eff6ff",
                    border: "1px solid #bfdbfe",
                    color: "#1d4ed8",
                    fontSize: "12px",
                    fontWeight: 700,
                    textDecoration: "none",
                  }}
                >
                  Call: 9225170576
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {authOpen && (
        <AuthModal
          key={authMode}
          open={authOpen}
          initialMode={authMode}
          onClose={() => setAuthOpen(false)}
        />
      )}
    </div>
  );
}

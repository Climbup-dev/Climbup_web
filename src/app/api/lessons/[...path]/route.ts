import { NextRequest, NextResponse } from "next/server";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  return handleLessonProxy(request, await params);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  return handleLessonProxy(request, await params);
}

export async function HEAD(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  return handleLessonProxy(request, await params);
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Climbup-Player, Range",
    },
  });
}

async function handleLessonProxy(
  request: NextRequest,
  params: { path: string[] }
) {
  const backendBase =
    process.env.RAG_SERVER_INTERNAL_URL ||
    process.env.NEXT_PUBLIC_RAG_SERVER_URL ||
    process.env.NEXT_PUBLIC_PYTHON_BACKEND_URL;

  if (!backendBase) {
    return NextResponse.json(
      {
        status: "error",
        detail: "Backend server URL not configured. Please set RAG_SERVER_INTERNAL_URL in Vercel settings.",
      },
      { status: 503 }
    );
  }

  const cleanBackend = backendBase.replace(/\/+$/, "");
  const subPath = (params.path || []).join("/");
  const urlObj = new URL(request.url);
  const targetUrl = `${cleanBackend}/api/lessons/${subPath}${urlObj.search}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);
  const onClientAbort = () => controller.abort();
  request.signal.addEventListener("abort", onClientAbort, { once: true });

  try {
    const method = request.method;
    const headers = new Headers();
    request.headers.forEach((value, key) => {
      if (!["host", "connection", "content-length"].includes(key.toLowerCase())) {
        headers.set(key, value);
      }
    });

    const init: RequestInit = {
      method,
      headers,
      cache: "no-store",
      signal: controller.signal,
    };

    if (method !== "GET" && method !== "HEAD") {
      const bodyText = await request.text();
      if (bodyText) {
        init.body = bodyText;
      }
    }

    const backendRes = await fetch(targetUrl, init);

    // Forward response headers including Content-Length (when unencoded), Content-Range, Accept-Ranges, Retry-After
    const hasContentEncoding = backendRes.headers.has("content-encoding");
    const resHeaders = new Headers();
    backendRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "content-encoding" || lower === "transfer-encoding") return;
      if (lower === "content-length" && hasContentEncoding) return;
      resHeaders.set(key, value);
    });
    resHeaders.set("Access-Control-Allow-Origin", "*");
    resHeaders.set(
      "Access-Control-Expose-Headers",
      "Content-Range, Content-Length, Accept-Ranges, Retry-After"
    );

    return new NextResponse(backendRes.body, {
      status: backendRes.status,
      headers: resHeaders,
    });
  } catch (error: any) {
    if (error?.name === "AbortError" && request.signal.aborted) {
      return new NextResponse(null, { status: 499 });
    }
    console.error("[Lesson Proxy Error]:", error?.message || "Connection error");
    return NextResponse.json(
      {
        status: "error",
        detail: `Backend video/lesson service is starting up: ${error?.message || "Connection refused"}. Please retry in 10 seconds.`,
      },
      { status: 503 }
    );
  } finally {
    clearTimeout(timeoutId);
    request.signal.removeEventListener("abort", onClientAbort);
  }
}


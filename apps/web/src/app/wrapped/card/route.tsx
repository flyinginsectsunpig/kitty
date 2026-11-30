import { ImageResponse } from "next/og";
import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { cardLimiter, declaredTooBig, limiterKey, MAX_BODY_BYTES, parseCard } from "@/lib/wrapped-card";

const allow = cardLimiter();
const noStore = { "Cache-Control": "no-store" };

/**
 * Kitty Wrapped's share card (phase 6c): a 1080×1350 PNG of what it's sent: a title, the dates and up to three facts.
 * It holds no group data and needs no session (the Android app uses it too); it only draws what it's given, within
 * tight caps, at most 30 a minute per caller.
 */
export async function POST(request: NextRequest) {
  if (!allow(limiterKey(clientIp(request.headers, process.env.TRUST_PROXY_HEADERS === "true")), Date.now())) {
    return NextResponse.json({ code: "rate_limited" }, { status: 429, headers: noStore });
  }
  if (declaredTooBig(request.headers.get("content-length"))) {
    return NextResponse.json({ code: "validation_failed" }, { status: 400, headers: noStore });
  }
  const raw = await request.text();
  let card = null;
  if (new TextEncoder().encode(raw).length <= MAX_BODY_BYTES) {
    try {
      card = parseCard(JSON.parse(raw));
    } catch {
      card = null;
    }
  }
  if (!card) return NextResponse.json({ code: "validation_failed" }, { status: 400, headers: noStore });

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "96px 88px",
          color: "#ffffff",
          backgroundImage: "linear-gradient(160deg, #f97316 0%, #ea580c 55%, #9a3412 100%)",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ fontSize: 40, fontWeight: 700, letterSpacing: 6, opacity: 0.85 }}>KITTY WRAPPED</div>
          <div style={{ fontSize: 84, fontWeight: 800, lineHeight: 1.05 }}>{card.title}</div>
          <div style={{ fontSize: 40, opacity: 0.9 }}>{card.dates}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 36 }}>
          {card.facts.map((fact, i) => (
            <div
              key={i}
              style={{ display: "flex", fontSize: 46, lineHeight: 1.25, padding: "28px 36px", borderRadius: 32, backgroundColor: "rgba(255,255,255,0.16)" }}
            >
              {fact}
            </div>
          ))}
        </div>
        <div style={{ fontSize: 34, opacity: 0.85 }}>Made with Kitty</div>
      </div>
    ),
    { width: 1080, height: 1350, headers: noStore },
  );
}

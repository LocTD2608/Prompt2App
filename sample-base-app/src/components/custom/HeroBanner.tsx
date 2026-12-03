import React from "react";
import { BRANDING } from "../../config/branding";

export function HeroBanner() {
  return (
    <section
      style={{
        background: `linear-gradient(135deg, ${BRANDING.primaryColor}22 0%, #0f172a 60%, ${BRANDING.accentColor}22 100%)`,
        borderBottom: "1px solid #1e293b",
        padding: "56px 24px",
      }}
    >
      <div style={{ maxWidth: 1040, margin: "0 auto" }}>
        <span
          style={{
            display: "inline-block",
            padding: "4px 12px",
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: "0.06em",
            backgroundColor: `${BRANDING.primaryColor}33`,
            color: BRANDING.accentColor,
            border: `1px solid ${BRANDING.primaryColor}66`,
          }}
        >
          {BRANDING.heroBadge}
        </span>

        <h1
          style={{
            fontSize: "clamp(2rem, 4vw, 3rem)",
            lineHeight: 1.15,
            fontWeight: 800,
            margin: "18px 0 12px",
            color: "#f8fafc",
          }}
        >
          {BRANDING.heroTitle}
        </h1>

        <p
          style={{
            fontSize: 17,
            lineHeight: 1.6,
            color: "#cbd5e1",
            maxWidth: 720,
            margin: "0 0 28px",
          }}
        >
          {BRANDING.heroSubtitle}
        </p>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
          <button
            type="button"
            style={{
              backgroundColor: BRANDING.primaryColor,
              color: "#ffffff",
              border: "none",
              borderRadius: 10,
              padding: "12px 22px",
              fontSize: 15,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {BRANDING.ctaLabel}
          </button>
          <span style={{ fontSize: 14, color: "#94a3b8" }}>
            Liên hệ: <strong style={{ color: "#e2e8f0" }}>{BRANDING.supportEmail}</strong>
          </span>
        </div>
      </div>
    </section>
  );
}

import React from "react";
import { BRANDING } from "./config/branding";
import { HeroBanner } from "./components/custom/HeroBanner";
import { PricingSection } from "./components/custom/PricingSection";
import { getAuthSecurityPosture } from "./core/auth/session";
import { getPaymentGatewayConfig } from "./core/billing/payment-gateway";

export function App() {
  const auth = getAuthSecurityPosture();
  const billing = getPaymentGatewayConfig();

  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#020617", color: "#f8fafc" }}>
      <header
        style={{
          borderBottom: "1px solid #1e293b",
          padding: "14px 24px",
          backgroundColor: "#020617ee",
          position: "sticky",
          top: 0,
          zIndex: 10,
        }}
      >
        <div
          style={{
            maxWidth: 1040,
            margin: "0 auto",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              style={{
                width: 12,
                height: 12,
                borderRadius: 4,
                backgroundColor: BRANDING.primaryColor,
                display: "inline-block",
              }}
            />
            <strong style={{ fontSize: 16 }}>{BRANDING.companyName}</strong>
          </div>
          <span style={{ fontSize: 12, color: "#64748b" }}>
            Docker Sandbox Preview • Policy-Protected Base App
          </span>
        </div>
      </header>

      <main>
        <HeroBanner />
        <PricingSection />

        <section style={{ maxWidth: 1040, margin: "0 auto", padding: "0 24px 56px" }}>
          <div
            style={{
              backgroundColor: "#0f172a",
              border: "1px solid #334155",
              borderRadius: 12,
              padding: 20,
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              gap: 16,
            }}
          >
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#f59e0b", marginBottom: 4 }}>
                LOCKED CORE • AUTHENTICATION
              </div>
              <div style={{ fontSize: 14, color: "#e2e8f0" }}>
                {auth.ssoProvider} • MFA: {auth.mfaRequired ? "Bắt buộc" : "Tắt"} • TTL:{" "}
                {auth.sessionTtlMinutes}m
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#f59e0b", marginBottom: 4 }}>
                LOCKED CORE • PAYMENT GATEWAY
              </div>
              <div style={{ fontSize: 14, color: "#e2e8f0" }}>
                {billing.provider} • 3DS: {billing.require3DSecure ? "Bắt buộc" : "Tắt"} • Mode:{" "}
                {billing.settlementAuditMode}
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

export default App;

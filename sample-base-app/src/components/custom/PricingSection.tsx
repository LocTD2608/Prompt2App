import React from "react";
import { BRANDING } from "../../config/branding";

export interface PricingTier {
  id: string;
  name: string;
  price: string;
  description: string;
  highlighted?: boolean;
  features: string[];
}

export const PRICING_TIERS: PricingTier[] = [
  {
    id: "growth",
    name: "Growth",
    price: "15.000.000đ / tháng",
    description: "Dành cho chi nhánh và đội ngũ vận hành tiêu chuẩn.",
    features: [
      "Tối đa 50 người dùng nội bộ",
      "Tùy biến thương hiệu cơ bản",
      "Hỗ trợ kỹ thuật giờ hành chính",
    ],
  },
  {
    id: "enterprise",
    name: "Enterprise",
    price: "42.000.000đ / tháng",
    description: "Phân quyền cứng, SLA 99.95% và tích hợp SSO doanh nghiệp.",
    highlighted: true,
    features: [
      "Không giới hạn người dùng & chi nhánh",
      "Docker Sandbox cô lập từng khách hàng",
      "Audit log & kiểm duyệt Pull Request",
    ],
  },
  {
    id: "dedicated",
    name: "On-Premise",
    price: "Liên hệ báo giá",
    description: "Triển khai trực tiếp trên hạ tầng Linux nội bộ của doanh nghiệp.",
    features: [
      "Chạy hoàn toàn trong mạng nội bộ (Air-gapped)",
      "Hỗ trợ LLM nội bộ (vLLM / Ollama)",
      "Kỹ sư đồng hành triển khai 24/7",
    ],
  },
];

export function PricingSection() {
  return (
    <section style={{ maxWidth: 1040, margin: "0 auto", padding: "48px 24px" }}>
      <div style={{ marginBottom: 28 }}>
        <h2 style={{ fontSize: 26, fontWeight: 700, margin: "0 0 8px", color: "#f8fafc" }}>
          Bảng gói dịch vụ {BRANDING.companyName}
        </h2>
        <p style={{ margin: 0, color: "#94a3b8", fontSize: 15 }}>{BRANDING.slogan}</p>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: 20,
        }}
      >
        {PRICING_TIERS.map((tier) => (
          <div
            key={tier.id}
            style={{
              backgroundColor: "#0f172a",
              borderRadius: 14,
              padding: 24,
              border: tier.highlighted
                ? `2px solid ${BRANDING.primaryColor}`
                : "1px solid #1e293b",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
            }}
          >
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ margin: 0, fontSize: 19, color: "#f8fafc" }}>{tier.name}</h3>
                {tier.highlighted && (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: "3px 8px",
                      borderRadius: 999,
                      backgroundColor: `${BRANDING.primaryColor}33`,
                      color: BRANDING.accentColor,
                    }}
                  >
                    PHỔ BIẾN
                  </span>
                )}
              </div>
              <p style={{ fontSize: 22, fontWeight: 800, margin: "14px 0 8px", color: "#f8fafc" }}>
                {tier.price}
              </p>
              <p style={{ fontSize: 14, color: "#94a3b8", margin: "0 0 18px", lineHeight: 1.5 }}>
                {tier.description}
              </p>
              <ul style={{ listStyle: "none", padding: 0, margin: "0 0 20px", display: "grid", gap: 8 }}>
                {tier.features.map((feat) => (
                  <li key={feat} style={{ fontSize: 14, color: "#cbd5e1" }}>
                    • {feat}
                  </li>
                ))}
              </ul>
            </div>
            <button
              type="button"
              style={{
                width: "100%",
                padding: "10px 14px",
                borderRadius: 8,
                border: tier.highlighted ? "none" : "1px solid #334155",
                backgroundColor: tier.highlighted ? BRANDING.primaryColor : "transparent",
                color: "#f8fafc",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Chọn gói {tier.name}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

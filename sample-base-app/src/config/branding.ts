export interface BrandingConfig {
  companyName: string;
  slogan: string;
  primaryColor: string;
  accentColor: string;
  heroBadge: string;
  heroTitle: string;
  heroSubtitle: string;
  ctaLabel: string;
  supportEmail: string;
}

export const BRANDING: BrandingConfig = {
  companyName: "NovaCorp Enterprise",
  slogan: "Nền tảng quản trị khách hàng & thanh toán chuẩn doanh nghiệp",
  primaryColor: "#2563eb",
  accentColor: "#0ea5e9",
  heroBadge: "ENTERPRISE PORTAL v4.2",
  heroTitle: "Vận hành dịch vụ doanh nghiệp an toàn và minh bạch",
  heroSubtitle:
    "Tùy biến giao diện thương hiệu, bảng giá và hành trình khách hàng trong khi toàn bộ lõi xác thực & thanh toán được khóa bảo mật tuyệt đối.",
  ctaLabel: "Đăng ký tư vấn giải pháp",
  supportEmail: "enterprise@novacorp.vn",
};

export const OTP_APPLICATIONS = [
  { id: "all", label: "All applications (all SMS)", shortLabel: "" },
  { id: "whatsapp", label: "WhatsApp", patterns: [/\bwhatsapp\b/i, /\bwhtsap\b/i, /\bwhatsap\b/i, /\bwa\.me\b/i] },
  { id: "telegram", label: "Telegram", patterns: [/\btelegram\b/i, /\btelegm\b/i, /\bt\.me\b/i] },
  { id: "instagram", label: "Instagram", patterns: [/\binstagram\b/i, /\binstag\b/i, /\bigram\b/i] },
  { id: "facebook", label: "Facebook", patterns: [/\bfacebook\b/i, /(?:^|[^a-z0-9])fb(?:[^a-z0-9]|$)/i] },
  { id: "google", label: "Google", patterns: [/\bgoogle\b/i, /\bg-\d{4,8}\b/] },
  { id: "ceat", label: "CEAT", patterns: [/\bceat\b/i, /ceat/i] },
  { id: "indian-gas", label: "Indian Gas / Indane", patterns: [/\bindian\s*gas\b/i, /\bindane\b/i, /\bindian\s*oil\b/i, /\biocl\b/i] },
  { id: "amazon", label: "Amazon", patterns: [/\bamazon\b/i, /\bamzn\b/i] },
  { id: "flipkart", label: "Flipkart", patterns: [/\bflipkart\b/i, /\bflpkrt\b/i] },
  { id: "phonepe", label: "PhonePe", patterns: [/\bphonepe\b/i, /\bphonpe\b/i] },
  { id: "paytm", label: "Paytm", patterns: [/\bpaytm\b/i] },
  { id: "swiggy", label: "Swiggy", patterns: [/\bswiggy\b/i] },
  { id: "zomato", label: "Zomato", patterns: [/\bzomato\b/i] },
  { id: "custom", label: "Custom app / keyword" },
];

const OTP_CONTEXT_RE = /\b(?:otp|one[\s-]?time|verification|verify|verified|security|login|log[\s-]?in|sign[\s-]?in|signin|passcode|password|pin|auth|authenticate|code|confirm|confirmation|secret|token|2fa|mfa)\b/i;
const OTP_DIGITS_RE = /(?:^|\D)(?:\d{4,8}|\d{3}[-\s]\d{3})(?:\D|$)/;

export function normalizeAppFilter(appId = "all") {
  const id = String(appId || "all").trim().toLowerCase();
  return OTP_APPLICATIONS.some((item) => item.id === id) ? id : "all";
}

export function applicationLabel(appId = "all", customKeyword = "") {
  const normalized = normalizeAppFilter(appId);
  if (normalized === "all") return "";
  if (normalized === "custom") {
    const keyword = String(customKeyword || "").trim();
    return keyword || "Custom";
  }
  return OTP_APPLICATIONS.find((item) => item.id === normalized)?.label || "";
}

export function isOtpSms(message) {
  const text = String(message?.text || message?.message || message?.body || "");
  if (!text.trim()) return false;
  return OTP_CONTEXT_RE.test(text) && OTP_DIGITS_RE.test(text);
}

export function matchesApplication(message, appId = "all", customKeyword = "") {
  const normalized = normalizeAppFilter(appId);
  if (normalized === "all") return true;
  const sender = String(message?.sender || "");
  const text = String(message?.text || message?.message || message?.body || "");
  const haystack = `${sender} ${text}`;

  if (normalized === "custom") {
    const keyword = String(customKeyword || "").trim().toLowerCase();
    return Boolean(keyword) && haystack.toLowerCase().includes(keyword);
  }

  const app = OTP_APPLICATIONS.find((item) => item.id === normalized);
  if (!app?.patterns) return false;
  return app.patterns.some((pattern) => pattern.test(sender) || pattern.test(text));
}

export function matchesAppOtpAlert(message, appId = "all", customKeyword = "") {
  if (!message) return false;
  const normalized = normalizeAppFilter(appId);
  if (normalized === "all") return true;
  return matchesApplication(message, normalized, customKeyword) && isOtpSms(message);
}

export function filterAlertMessages(messages = [], appId = "all", customKeyword = "") {
  return (Array.isArray(messages) ? messages : []).filter((message) => matchesAppOtpAlert(message, appId, customKeyword));
}

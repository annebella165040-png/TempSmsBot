export function smsMessageIdentity(message, includeDevice = false) {
  const base = String(
    message?.key || `${message?.sender || ""}|${message?.timestampMs || message?.time || ""}|${message?.text || ""}`,
  );
  if (!includeDevice) return base;
  return `${message?.panelId ?? ""}:${message?.deviceId ?? ""}:${base}`;
}

export function mergeSmsBatches(batches = [], limit = 300) {
  const merged = [];
  const seen = new Set();

  for (const batch of Array.isArray(batches) ? batches : []) {
    const panelId = batch?.panelId ?? null;
    const deviceId = batch?.deviceId ?? "";
    const phoneNumber = String(batch?.phoneNumber || "");
    const messages = Array.isArray(batch?.messages) ? batch.messages : [];

    for (const msg of messages) {
      if (!msg || typeof msg !== "object") continue;
      const item = {
        ...msg,
        panelId: msg.panelId ?? panelId,
        deviceId: msg.deviceId ?? deviceId,
        phoneNumber: msg.phoneNumber || phoneNumber,
      };
      const id = smsMessageIdentity(item, true);
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(item);
    }
  }

  merged.sort((a, b) => (Number(b.timestampMs) || 0) - (Number(a.timestampMs) || 0));
  return merged.slice(0, Math.max(1, limit));
}

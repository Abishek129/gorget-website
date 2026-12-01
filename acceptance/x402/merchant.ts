// A local x402 v2 merchant ("paid weather API") for tests: GET /forecast.
//  - no PAYMENT-SIGNATURE → 402 + PAYMENT-REQUIRED (base64 PaymentRequired, x402 v2)
//  - PAYMENT-SIGNATURE    → facilitator /verify, then /settle (official HTTPFacilitatorClient) → 200 + PAYMENT-RESPONSE
// It counts every request it receives (used to prove Gorget never fetches URLs it isn't allowed to).
import { createServer, type Server } from "node:http";
import type { Address } from "viem";
import { HTTPFacilitatorClient, decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { NETWORK } from "./facilitator.js";

export type Merchant = { url: string; resourceUrl: string; hits: number; paid: number; stop(): Promise<void> };

export async function startMerchant(opts: {
  port: number; payTo: Address; asset: Address; amount: string; facilitatorUrl: string;
}): Promise<Merchant> {
  const base = `http://127.0.0.1:${opts.port}`;
  const resourceUrl = `${base}/forecast`;
  const requirements = {
    scheme: "exact", network: NETWORK, amount: opts.amount, asset: opts.asset, payTo: opts.payTo,
    maxTimeoutSeconds: 120, extra: { name: "USDC", version: "2" },
  };
  const paymentRequired = {
    x402Version: 2,
    resource: { url: resourceUrl, description: "Tomorrow's weather forecast", mimeType: "application/json" },
    accepts: [requirements],
  };
  const facilitator = new HTTPFacilitatorClient({ url: opts.facilitatorUrl });
  const state = { hits: 0, paid: 0 };

  const server: Server = createServer(async (req, res) => {
    state.hits++;
    if (req.method !== "GET" || !req.url?.startsWith("/forecast")) { res.writeHead(404); return res.end(); }
    const ask = (error?: string) => {
      res.writeHead(402, { "content-type": "application/json", "PAYMENT-REQUIRED": encodePaymentRequiredHeader({ ...paymentRequired, ...(error ? { error } : {}) } as any) });
      res.end(JSON.stringify({ error: error ?? "payment required" }));
    };
    const sig = req.headers["payment-signature"];
    if (typeof sig !== "string") return ask();
    try {
      const payload = decodePaymentSignatureHeader(sig);
      const v = await facilitator.verify(payload as any, requirements as any);
      if (!v.isValid) return ask(`payment invalid: ${v.invalidReason}`);
      const s = await facilitator.settle(payload as any, requirements as any);
      if (!s.success) return ask(`settlement failed: ${s.errorReason}`);
      state.paid++;
      res.writeHead(200, { "content-type": "application/json", "PAYMENT-RESPONSE": encodePaymentResponseHeader(s as any) });
      res.end(JSON.stringify({ forecast: "Sunny, 24°C", settledIn: s.transaction }));
    } catch (e) {
      ask(`error: ${(e as Error).message.split("\n")[0]}`);
    }
  });
  await new Promise<void>((r) => server.listen(opts.port, "127.0.0.1", () => r()));
  return {
    url: base, resourceUrl,
    get hits() { return state.hits; }, get paid() { return state.paid; },
    stop: () => new Promise((r) => server.close(() => r())),
  };
}

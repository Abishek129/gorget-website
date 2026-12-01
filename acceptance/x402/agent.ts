// The AI agent's x402 client: the OFFICIAL @x402/core x402Client + @x402/evm ExactEvmScheme (client side),
// with a custom signer. Its address is the agent WALLET; signTypedData = the agent key signs, then Gorget
// co-signs via POST /agent/cosign, and the 130-byte agent ‖ Gorget signature is returned. If Gorget refuses,
// signing fails and no payment can be made.
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { NETWORK } from "./facilitator.js";

export class GorgetRefused extends Error {
  constructor(public reasons: { rule: string; message: string }[]) {
    super(`Gorget refused to co-sign: ${reasons.map((r) => `${r.rule} ${r.message}`).join("; ")}`);
  }
}

const jsonSafe = (v: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === "bigint" ? x.toString() : x]));

export function cosigningSigner(opts: { wallet: Address; agentKey: Hex; gorgetUrl: string; resource: string }) {
  const agent = privateKeyToAccount(opts.agentKey);
  return {
    address: opts.wallet,
    async signTypedData(td: { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> }): Promise<Hex> {
      const agentSignature = await agent.signTypedData(td as any);
      const r = await fetch(`${opts.gorgetUrl}/agent/cosign`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          typedData: { domain: td.domain, types: td.types, primaryType: td.primaryType, message: jsonSafe(td.message) },
          agentSignature, resource: opts.resource,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const body = await r.json() as { decision?: string; signature?: Hex; reasons?: { rule: string; message: string }[]; error?: string };
      if (body.decision !== "cosign" || !body.signature) throw new GorgetRefused(body.reasons ?? [{ rule: "HTTP", message: body.error ?? String(r.status) }]);
      return body.signature;
    },
  };
}

export type PaidResult = { status: number; body: any; settlement: any | null; quotedAmount: string | null };

/**
 * GET `url`, and if it answers 402, pay through x402 and retry. `tamper` lets a compromised agent change the
 * quote before signing (e.g. a forged price); `spendControls: false` turns off the client's own default caps
 * (a manipulated agent can do that; Gorget's limits are outside its reach).
 */
export async function payX402(url: string, signer: ReturnType<typeof cosigningSigner>, opts: {
  tamper?: (pr: any) => any; spendControls?: false;
} = {}): Promise<PaidResult> {
  const first = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (first.status !== 402) return { status: first.status, body: await first.json().catch(() => null), settlement: null, quotedAmount: null };
  let pr = decodePaymentRequiredHeader(first.headers.get("payment-required")!);
  const quotedAmount = (pr as any).accepts?.[0]?.amount ?? null;
  if (opts.tamper) pr = opts.tamper(structuredClone(pr));
  const client = x402Client.fromConfig({
    schemes: [{ network: NETWORK as any, client: new ExactEvmScheme(signer as any) }],
    ...(opts.spendControls === false ? { spendControls: false } : {}),
  });
  const payload = await client.createPaymentPayload(pr as any);
  const second = await fetch(url, { headers: { "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload as any) }, signal: AbortSignal.timeout(30_000) });
  const resp = second.headers.get("payment-response");
  return { status: second.status, body: await second.json().catch(() => null), settlement: resp ? decodePaymentResponseHeader(resp) : null, quotedAmount };
}

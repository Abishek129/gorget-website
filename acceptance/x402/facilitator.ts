// x402 v2 facilitator for local tests: the OFFICIAL @x402/core x402Facilitator + @x402/evm ExactEvmScheme
// (verify/settle logic, incl. ERC-1271 for contract payers), wrapped in a tiny node:http server.
// Endpoints per specs/x402-specification-v2.md: POST /verify, POST /settle, GET /supported.
// LOCAL FORK ONLY: it signs settlement transactions with an Anvil test key.
import { createServer, type Server } from "node:http";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { x402Facilitator } from "@x402/core/facilitator";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";

export const NETWORK = "eip155:84532"; // Base Sepolia (CAIP-2, x402 v2 spec section 11.1)

export type Facilitator = { url: string; calls: { verify: number; settle: number }; stop(): Promise<void> };

async function readJson(req: import("node:http").IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 256 * 1024) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function startFacilitator(rpcUrl: string, key: Hex, port: number): Promise<Facilitator> {
  const account = privateKeyToAccount(key);
  const pc = createPublicClient({ chain: baseSepolia, cacheTime: 0, transport: http(rpcUrl) });
  const wc = createWalletClient({ chain: baseSepolia, account, transport: http(rpcUrl) });
  const signer = toFacilitatorEvmSigner({
    address: account.address,
    readContract: (a: any) => pc.readContract(a),
    verifyTypedData: (a: any) => pc.verifyTypedData(a),
    writeContract: (a: any) => wc.writeContract({ ...a, chain: baseSepolia, account }),
    sendTransaction: (a: any) => wc.sendTransaction({ ...a, chain: baseSepolia, account }),
    waitForTransactionReceipt: (a: any) => pc.waitForTransactionReceipt({ ...a, pollingInterval: 50 }),
    getCode: (a: any) => pc.getCode(a),
  } as any);
  const facilitator = new x402Facilitator().register(NETWORK as any, new ExactEvmScheme(signer));
  const calls = { verify: 0, settle: 0 };

  const server: Server = createServer(async (req, res) => {
    const send = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    try {
      if (req.method === "GET" && req.url === "/supported") return send(200, facilitator.getSupported());
      if (req.method === "POST" && (req.url === "/verify" || req.url === "/settle")) {
        const body = await readJson(req);
        if (req.url === "/verify") { calls.verify++; return send(200, await facilitator.verify(body.paymentPayload, body.paymentRequirements)); }
        calls.settle++;
        return send(200, await facilitator.settle(body.paymentPayload, body.paymentRequirements));
      }
      send(404, { error: "not found" });
    } catch (e) {
      send(500, { error: (e as Error).message });
    }
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  return { url: `http://127.0.0.1:${port}`, calls, stop: () => new Promise((r) => server.close(() => r())) };
}

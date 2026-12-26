// Dev tool (Step 37): save real Base receipts as test fixtures (read-only).
//   npx tsx test/capture.ts name=0xTxHash [name=0xTxHash ...]
//   npx tsx test/capture.ts --find-plain   (prints recent unflagged single-call and official-batch Safe txs)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE, TOPIC } from "../src/config.ts";
import { decodeSafeTxEvent } from "../src/decode.ts";
import { Rpc } from "../src/rpc.ts";

const rpc = new Rpc(BASE);
if (process.argv[2] === "--find-plain") {
  const head = Number(await rpc.one("eth_blockNumber", []));
  const found: Record<string, string> = {};
  for (let b = head - 12000; b < head && Object.keys(found).length < 2; b += 100) {
    for (const l of await rpc.one<any[]>("eth_getLogs", [{ fromBlock: `0x${b.toString(16)}`, toBlock: `0x${(b + 99).toString(16)}`, topics: [TOPIC.SafeMultiSigTransaction] }])) {
      const tx = decodeSafeTxEvent(l.data);
      if (tx.operation === 0 && (tx.data.startsWith("0xa9059cbb") || (tx.value > 0n && tx.data === "0x")) && !found.plain) found.plain = l.transactionHash;
      if (tx.operation === 1 && BASE.batchingContracts.some((x) => x.toLowerCase() === tx.to.toLowerCase()) && !found.batch) found.batch = l.transactionHash;
    }
  }
  console.log(found);
} else {
  for (const a of process.argv.slice(2)) {
    const [name, hash] = a.split("=");
    const r = await rpc.one<any>("eth_getTransactionReceipt", [hash]);
    const fixture = { txHash: hash, blockNumber: Number(r.blockNumber), logs: r.logs.map((l: any) => ({ address: l.address, topics: l.topics, data: l.data, logIndex: Number(l.logIndex) })) };
    writeFileSync(join(import.meta.dirname, "fixtures", `${name}.json`), JSON.stringify(fixture, null, 1) + "\n");
    console.log(`saved ${name} (${fixture.logs.length} logs)`);
  }
}

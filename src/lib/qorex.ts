// QoreX, the QoreChain wallet. It signs every transaction with secp256k1 plus ML-DSA-87 (hybrid) and broadcasts it.
import { CHAIN_ID, mailbox, msgSend, waitForTx } from "./chain";

type QorexNative = {
  enable(chainId: string): Promise<unknown>;
  getKey(chainId: string): Promise<{ bech32Address: string; name?: string }>;
  signAndBroadcast(req: { chainId: string; messages: { typeUrl: string; value: Uint8Array }[]; memo?: string; gasLimit?: number }): Promise<{ txHash: string; code: number }>;
};
const qx = (): QorexNative | undefined => (window as any).qorex?.native;

export const hasQorex = () => !!qx();

export function friendly(e: unknown): string {
  const t = String((e as any)?.message ?? e).replace(/\s+/g, " ").slice(0, 240);
  if (/does not match the active network|qorechain-vladi/i.test(t)) return "QoreX is on mainnet. In QoreX: Settings → developer mode → Testnet (diana), then try again. Nothing was signed.";
  if (/4001|reject|denied|declin/i.test(t)) return "You declined it in QoreX. Nothing was sent.";
  if (/insufficient|no QOR|account .* not found|does not exist/i.test(t)) return "This account needs a little testnet QOR for fees. Get some at dashboard.qorechain.io/faucet, then try again.";
  return t;
}

export async function connect(): Promise<string> {
  for (let i = 0; i < 20 && !qx(); i++) await new Promise((r) => setTimeout(r, 150));
  const q = qx();
  if (!q) throw new Error("QoreX isn't in this browser. Open this page in the QoreX app's browser, on testnet.");
  await q.enable(CHAIN_ID);
  return (await q.getKey(CHAIN_ID)).bech32Address;
}

/** One move: a 1 uqor transfer to the race's mailbox with the memo, hybrid-signed by QoreX. Resolves once it's in a block. */
export async function move(address: string, race: string, memo: string, onSubmitted?: () => void) {
  const q = qx();
  if (!q) throw new Error("QoreX went away. Reload the page.");
  const res = await q.signAndBroadcast({ chainId: CHAIN_ID, messages: [msgSend(address, mailbox(race), 1)], memo, gasLimit: 300_000 });
  if (res.code !== 0) throw new Error(`the chain refused it (code ${res.code})`);
  onSubmitted?.();
  return { txHash: res.txHash, height: await waitForTx(res.txHash) };
}

/** A failed move, as the transaction steps show it: a title, a sentence, and whether it got past the wallet. */
export function explain(e: unknown, submitted: boolean): { title: string; body: string; from: boolean } {
  const t = String((e as any)?.message ?? e);
  if (/does not match the active network|qorechain-vladi/i.test(t)) return { title: "QoreX is on mainnet.", body: "In QoreX: Settings → developer mode → Testnet (diana), then try again. Nothing was signed.", from: false };
  if (/4001|reject|denied|declin/i.test(t)) return { title: "You declined it in QoreX.", body: "Nothing was sent.", from: false };
  if (/insufficient|no QOR|account .* not found|does not exist/i.test(t)) return { title: "No QOR for fees.", body: "This account needs a little testnet QOR. Get some at dashboard.qorechain.io/faucet, then try again.", from: false };
  if (/committed in time/i.test(t)) return { title: "Not seen in a block yet.", body: "It was submitted but hasn't shown up in a block. It may still land; the board will show it if it does.", from: true };
  if (/isn't in this browser|went away/i.test(t)) return { title: "QoreX isn't here.", body: "Open this page in the QoreX app's browser, on testnet.", from: false };
  return { title: "That didn't go through.", body: t.replace(/\s+/g, " ").slice(0, 200), from: submitted };
}

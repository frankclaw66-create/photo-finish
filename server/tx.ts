// Hybrid-signed transactions for server-held test wallets (the bots): secp256k1 plus an ML-DSA-87 layer the
// chain checks against the account's registered post-quantum key.
import { PubKey } from "cosmjs-types/cosmos/crypto/secp256k1/keys";
import { SignMode } from "cosmjs-types/cosmos/tx/signing/v1beta1/signing";
import { AuthInfo, TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { addressFromPublicKey, buildRegisterPqKeyMessage, deriveCanonicalPqKey, deriveClassicalKey, signHybrid, toHex } from "@qorechain/qoresign";
import { broadcastTx, fetchPqKeyStatus, simulateTx, submitWithSignBytesFallback } from "@qorechain/qoresign/network";
import { CHAIN_ID, REST, waitForTx } from "../src/lib/chain.js";

export type Wallet = ReturnType<typeof walletFromMnemonic>;

export function walletFromMnemonic(mnemonic: string) {
  const classical = deriveClassicalKey({ mnemonic });
  const address = addressFromPublicKey(classical.publicKey, "secp256k1").bech32;
  return { classical, address, pq: deriveCanonicalPqKey({ mnemonic, address }) };
}

function authInfoBytes(publicKey: Uint8Array, sequence: bigint, gas: bigint) {
  return AuthInfo.encode(AuthInfo.fromPartial({
    signerInfos: [{
      publicKey: { typeUrl: "/cosmos.crypto.secp256k1.PubKey", value: PubKey.encode({ key: publicKey }).finish() },
      modeInfo: { single: { mode: SignMode.SIGN_MODE_DIRECT } },
      sequence,
    }],
    fee: { amount: [{ denom: "uqor", amount: ((gas + 9n) / 10n).toString() }], gasLimit: gas },
  })).finish();
}

type Msg = { typeUrl: string; value: Uint8Array };

/** Sign (hybrid unless told otherwise), simulate for gas, broadcast and wait for the block. */
export async function submit(w: Wallet, messages: Msg[], { memo = "", mode = "hybrid" as "hybrid" | "classicalOnly" } = {}) {
  const { info } = await (await fetch(`${REST}/cosmos/auth/v1beta1/account_info/${w.address}`)).json();
  if (!info) throw new Error(`${w.address} has no QOR yet`);
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages, memo })).finish();
  const sign = (gas: bigint) => signHybrid({
    chainId: CHAIN_ID, accountNumber: BigInt(info.account_number), bodyBytes, mode,
    authInfoBytes: authInfoBytes(w.classical.publicKey, BigInt(info.sequence ?? "0"), gas),
    classicalKey: w.classical, pqKey: w.pq,
  }).txBytes;
  const sim = await simulateTx({ rest: REST, txBytes: sign(800_000n) });
  const res = mode === "hybrid"
    ? await submitWithSignBytesFallback({ rest: REST, chainId: CHAIN_ID, sign: () => sign(sim.suggestedGasLimit) })
    : await broadcastTx({ rest: REST, txBytes: sign(sim.suggestedGasLimit) });
  if (res.code !== 0) throw new Error(`the chain refused it (${res.codespace} ${res.code}): ${String(res.log).slice(0, 160)}`);
  return { txHash: res.txhash as string, height: await waitForTx(res.txhash) };
}

/** Register the account's ML-DSA-87 key once (with proof of possession), so its transactions carry the PQ layer. */
export async function ensurePq(w: Wallet) {
  const s = await fetchPqKeyStatus({ rest: REST, address: w.address });
  if (s.registered) {
    if (toHex(s.publicKey!) !== toHex(w.pq.publicKey)) throw new Error("a different ML-DSA key is registered for this account");
    return null;
  }
  return submit(w, [buildRegisterPqKeyMessage({ chainId: CHAIN_ID, account: w.address, pqKey: w.pq, classicalPublicKey: w.classical.publicKey })], { mode: "classicalOnly" });
}

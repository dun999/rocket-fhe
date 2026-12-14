import { describe, expect, it } from "vitest";
import { encodeAbiParameters, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { checkKmsProof, joinProof, PUBLIC_DECRYPT_TYPES, splitProof, type KmsSet } from "./kms";

const nodes = Array.from({ length: 5 }, () => privateKeyToAccount(generatePrivateKey()));
const outsider = privateKeyToAccount(generatePrivateKey());
const set: KmsSet = {
  verifier: "0xbE0E383937d564D7FF0BC3b46c51f0bF8d5C311A",
  signers: nodes.map((n) => n.address),
  threshold: 3,
  domain: { name: "Decryption", version: "1", chainId: 10901n, verifyingContract: "0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478" },
};
const handles: Hex[] = [`0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`];
const clear = encodeAbiParameters([{ type: "bool" }, { type: "bool" }], [true, false]);
const extraData: Hex = "0x00";

const sign = (who: (typeof nodes)[number], result: Hex = clear) =>
  who.signTypedData({
    domain: set.domain,
    types: PUBLIC_DECRYPT_TYPES,
    primaryType: "PublicDecryptVerification",
    message: { ctHandles: handles, decryptedResult: result, extraData },
  });

describe("KMS proof check", () => {
  it("accepts a threshold of distinct KMS signers", async () => {
    const proof = joinProof(await Promise.all(nodes.slice(0, 3).map((n) => sign(n))), extraData);
    expect(await checkKmsProof(set, handles, clear, proof)).toEqual({ signatures: 3, valid: 3, threshold: 3, total: 5, ok: true });
  });

  it("rejects fewer than the threshold", async () => {
    const proof = joinProof(await Promise.all(nodes.slice(0, 2).map((n) => sign(n))), extraData);
    expect((await checkKmsProof(set, handles, clear, proof)).ok).toBe(false);
  });

  it("counts a repeated signer once and ignores non-KMS signers", async () => {
    const a = await sign(nodes[0]!);
    const proof = joinProof([a, a, await sign(nodes[1]!), await sign(outsider)], extraData);
    const r = await checkKmsProof(set, handles, clear, proof);
    expect(r).toMatchObject({ signatures: 4, valid: 2, ok: false });
  });

  it("rejects signatures over a different value", async () => {
    const proof = joinProof(await Promise.all(nodes.slice(0, 3).map((n) => sign(n))), extraData);
    const flipped = encodeAbiParameters([{ type: "bool" }, { type: "bool" }], [false, false]);
    expect((await checkKmsProof(set, handles, flipped, proof)).valid).toBe(0);
    expect((await checkKmsProof(set, [...handles].reverse(), clear, proof)).valid).toBe(0);
  });

  it("splits the proof layout: count ‖ 65-byte signatures ‖ extraData", async () => {
    const sigs = await Promise.all(nodes.slice(0, 2).map((n) => sign(n)));
    const { signatures, extraData: x } = splitProof(joinProof(sigs, "0x0107"));
    expect(signatures).toEqual(sigs);
    expect(x).toBe("0x0107");
    expect(() => splitProof("0x05")).toThrow(/too short/);
  });
});

/**
 * Local hardhat-node FHE backend using @fhevm/mock-utils.
 * Kept in its own module so Sepolia production builds never bundle mock-utils or ethers.
 */
import type { Account, Address, Chain, Hex, Transport, WalletClient } from "viem";
import type { ClearValue, FheBackend } from "./fhe";

const hex = (b: Uint8Array) => ("0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")) as Hex;

/** Local hardhat-node backend. Signs one EIP-712 decryption permit per session. */
export async function mockBackend(rpcUrl: string, wallet: WalletClient<Transport, Chain, Account> | undefined): Promise<FheBackend> {
  const [{ MockFhevmInstance }, { JsonRpcProvider }] = await Promise.all([import("@fhevm/mock-utils"), import("ethers")]);
  const provider = new JsonRpcProvider(rpcUrl);
  const meta = (await provider.send("fhevm_relayer_metadata", [])) as {
    chainId: number;
    gatewayChainId: number;
    ACLAddress: Hex;
    KMSVerifierAddress: Hex;
    InputVerifierAddress: Hex;
  };
  const instance = await MockFhevmInstance.create(
    provider,
    provider,
    {
      aclContractAddress: meta.ACLAddress,
      chainId: meta.chainId,
      gatewayChainId: meta.gatewayChainId,
      inputVerifierContractAddress: meta.InputVerifierAddress,
      kmsContractAddress: meta.KMSVerifierAddress,
      verifyingContractAddressDecryption: "0x5ffdaAB0373E62E2ea2944776209aEf29E631A64",
      verifyingContractAddressInputVerification: "0x812b06e1CDCE800494b79fFE4f925A504a9A9810",
    },
    { inputVerifierProperties: {}, kmsVerifierProperties: {} },
  );

  // One permit per (contract set) per session, like the real SDK's cached permits.
  const permits = new Map<string, { keypair: { publicKey: string; privateKey: string }; signature: string; start: number; days: number }>();

  async function permitFor(contracts: Address[]) {
    if (!wallet) throw new Error("Connect a wallet first");
    const key = [...contracts].sort().join(",");
    const cached = permits.get(key);
    if (cached) return cached;
    const keypair = instance.generateKeypair();
    const start = Math.floor(Date.now() / 1000);
    const days = 1;
    const eip712 = instance.createEIP712(keypair.publicKey, contracts, start, days);
    const signature = await wallet.signTypedData({
      account: wallet.account,
      domain: { ...eip712.domain, chainId: Number(eip712.domain.chainId) } as any,
      types: { UserDecryptRequestVerification: [...eip712.types.UserDecryptRequestVerification] } as any,
      primaryType: "UserDecryptRequestVerification",
      message: eip712.message as any,
    });
    const p = { keypair, signature, start, days };
    permits.set(key, p);
    return p;
  }

  return {
    kind: "mock",
    async encrypt32(contract, user, value) {
      const enc = await instance.createEncryptedInput(contract, user).add32(value).encrypt();
      return { handle: hex(enc.handles[0]), proof: hex(enc.inputProof) };
    },
    async userDecrypt(pairs) {
      const contracts = [...new Set(pairs.map((p) => p.contract))];
      const p = await permitFor(contracts);
      const out = await instance.userDecrypt(
        pairs.map((x) => ({ handle: x.handle, contractAddress: x.contract })),
        p.keypair.privateKey,
        p.keypair.publicKey,
        p.signature,
        contracts,
        wallet!.account.address,
        p.start,
        p.days,
      );
      return out as Record<Hex, ClearValue>;
    },
    async publicDecrypt(handles) {
      const r = await instance.publicDecrypt(handles);
      return { clear: r.clearValues as Record<Hex, ClearValue>, abi: r.abiEncodedClearValues as Hex, proof: r.decryptionProof as Hex };
    },
    dispose() {
      provider.destroy();
    },
  };
}

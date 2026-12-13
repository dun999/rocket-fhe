/**
 * Browser stand-in for "@zama-fhe/relayer-sdk/node", used ONLY by the local mock backend
 * (@fhevm/mock-utils imports the Node entry, which loads its WASM from disk).
 * Mock mode needs just two things from it:
 *  - KmsEIP712: builds the user-decryption EIP-712 payload (re-exported from the web build)
 *  - TKMSPkeKeypair.generate(): a keypair in the right *format*; the mock relayer never uses
 *    it cryptographically, so we produce the same deterministic-length layout mock-utils uses.
 * Sepolia never touches this file — it runs the real Zama SDK.
 */
import { Wallet } from "ethers";
export { KmsEIP712 } from "@zama-fhe/relayer-sdk/web";

const PUBLIC_KEY_LENGTH = (1568 + 8) * 2;
const PRIVATE_KEY_LENGTH = (3168 + 8) * 2;

function pad(len: number) {
  const n = Math.floor(len / 8);
  return "deadbeef".repeat(n) + "0".repeat(len - n * 8);
}

export class TKMSPkeKeypair {
  readonly publicKey: string;
  readonly privateKey: string;
  private constructor(publicKey: string, privateKey: string) {
    this.publicKey = publicKey;
    this.privateKey = privateKey;
  }
  static generate() {
    const w = Wallet.createRandom();
    const pub = w.signingKey.compressedPublicKey.slice(2);
    const priv = w.privateKey.slice(2);
    return new TKMSPkeKeypair(pad(2 * PUBLIC_KEY_LENGTH - pub.length) + pub, pad(2 * PRIVATE_KEY_LENGTH - (2 + priv.length)) + "00" + priv);
  }
  toBytesHexNo0x() {
    return { publicKey: this.publicKey, privateKey: this.privateKey };
  }
  toBytesHex() {
    return { publicKey: `0x${this.publicKey}`, privateKey: `0x${this.privateKey}` };
  }
}

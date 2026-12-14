import { createPublicClient, fallback, http } from "viem";
import { NETWORK, RPC_URL, SEPOLIA_RPCS } from "../config";
import { chain } from "./wagmi";

/** The app's one read-only client: no wallet needed. */
export const publicClient = createPublicClient({
  chain,
  transport:
    NETWORK === "sepolia"
      ? fallback(
          SEPOLIA_RPCS.map((url) => http(url, { timeout: 12_000, retryCount: 1 })),
          { rank: false, retryCount: 2 },
        )
      : http(RPC_URL),
});

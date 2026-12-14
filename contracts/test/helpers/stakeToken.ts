import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { ethers } from "hardhat";
import { ConfidentialUSDCMock, USDCMock } from "../../types";

/** What each test player shields at the start: 1,000 USDC (6 decimals). */
export const GRANT = 1_000_000_000n;

/**
 * The stake token as on Sepolia, locally: USDCMock and OpenZeppelin's ERC-7984 wrapper around it
 * (Zama's registry has the same pair, USDC_MOCK and cUSDCMock).
 */
export async function deployStakeToken() {
  const usdc = (await (await ethers.getContractFactory("USDCMock")).deploy()) as unknown as USDCMock;
  const token = (await (
    await ethers.getContractFactory("ConfidentialUSDCMock")
  ).deploy(await usdc.getAddress())) as unknown as ConfidentialUSDCMock;
  return { usdc, token };
}

/** Mint test USDC to `s` and shield it into an encrypted cUSDC balance: mint → approve → wrap. */
export async function shield(usdc: USDCMock, token: ConfidentialUSDCMock, s: HardhatEthersSigner, amount = GRANT) {
  await (await usdc.connect(s).mint(s.address, amount)).wait();
  await (await usdc.connect(s).approve(await token.getAddress(), amount)).wait();
  await (await token.connect(s).wrap(s.address, amount)).wait();
}

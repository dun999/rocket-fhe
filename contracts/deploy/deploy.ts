import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

/** Stake tiers in cUSDC base units (6 decimals): free / 10 / 50 / 100 cUSDC. */
export const STAKE_TIERS = [0n, 10_000_000n, 50_000_000n, 100_000_000n];

/**
 * Zama's confidential USDC on Sepolia: `CONFIDENTIAL_USDC_MOCK` (cUSDCMock) in Zama's protocol registry,
 * the ERC-7984 wrapper of `USDC_MOCK` (0x9b5Cd13b8eFbB58Dc25A05CF411D8056058aDFfF).
 * https://github.com/zama-ai/protocol-registry/blob/main/testnet.md#ethereum-sepolia-ethereum_sepolia
 */
export const SEPOLIA_CUSDC = "0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639";

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy } = hre.deployments;

  // Stakes are in Zama's cUSDC on Sepolia; locally, the same pair is deployed as mocks
  // (USDCMock and OpenZeppelin's ERC-7984 wrapper). SIEGE_TOKEN picks any other ERC-7984 token.
  let tokenAddress = process.env.SIEGE_TOKEN;
  if (!tokenAddress && (await hre.getChainId()) === "11155111") tokenAddress = SEPOLIA_CUSDC;
  if (!tokenAddress) {
    const usdc = await deploy("USDCMock", { from: deployer, log: true });
    const token = await deploy("ConfidentialUSDCMock", { from: deployer, args: [usdc.address], log: true });
    tokenAddress = token.address;
  }

  const game = await deploy("SiegeGame", {
    from: deployer,
    args: [tokenAddress, STAKE_TIERS],
    log: true,
  });

  console.log(`token:     ${tokenAddress}`);
  console.log(`SiegeGame: ${game.address}`);
};
export default func;
func.id = "deploy_siege";
func.tags = ["Siege"];

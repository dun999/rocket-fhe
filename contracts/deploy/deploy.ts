import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

/** Stake tiers in rUSD base units (6 decimals): free / 10 / 50 / 100 rUSD. */
export const STAKE_TIERS = [0n, 10_000_000n, 50_000_000n, 100_000_000n];

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy } = hre.deployments;

  // Use an existing ERC-7984 token if SIEGE_TOKEN is set, otherwise deploy the rUSD faucet token.
  let tokenAddress = process.env.SIEGE_TOKEN;
  if (!tokenAddress) {
    const token = await deploy("RocketUSD", { from: deployer, log: true });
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

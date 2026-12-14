import { task } from "hardhat/config";

const SOURCIFY = "https://sourcify.dev/server";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Job = {
  isJobCompleted: boolean;
  contract?: { match: string | null };
  error?: { customCode?: string; message?: string };
};

/**
 * Publishes the source of the deployed SiegeGame on Sourcify (API v2; no key needed), from this repo's
 * compile and the deployment's creation transaction. (On Sepolia the stake token is Zama's own cUSDC.)
 *
 *   npx hardhat siege:verify --network sepolia
 *
 * It recompiles for the target network first: the FHEVM plugin builds a different ZamaConfig for
 * local networks, so a local compile would not match the deployed bytecode.
 */
task("siege:verify", "Publish the deployed contracts' source code on Sourcify").setAction(async (_args, hre) => {
  const chainId = Number((await hre.ethers.provider.getNetwork()).chainId);
  if (chainId === 31337) throw new Error("run this with --network sepolia");
  await hre.run("compile", { quiet: true });

  for (const name of ["SiegeGame"]) {
    const d = await hre.deployments.getOrNull(name);
    if (!d) continue;
    const link = `https://repo.sourcify.dev/${chainId}/${d.address}`;
    const known = await fetch(`${SOURCIFY}/v2/contract/${chainId}/${d.address}`);
    if (known.ok && ((await known.json()) as { match?: string | null }).match) {
      console.log(`${name} ${d.address}: already verified — ${link}`);
      continue;
    }

    const fqn = `contracts/${name}.sol:${name}`;
    const build = await hre.artifacts.getBuildInfo(fqn);
    if (!build) throw new Error(`no build info for ${fqn}`);
    const res = await fetch(`${SOURCIFY}/v2/verify/${chainId}/${d.address}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        stdJsonInput: build.input,
        compilerVersion: build.solcLongVersion,
        contractIdentifier: fqn,
        creationTransactionHash: d.transactionHash,
      }),
    });
    const body = (await res.json()) as { verificationId?: string; message?: string };
    if (res.status === 409) {
      console.log(`${name} ${d.address}: already verified — ${link}`);
      continue;
    }
    if (!res.ok || !body.verificationId)
      throw new Error(`${name}: Sourcify said ${res.status} ${JSON.stringify(body)}`);

    for (let i = 0; ; i++) {
      if (i === 100) throw new Error(`${name}: verification job ${body.verificationId} did not finish`);
      await sleep(3000);
      const job = (await (await fetch(`${SOURCIFY}/v2/verify/${body.verificationId}`)).json()) as Job;
      if (!job.isJobCompleted) continue;
      if (job.error || !job.contract?.match) {
        throw new Error(`${name}: ${job.error?.customCode ?? "no match"} ${job.error?.message ?? ""}`);
      }
      console.log(`${name} ${d.address}: ${job.contract.match} — ${link}`);
      break;
    }
  }
});
